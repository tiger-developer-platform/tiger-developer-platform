import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { commandEnvironment } from '../../../core/shell-environment';
import { computerTools } from './computer-tools';
import { plainOutput, runCommand } from './run-command';
import { WorkFolder } from './work-folder';

const posix = process.platform === 'win32' ? describe.skip : describe;

describe('Work on this computer', () => {
  let base: string;
  let root: string;
  let folder: WorkFolder;
  const environment = { ...process.env };
  const inRoot = (...parts: string[]) => path.join(root, ...parts);

  beforeEach(async () => {
    process.env.SHELL = '/bin/sh';
    base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tiger-computer-')));
    root = path.join(base, 'work');
    fs.mkdirSync(root);
    fs.writeFileSync(path.join(base, 'outside.txt'), 'private');
    folder = await WorkFolder.open(root);
  });
  afterEach(() => {
    fs.rmSync(base, { recursive: true, force: true });
    process.env = { ...environment };
  });

  it('creates, reads, changes and lists files', async () => {
    expect(await folder.write('a/b.txt', 'one two\r\nşğ')).toBe(`Created ${inRoot('a', 'b.txt')}`);
    expect(await folder.edit('a/b.txt', 'two', '$& 2')).toContain('Changed');
    expect(await folder.read('a/b.txt')).toBe('one $& 2\r\nşğ');
    expect(await folder.create('a/c/d')).toContain('Created');
    expect(await folder.create('a/c/d')).toContain('already exists');
    expect(await folder.list('a')).toBe('c/\nb.txt (14 bytes)');
    await expect(folder.edit('a/b.txt', 'none', 'x')).rejects.toThrow('is not in');
    await folder.write('twice', 'x x');
    await expect(folder.edit('twice', 'x', 'y')).rejects.toThrow('more than once');
  });

  it('refuses what is not text, not a file or not there', async () => {
    fs.writeFileSync(inRoot('binary'), Buffer.from([0xff, 0xfe, 0x00]));
    await expect(folder.read('binary')).rejects.toThrow('not a UTF-8 text file');
    await expect(folder.read('nothing')).rejects.toThrow('was not found');
    await expect(folder.read('.')).rejects.toThrow('is not a file');
    await expect(WorkFolder.open(inRoot('nothing'))).rejects.toThrow('was not found');
    await expect(WorkFolder.open('relative')).rejects.toThrow('full path');
  });

  it('stays in the folder', async () => {
    const outside = path.join(base, 'outside.txt');
    for (const name of ['../outside.txt', outside, 'a/../../outside.txt', '~/x', '../work2/x']) await expect(folder.resolve(name)).rejects.toThrow('outside of the folder');
    expect(await folder.resolve('..name')).toBe(inRoot('..name'));
    expect(await folder.resolve(inRoot('x'))).toBe(inRoot('x'));
  });

  posix('links', () => {
    it('does not follow links out of the folder', async () => {
      fs.symlinkSync(base, inRoot('up'));
      fs.symlinkSync(path.join(base, 'outside.txt'), inRoot('file'));
      fs.symlinkSync(path.join(base, 'new.txt'), inRoot('dangling'));
      await expect(folder.read('up/outside.txt')).rejects.toThrow('outside of the folder');
      await expect(folder.read('file')).rejects.toThrow('outside of the folder');
      await expect(folder.write('up/new.txt', 'x')).rejects.toThrow('outside of the folder');
      await expect(folder.write('dangling', 'x')).rejects.toThrow('leads nowhere');
      expect(fs.readdirSync(base).sort()).toEqual(['outside.txt', 'work']);
    });
  });

  posix('commands', () => {
    const run = (command: string, { signal = new AbortController().signal, timeoutMs = 10_000, onOutput = (_output: string) => {} } = {}) => runCommand(command, root, { signal, timeoutMs, onOutput });

    it('run in the folder and return output and exit code', async () => {
      expect(await run('pwd; echo problem >&2; exit 3')).toMatchObject({ output: expect.stringContaining(root) as string, code: 3, end: 'exit' });
      expect((await run('echo problem >&2')).output).toBe('problem\n');
    });

    it('do not get the variables of the app, input or a terminal', async () => {
      process.env.TIGER_SESSION_TOKEN = 'of-the-app';
      expect((await run('env; cat; test -t 0 || echo no terminal; (: < /dev/tty) 2>/dev/null || echo no tty')).output).toMatch(/no terminal\nno tty\n$/);
      expect((await run('env')).output).not.toContain('of-the-app');
      expect(commandEnvironment({ TIGER_X: '1', NODE_OPTIONS: '1', PATH: '/a', MY_TOKEN: 'b' })).toEqual({ PATH: '/a', MY_TOKEN: 'b' });
    });

    it('show their output while they run, and end with all they started when stopped', async () => {
      const stop = new AbortController();
      const live: string[] = [];
      const started = Date.now();
      const result = await run('(sleep 1; touch late) & echo started; sleep 30', {
        signal: stop.signal,
        onOutput: (output) => {
          live.push(output);
          stop.abort();
        },
      });
      expect(live).toEqual(['started\n']);
      expect(result).toMatchObject({ output: 'started\n', end: 'stopped' });
      expect(Date.now() - started).toBeLessThan(2000);
      await new Promise((resolve) => setTimeout(resolve, 1100));
      expect(fs.existsSync(inRoot('late'))).toBe(false);
    });

    it('end after their time, also when they ignore the request to end', async () => {
      expect(await run('sleep 30', { timeoutMs: 100 })).toMatchObject({ end: 'timeout' });
      expect(await run("trap '' TERM; while :; do sleep 0.1; done", { timeoutMs: 100 })).toMatchObject({ end: 'timeout' });
    }, 10_000);

    it('do not wait for programs left in the background', async () => {
      const started = Date.now();
      expect((await run('sleep 3 & echo done')).output).toBe('done\n');
      expect(Date.now() - started).toBeLessThan(2000);
    });

    it('keep the start and the end of a long output', async () => {
      const { output } = await run('echo first; yes 0123456789 | head -c 500000; echo; echo last');
      expect(output.length).toBeLessThan(60_000);
      expect(output).toMatch(/^first\n[^]*\[Left out: \d+ characters\][^]*last\n$/);
    });
  });

  it('shows output as a terminal leaves it', () => {
    expect(plainOutput('\x1b[32mok\x1b[0m\r\n10%\r50%\r100%\n\x1b]0;title\x07end\x07')).toBe('ok\n100%\nend');
  });

  it('says what a call does, and which can be allowed for the chat', async () => {
    fs.writeFileSync(inRoot('a.txt'), '1\n2\n3');
    fs.writeFileSync(inRoot('.env'), 'KEY=1');
    const { tools } = await computerTools(root);
    const tool = (name: string) => tools.find((item) => item.tool === name)!;
    expect(await tool('read_file').prepare({ path: 'a.txt' })).toEqual({ note: `Reads ${inRoot('a.txt')}`, harmless: true });
    expect(await tool('read_file').prepare({ path: '.env' })).toMatchObject({ harmless: false });
    expect(await tool('list_folder').prepare({ path: '.' })).toMatchObject({ harmless: true });
    expect(await tool('write_file').prepare({ path: 'a.txt', content: '' })).toEqual({ note: `Replaces all of ${inRoot('a.txt')}, which has 5 bytes now`, harmless: false });
    expect(await tool('run_command').prepare({ command: 'ls' })).toMatchObject({ harmless: false });
    expect(() => tool('run_command').prepare({ command: ' ' })).toThrow('empty');
    await expect(tool('read_file').prepare({ path: 1 })).rejects.toThrow('must be a text');
    const nothing = () => undefined;
    expect(await tool('read_file').run({ path: 'a.txt', from_line: 2 }, new AbortController().signal, nothing)).toEqual({ text: '2\n3', failed: false });
  });
});
