import * as fs from 'node:fs';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';

import { EXIT, runCli } from './run-cli';

describe('Command line tool', () => {
  let directory: string;
  let server: http.Server;
  let requests: Array<{ url: string; authorization: string | undefined }>;

  beforeEach(async () => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tiger-cli-'));
    requests = [];
    server = http.createServer((request, response) => {
      requests.push({ url: request.url!, authorization: request.headers.authorization });
      response.setHeader('content-type', 'application/json');
      if (request.url === '/token') return response.end(JSON.stringify({ access_token: 'oauth-token-1', expires_in: 3600 }));
      response.statusCode = request.url!.startsWith('/missing') ? 404 : 200;
      return response.end(JSON.stringify({ token: 'issued-token-9', echo: request.headers.authorization ?? '' }));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  });

  afterEach(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(directory, { recursive: true, force: true });
  });

  const status = (expected: string) => ({ id: 't', enabled: true, source: 'status', path: '', operator: 'equals', expected });

  /** A run file with one step per path. */
  const save = (paths: string[], extra: Record<string, unknown> = {}, auth: Record<string, unknown> = { type: 'bearer', token: '{{apiKey}}' }) => {
    const host = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const file = path.join(directory, 'smoke.json');
    fs.writeFileSync(
      file,
      JSON.stringify({
        format: 'tiger-developer-platform/run',
        version: 1,
        kind: 'scenario',
        name: 'Smoke',
        scenarioName: 'Smoke',
        environmentName: 'Staging',
        secrets: ['apiKey'],
        config: null,
        bundle: {
          definition: {
            steps: paths.map((item, index) => ({
              kind: 'request',
              nodeId: `n${index}`,
              tests: [status('200'), { ...status(''), id: 'b', source: 'body', operator: 'notContains', expected: '{{apiKey}}' }].slice(0, item.startsWith('/missing') ? 2 : 1),
              extracts: [{ variable: 'sessionToken', source: 'json', path: 'token' }],
            })),
          },
          requests: paths.map((item, index) => ({
            node: { id: `n${index}`, kind: 'request', name: `Get ${item}`, request: { method: 'GET', url: `{{host}}${item}`, auth } },
            collectionId: 'c',
            location: 'Shop',
            folder: '',
            inheritedAuth: null,
            inheritedOwner: null,
            scripts: [],
          })),
          collectionVariables: { c: { host } },
          environmentVariables: {},
        },
        ...extra,
      }),
    );
    return file;
  };

  const run = async (args: string[], env: Record<string, string> = {}) => {
    const lines: string[] = [];
    const code = await runCli(args, { out: (line) => lines.push(line), error: (line) => lines.push(line), env, signal: new AbortController().signal });
    return { code, text: lines.join('\n') };
  };

  it('runs a scenario and writes reports without secrets', async () => {
    const [junit, html] = [path.join(directory, 'out/junit.xml'), path.join(directory, 'out/report.html')];
    const passed = await run(['run', save(['/a', '/b/{{sessionToken}}']), '--junit', junit, '--html', html], { TIGER_VAR_APIKEY: 'given-secret' });
    expect(passed.text).toContain('Passed: 2 of 2 steps, 2 of 2 checks');
    expect(passed.code).toBe(EXIT.passed);
    expect(requests.map((item) => item.authorization)).toEqual(['Bearer given-secret', 'Bearer given-secret']);
    expect(requests[1].url).toBe('/b/issued-token-9');
    expect(fs.readFileSync(junit, 'utf8')).toContain('<testsuite');
    for (const text of [passed.text, fs.readFileSync(junit, 'utf8'), fs.readFileSync(html, 'utf8')]) {
      expect(text).not.toContain('given-secret');
      expect(text).not.toContain('issued-token-9');
    }
  });

  it('fails when a check fails, and masks what it prints', async () => {
    const failed = await run(['run', save(['/missing']), '--var', 'apiKey=given-secret', '--quiet']);
    expect(failed.code).toBe(EXIT.failed);
    expect(failed.text).toContain('✗ 1. Get /missing 404');
    expect(failed.text).toContain('got 404');
    expect(failed.text).not.toContain('given-secret');
  });

  it('asks for missing secrets before anything is sent', async () => {
    const missing = await run(['run', save(['/a'])]);
    expect(missing.code).toBe(EXIT.unusable);
    expect(missing.text).toContain('TIGER_VAR_APIKEY');
    expect(requests).toEqual([]);
    expect((await run(['run', path.join(directory, 'none.json')])).code).toBe(EXIT.unusable);
    expect((await run(['run', save(['/a']), '--nope'])).code).toBe(EXIT.unusable);
    expect((await run(['--help'])).code).toBe(EXIT.passed);
  });

  it('reads values from a .env file and rows from a data file', async () => {
    const [env, data] = [path.join(directory, 'ci.env'), path.join(directory, 'rows.csv')];
    fs.writeFileSync(env, 'apiKey="from-file"\n');
    fs.writeFileSync(data, 'id\n1\n2\n');
    expect((await run(['run', save(['/item/{{id}}']), '--env-file', env, '--data', data])).code).toBe(EXIT.passed);
    expect(requests.map((item) => item.url)).toEqual(['/item/1', '/item/2']);
    expect(requests[0].authorization).toBe('Bearer from-file');
  });

  it('gets OAuth tokens with client credentials', async () => {
    const tokenUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/token`;
    const file = save(['/a', '/b'], {}, { type: 'oauth2', grantType: 'client_credentials', tokenUrl, clientId: 'ci', clientSecret: '{{apiKey}}' });
    expect((await run(['run', file, '--var', 'apiKey=client-secret'])).code).toBe(EXIT.passed);
    expect(requests.map((item) => item.url)).toEqual(['/token', '/a', '/token', '/b']); // Each request with settings of its own has its own token.
    expect(requests[1].authorization).toBe('Bearer oauth-token-1');
  });

  it('runs a load test against its thresholds', async () => {
    const threshold = (value: number) => ({ id: 'x', enabled: true, metric: 'p95', stepId: null, operator: 'below', value, abort: false });
    const config = (value: number) => ({ kind: 'load', config: { profile: { kind: 'constant', users: 2, seconds: 1 }, thinkTime: { minMs: 20, maxMs: 20 }, thresholds: [threshold(value)], environment: 'none' } });
    const junit = path.join(directory, 'load.xml');
    const passed = await run(['run', save(['/a'], config(5000)), '--var', 'apiKey=given-secret', '--junit', junit]);
    expect(passed.text).toMatch(/Passed: \d+ requests/);
    expect(passed.code).toBe(EXIT.passed);
    expect(fs.readFileSync(junit, 'utf8')).toContain('<testcase');
    expect((await run(['run', save(['/a'], config(0.0001)), '--var', 'apiKey=given-secret'])).code).toBe(EXIT.failed);
  }, 20_000);
});
