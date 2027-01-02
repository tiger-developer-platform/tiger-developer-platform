import type { TerminalEvent } from '@tiger-developer-platform/contracts';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { SESSION_TOKEN_ENV } from '../../core/auth/session-token.guard';
import { OutputHistory } from './output-history';
import { posixPrograms, windowsPrograms } from './running-programs';
import { distributionNames, findShells, type ShellSource } from './shells';
import { terminalEnvironment } from './terminal-environment';
import { TerminalsService } from './terminals.service';

const source = (platform: NodeJS.Platform, env: NodeJS.ProcessEnv, files: string[], more: Partial<ShellSource> = {}): ShellSource => ({
  platform,
  env,
  exists: (file) => files.includes(file),
  distributions: () => Promise.resolve([]),
  listed: () => [],
  ...more,
});

describe('shells of the computer', () => {
  it('finds them on Windows', async () => {
    const shells = await findShells(
      source(
        'win32',
        { SystemRoot: 'C:\\Windows', ProgramFiles: 'C:\\Program Files', ComSpec: 'C:\\Windows\\System32\\cmd.exe', PATH: 'C:\\x;"D:\\Git\\cmd"' },
        [
          'C:\\Program Files\\PowerShell\\7\\pwsh.exe',
          'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
          'C:\\Windows\\System32\\cmd.exe',
          'D:\\Git\\cmd\\git.exe',
          'D:\\Git\\bin\\bash.exe',
          'C:\\Windows\\System32\\wsl.exe',
        ],
        { distributions: () => Promise.resolve(['Ubuntu']) },
      ),
    );
    expect(shells.map(({ id, path }) => [id, path])).toEqual([
      ['pwsh', 'C:\\Program Files\\PowerShell\\7\\pwsh.exe'],
      ['powershell', 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'],
      ['cmd', 'C:\\Windows\\System32\\cmd.exe'],
      ['git-bash', 'D:\\Git\\bin\\bash.exe'],
      ['wsl:Ubuntu', 'C:\\Windows\\System32\\wsl.exe'],
    ]);
    expect(shells[4].args).toEqual(['-d', 'Ubuntu']);
  });

  it('does not take the bash of WSL for Git Bash', async () => {
    const shells = await findShells(source('win32', { SystemRoot: 'C:\\Windows', Path: 'C:\\Windows\\System32' }, ['C:\\Windows\\System32\\bash.exe', 'C:\\Windows\\System32\\cmd.exe']));
    expect(shells.map(({ id }) => id)).toEqual(['cmd']);
  });

  it('puts the shell of the user first, and one of each name', async () => {
    const files = ['/opt/homebrew/bin/bash', '/bin/bash', '/bin/zsh', '/bin/sh', '/usr/local/bin/pwsh'];
    const listed = () => ['/bin/bash', '/bin/sh', '/bin/zsh'];
    const mac = await findShells(source('darwin', { SHELL: '/opt/homebrew/bin/bash' }, files, { listed }));
    expect(mac.map(({ name, path, args }) => [name, path, args])).toEqual([
      ['bash', '/opt/homebrew/bin/bash', ['-l']],
      ['zsh', '/bin/zsh', ['-l']],
      ['PowerShell', '/usr/local/bin/pwsh', []],
    ]);
    const linux = await findShells(source('linux', {}, ['/bin/sh']));
    expect(linux).toEqual([{ id: 'sh', name: 'sh', path: '/bin/sh', args: [] }]);
  });

  it('reads the list of WSL', () => {
    expect(distributionNames('\uFEFFUbuntu-24.04\r\ndocker-desktop\r\ndocker-desktop-data\r\nDebian\r\n\r\n')).toEqual(['Ubuntu-24.04', 'Debian']);
  });
});

describe('programs in a terminal', () => {
  it('finds the one in front on macOS and Linux', () => {
    const list = '  100   100 -zsh\n  200   250 /bin/zsh\n  250   250 /usr/bin/vim\n  300    -1 zsh\n  400   499 zsh\n';
    expect([...posixPrograms([100, 200, 300, 400, 999], list)]).toEqual([
      [200, 'vim'],
      [400, 'A program'],
    ]);
  });

  it('finds them below the shell on Windows', () => {
    const list = ['10 1 powershell.exe', '11 10 conhost.exe', '20 1 bash.exe', '21 20 bash.exe', '22 21 node.exe', '30 1 cmd.exe', '31 30 cmd.exe', '1 31 explorer.exe'].join('\r\n');
    expect([...windowsPrograms([10, 20], list)]).toEqual([[20, 'node']]);
  });
});

describe('environment of a terminal', () => {
  it('leaves out what belongs to the app', () => {
    const env = terminalEnvironment({ PATH: '/bin', TIGER_SESSION_TOKEN: 'x', ELECTRON_RUN_AS_NODE: '1', APPDIR: '/a', LANG: 'tr_TR.UTF-8' }, 'linux');
    expect(env).toEqual({ PATH: '/bin', LANG: 'tr_TR.UTF-8', TERM: 'xterm-256color', COLORTERM: 'truecolor', TERM_PROGRAM: 'Tiger-Developer-Platform' });
  });

  it('gives a UTF-8 language on macOS when there is none', () => {
    expect(terminalEnvironment({}, 'darwin').LANG).toMatch(/\.UTF-8$/);
    expect(terminalEnvironment({ LC_ALL: 'C' }, 'darwin').LANG).toBeUndefined();
  });
});

describe('output that is kept', () => {
  it('keeps the end, from the start of a line', () => {
    const history = new OutputHistory(10);
    history.add('first line\n');
    history.add('second\n');
    history.add('third\n');
    expect(history.text()).toBe('third\n');
    history.add('x');
    expect(history.text()).toBe('third\nx');
  });
});

(process.platform === 'win32' ? describe.skip : describe)('terminals', () => {
  const token = process.env[SESSION_TOKEN_ENV];
  let service: TerminalsService;
  let events: TerminalEvent[];
  let folder: string;
  let ready: boolean;

  const shown = (id: string) => events.map((event) => ((event.type === 'data' || event.type === 'replay') && event.id === id ? event.data : '')).join('');
  const until = async (check: () => boolean | Promise<boolean>) => {
    for (let i = 0; i < 400; i++) {
      if (await check()) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error(`Not seen in: ${JSON.stringify(events).slice(-2000)}`);
  };
  const watch = () => service.watch({ send: (event) => (events.push(structuredClone(event)), ready), end: () => undefined });

  beforeEach(() => {
    process.env[SESSION_TOKEN_ENV] = 'secret-of-the-app';
    folder = realpathSync(mkdtempSync(join(tmpdir(), 'terminal-')));
    service = new TerminalsService();
    (service as unknown as { found: unknown }).found = Promise.resolve([{ id: 'sh', name: 'sh', path: '/bin/sh', args: [], env: { PS1: '> ' } }]);
    events = [];
    ready = true;
  });
  afterEach(async () => {
    await service.onModuleDestroy();
    rmSync(folder, { recursive: true, force: true });
    if (token === undefined) delete process.env[SESSION_TOKEN_ENV];
    else process.env[SESSION_TOKEN_ENV] = token;
  });

  it('runs a shell in the folder, without the secrets of the app', async () => {
    watch();
    const { id } = await service.open({ cols: 90, rows: 20, folder });
    service.write(id, 'pwd; stty size; echo "[$TIGER_SESSION_TOKEN] ğüş"\r');
    await until(() => shown(id).includes('[] ğüş\r\n'));
    expect(shown(id)).toContain(`\n${folder}\r\n20 90\r\n`);
    service.resize(id, 100, 30);
    service.write(id, 'stty size\r');
    await until(() => shown(id).includes('\n30 100\r\n'));
  });

  it('shows a window that comes later what was there, and the end of the shell', async () => {
    const { id } = await service.open({ cols: 80, rows: 24 });
    service.write(id, 'echo one-$((1+1))\r');
    await until(() => {
      events = [];
      watch()();
      return shown(id).includes('one-2');
    });
    expect(events.map(({ type }) => type)).toEqual(['start', 'replay']);
    watch();
    service.write(id, 'exit 3\r');
    await until(() => events.some((event) => event.type === 'terminal' && event.terminal.exit?.code === 3));
    service.close(id);
    expect(events.at(-1)).toEqual({ type: 'closed', id });
    expect(() => service.write(id, 'x')).toThrow('This terminal is closed.');
  });

  it('knows which one runs a program', async () => {
    watch();
    const first = await service.open({ cols: 80, rows: 24 });
    const second = await service.open({ cols: 80, rows: 24 });
    expect([first.name, second.name]).toEqual(['sh', 'sh 2']);
    await until(() => shown(first.id).includes('> ') && shown(second.id).includes('> '));
    expect(await service.running()).toEqual([]);
    service.write(second.id, 'sleep 60\r');
    await until(async () => (await service.running()).length > 0);
    expect(await service.running()).toEqual([{ id: second.id, name: 'sh 2', program: 'sleep' }]);
  });

  it('makes a program wait for a window that cannot keep up', async () => {
    watch();
    const { id } = await service.open({ cols: 80, rows: 24 });
    await until(() => shown(id).includes('> '));
    ready = false;
    service.write(id, 'yes\r');
    // The program may have to wait before its first line.
    await until(() => shown(id).includes('yes'));
    // It stops as soon as what was on its way has come, which takes longer on a busy computer.
    let size = -1;
    while (shown(id).length !== size) {
      size = shown(id).length;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    service.resume();
    await until(() => shown(id).length > size);
  });

  it('refuses a folder that is not there, and a service without a token', async () => {
    await expect(service.open({ cols: 80, rows: 24, folder: join(folder, 'no') })).rejects.toThrow('was not found');
    delete process.env[SESSION_TOKEN_ENV];
    await expect(service.open({ cols: 80, rows: 24 })).rejects.toThrow('only in the desktop app');
  });
});
