import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import type { ParseProgramResponse, ProgramCallResponse, ProgramOutput } from '@tiger-developer-platform/contracts';
import { existsSync } from 'node:fs';
import * as path from 'node:path';

import type { ConnectionsService } from '../connections/connections.service';
import type { ConnectionContextService } from './connection-context.service';
import { Db2iDriver } from './db2i.driver';
import type { DriverFactory } from './driver.factory';
import { ProgramCallDto } from './dto/program-call.dto';
import { JdbcBridge, locateBridge } from './jdbc/jdbc-bridge';
import { ProgramCallService } from './program-call.service';
import { makeProfile } from './test-helpers';

const javaDir = path.resolve(__dirname, '../../../../java');
const describeIfBridge =
  existsSync(path.join(javaDir, 'dist/tiger-jdbc-bridge.jar')) && existsSync(path.join(javaDir, 'lib/jt400.jar')) ? describe : describe.skip;

/** Shaped like the PCML an RPG compiler writes: a page of records with packed numbers. */
const PCML = `
<?xml version="1.0" encoding="UTF-8"?>
<pcml version="7.0">
  <!-- RPG program: ORDERS -->
  <struct name="ROW"><data name="name" type="char" length="3" usage="inherit" /><data name="amount" type="packed" length="5" precision="2" usage="inherit" /></struct>
  <program name="ORDERS" path="/QSYS.LIB/SALES.LIB/ORDERS.PGM">
    <data name="page" type="packed" length="3" precision="0" usage="input" init="1" />
    <data name="city" type="char" length="6" usage="input" />
    <data name="rows" type="struct" struct="ROW" count="4" usage="output" />
    <data name="message" type="char" length="5" usage="output" />
  </program>
</pcml>`;

describeIfBridge('PCML in the bridge', () => {
  let bridge: JdbcBridge;
  beforeAll(() => {
    bridge = new JdbcBridge(() => locateBridge({ ...process.env, TIGER_JAVA_DIR: javaDir }));
  });
  afterAll(() => bridge.stop());

  const parse = (pcml: string) => bridge.request<ParseProgramResponse>('programParse', { pcml });
  const bytes = (values: Record<string, unknown>, more: Record<string, unknown> = {}) =>
    bridge.request<{
      inputs: Array<string | null>;
      reserved: Array<number | null>;
      errors: Array<{ path: string; message: string }>;
      read: { outputs: ProgramOutput[]; badValues: number; unwrittenRows: number };
    }>('programBytes', { pcml: PCML, name: 'ORDERS', ccsid: 1026, values, ...more });

  it('describes the parameters, also when blank lines come before the XML declaration', async () => {
    const { programs } = await parse(PCML);
    expect(programs).toHaveLength(1);
    expect(programs[0]).toMatchObject({ name: 'ORDERS', library: 'SALES', program: 'ORDERS' });
    expect(programs[0].parameters.map(({ name, label, input, output, count }) => [name, label, input, output, count])).toEqual([
      ['page', 'packed(3,0)', true, false, null],
      ['city', 'char(6)', true, false, null],
      ['rows', 'struct', false, true, 4],
      ['message', 'char(5)', false, true, null],
    ]);
  }, 30_000);

  it('says what is wrong with the PCML', async () => {
    await expect(parse('<pcml>')).rejects.toThrow(/not valid XML \(line 1\)/);
    await expect(parse('<html/>')).rejects.toThrow(/not PCML/);
    await expect(parse(PCML.replace('struct="ROW"', 'struct="NONE"'))).rejects.toThrow('the structure "NONE" is not in the PCML');
    await expect(parse(PCML.replace('<struct name="ROW">', '<struct name="ROW"><data name="x" type="struct" struct="ROW"/>'))).rejects.toThrow(/contains itself/);
    await expect(parse(PCML.replace('ORDERS.PGM', 'ORDERS.SRVPGM'))).rejects.toThrow(/service program/);
    await expect(parse(PCML.replace('init="1"', 'offset="4"'))).rejects.toThrow('"offset" is not supported');
  });

  it('reads nothing outside the text', async () => {
    const outside = `<!DOCTYPE pcml [<!ENTITY f SYSTEM "file:///etc/hosts">]><pcml version="1.0"><program name="A"><data name="x" type="char" length="&f;"/></program></pcml>`;
    await expect(parse(outside)).rejects.toThrow();
  });

  it('writes values in the system format', async () => {
    const sent = await bytes({ city: 'Iğdır' });
    expect(sent.errors).toEqual([]);
    // page has its start value; the output parameters send nothing.
    expect(sent.inputs).toEqual(['00 1F', 'C9 D0 84 79 99 40', null, null]);
    expect(sent.reserved).toEqual([null, null, 24, 5]);
  });

  it('reports every value that does not fit', async () => {
    const { errors } = await bytes({ page: '1000', city: 'İstanbul' });
    expect(errors).toEqual([
      { path: 'page', message: 'Too large: packed(3,0) holds 3 digits.' },
      { path: 'city', message: 'Has 8 characters, but only 6 fit.' },
    ]);
    expect((await bytes({ page: '1.5', city: '日' })).errors).toEqual([
      { path: 'page', message: 'Must be a whole number.' },
      { path: 'city', message: '"日" does not exist in CCSID 1026.' },
    ]);
  });

  it('reads the rest of an answer when some values are not valid', async () => {
    const rows = ['C1C2C300150D', 'C4404040' + '4040', '404040' + '404040', '000000' + '000000'].join('');
    const { read } = await bytes({}, { answers: [null, null, rows, 'D6D2404040'] });
    expect(read).toMatchObject({ badValues: 1, unwrittenRows: 2 });
    const [table, message] = read.outputs;
    expect(message).toMatchObject({ name: 'message', value: 'OK' });
    expect(table).toMatchObject({
      kind: 'table',
      count: 4,
      filled: 2,
      rows: [
        { row: 1, empty: false, cells: ['ABC', '-1.50'] },
        { row: 2, empty: false, cells: ['D', { hex: '40 40 40', filler: 'blanks' }] },
        { row: 3, empty: true },
        { row: 4, empty: true, cells: ['', { hex: '00 00 00', filler: 'zeros' }] },
      ],
    });
  });

  it('answers with the stage at which a call stopped', async () => {
    const call = (values: Record<string, unknown>) =>
      bridge.request<ProgramCallResponse>('programCall', {
        callId: 'c1', host: '127.0.0.1', user: 'U', password: 'p', secure: false, pcml: PCML, name: 'ORDERS',
        library: 'SALES', program: 'ORDERS', libraries: [], ccsid: null, timeoutSeconds: 10, values,
      });
    // Wrong values are found before anything is sent.
    expect(await call({ page: 'x' })).toMatchObject({ stage: 'values', valueErrors: [{ path: 'page' }] });
    expect(await call({})).toMatchObject({ stage: 'connect', job: null, outputs: [] });
  }, 20_000);
});

describe('ProgramCallService', () => {
  const dto = { library: 'SALES', program: 'ORDERS' } as ProgramCallDto;
  const setup = (overrides: Parameters<typeof makeProfile>[0] = {}, driver?: unknown) => {
    const profile = makeProfile({ type: 'db2i', host: 'ibmi.example.com', username: 'DEVUSER', ...overrides });
    const request = jest.fn().mockResolvedValue({ stage: 'done', durationMs: 5 });
    const resolve = jest.fn().mockResolvedValue({ connection: profile, password: 'secret' });
    const service = new ProgramCallService(
      { findOne: () => profile } as unknown as ConnectionsService,
      { getDriver: () => driver ?? new Db2iDriver({ request } as unknown as JdbcBridge) } as unknown as DriverFactory,
      { resolve } as unknown as ConnectionContextService,
    );
    return { service, request, resolve };
  };

  it('calls the program with the login of the connection', async () => {
    const { service, request } = setup({ ssl_mode: 'require' });
    await expect(service.call('c1', dto)).resolves.toMatchObject({ stage: 'done' });
    expect(request).toHaveBeenCalledWith('programCall', expect.objectContaining({ host: 'ibmi.example.com', user: 'DEVUSER', password: 'secret', secure: true, library: 'SALES' }));
  });

  it('calls nothing on read-only connections, over SSH or on other databases', async () => {
    const readOnly = setup({ options_json: JSON.stringify({ readOnly: true }) });
    await expect(readOnly.service.call('c1', dto)).rejects.toThrow(ForbiddenException);
    const ssh = setup({ options_json: JSON.stringify({ ssh: { enabled: true } }) });
    await expect(ssh.service.call('c1', dto)).rejects.toThrow(/SSH tunnel/);
    const other = setup({}, {});
    await expect(other.service.call('c1', dto)).rejects.toThrow(BadRequestException);
    for (const { resolve } of [readOnly, ssh, other]) expect(resolve).not.toHaveBeenCalled();
  });
});

describe('ProgramCallDto', () => {
  const errorsOf = (patch: Record<string, unknown>) => {
    const dto = plainToInstance(ProgramCallDto, {
      pcml: PCML, callId: '7b0c1c1e-63a5-4b9e-9a51-0d8c3f0f7a11', name: 'ORDERS', library: 'sales', program: 'orders',
      libraries: ['qgpl', 'ŞUBE'], ccsid: null, timeoutSeconds: 60, values: {}, ...patch,
    });
    return { dto, fields: validateSync(dto).map((error) => error.property) };
  };

  it('takes names as the system writes them', () => {
    const { dto, fields } = errorsOf({});
    expect(fields).toEqual([]);
    expect(dto).toMatchObject({ library: 'SALES', program: 'ORDERS', libraries: ['QGPL', 'ŞUBE'] });
    expect(errorsOf({ library: '*LIBL' }).fields).toEqual([]);
  });

  it('refuses what could become part of a command or path', () => {
    expect(errorsOf({ libraries: ['QGPL) CURLIB(X'] }).fields).toEqual(['libraries']);
    expect(errorsOf({ library: 'A/../B' }).fields).toEqual(['library']);
    expect(errorsOf({ program: 'TOOLONGNAME' }).fields).toEqual(['program']);
  });
});
