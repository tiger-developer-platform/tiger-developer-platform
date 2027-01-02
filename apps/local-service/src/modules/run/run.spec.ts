import * as fs from 'node:fs';
import * as http from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import type { RunConfigurationPayload, TerminalEvent } from '@tiger-developer-platform/contracts';

import { SESSION_TOKEN_ENV } from '../../core/auth/session-token.guard';
import { BackupRegistry } from '../../core/backup/backup.registry';
import type { CredentialService } from '../../core/credentials/credential.service';
import { ItemCollectionsService } from '../../core/item-collections/item-collections.service';
import { SoftwareStore } from '../../core/software/software-store';
import { StorageService } from '../../core/storage/storage.service';
import { ProjectsService } from '../projects/projects.service';
import { TerminalsService } from '../terminal/terminals.service';
import { parseEnvFile, splitArguments } from './arguments';
import { classpathOptions } from './java/java-build';
import { javaRecipe } from './java/java.recipe';
import { JavaToolchains, javaVersion } from './java/jdks';
import { fileOfClass, findMainClasses, mainClasses } from './java/main-classes';
import type { RunRecipe } from './run-recipe';
import { RunService } from './run.service';

const posix = process.platform !== 'win32';
const until = async (ready: () => boolean) => {
  for (const end = Date.now() + 20_000; !ready(); ) {
    if (Date.now() > end) throw new Error('It took too long.');
    await delay(20);
  }
};

describe('arguments', () => {
  it.each([
    ['', []],
    ['a  b\nc', ['a', 'b', 'c']],
    [`"two words" 'and "these"' x"y z"`, ['two words', 'and "these"', 'xy z']],
    ['-Dpath=C:\\temp\\new "C:\\Program Files\\x"', ['-Dpath=C:\\temp\\new', 'C:\\Program Files\\x']],
    ['"" \\"quoted\\"', ['', '"quoted"']],
  ])('splits %j', (text, expected) => expect(splitArguments(text)).toEqual(expected));

  it('tells about a quote that is not closed', () => expect(() => splitArguments('a "b')).toThrow('not closed'));

  it('reads .env files', () => {
    expect(parseEnvFile('\uFEFF# comment\nA=1\r\nexport B = two words # note\nC="x # y\\nz"\nD=\'$A\'\nE=\n1=a=b\nnothing')).toEqual({ A: '1', B: 'two words', C: 'x # y\nz', D: '$A', E: '', 1: 'a=b' });
  });
});

describe('main classes', () => {
  const names = (source: string, file = 'src/A.java') => mainClasses(source, file).map(({ value, line }) => `${value}:${line}`);

  it('finds them by package and class', () => {
    expect(names('package com.example;\n\npublic final class App {\n  public static void main(String[] args) {\n  }\n}')).toEqual(['com.example.App:4']);
    expect(names('class A { static public void main(final String... a) {} }\nenum B { X { void f() {} }; public static void main(String args[]) {} }')).toEqual(['A:1', 'B:2']);
    expect(names('package a;\nclass Outer {\n  static class Inner {\n    public static void\n      main(String[] args) {}\n  }\n}')).toEqual(['a.Outer$Inner:5']);
    expect(names('void main() { }', 'Hello.java')).toEqual(['Hello:1']);
  });

  it('is not misled by comments, texts and other methods', () => {
    expect(names('class A { /* public static void main(String[] a) {} */ String s = "static void main(String[] a) {"; char c = \'{\'; }')).toEqual([]);
    expect(names('class A { private static void main(String[] a) {} void main(int x) {} void run() { new Object() { public void main(String[] a) {} }; } }')).toEqual([]);
    expect(names('class A { Class<?> c = B.class; String t = """\n } class X { " \n"""; public static void main(String[] a) {} }')).toEqual(['A:3']);
  });
});

it('reads the versions of Java', () => {
  expect(['1.8.0_432', '25', '21.0.13.1', '17.0.2-ea', 'x'].map(javaVersion)).toEqual(['8.0.432', '25.0.0', '21.0.13.1', '17.0.2', null]);
});

describe('runs', () => {
  let root: string;
  let storage: StorageService;
  let terminals: TerminalsService;
  let projects: ProjectsService;
  let runs: RunService;
  let projectId: string;
  let output: Map<string, string>;
  const token = process.env[SESSION_TOKEN_ENV];
  const project = () => path.join(root, 'my project');
  const put = (name: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(project(), name)), { recursive: true });
    fs.writeFileSync(path.join(project(), name), text);
  };
  const payload = (patch: Partial<RunConfigurationPayload> = {}): RunConfigurationPayload => ({ projectId, type: 'script', name: 'Mine', settings: { file: 'run.sh' }, args: '', workingDirectory: '', env: [], envFile: '', ...patch });
  const stateOf = (id: string) => runs.activeRuns().find((run) => run.configurationId === id);

  const script: RunRecipe = {
    type: { id: 'script', name: 'Script', extensions: ['.sh'], fields: [{ name: 'file', label: 'File', kind: 'target', required: true }, { name: 'options', label: 'Options', kind: 'lines' }] },
    targets: () => Promise.resolve([]),
    async run({ exec, started, settings, args, cwd, env, root: folder }) {
      if (fs.existsSync(path.join(folder, 'build.sh')) && (await exec({ file: '/bin/sh', args: [path.join(folder, 'build.sh')], cwd: folder }))) throw new Error('The build failed.');
      started();
      return exec({ file: '/bin/sh', args: [path.join(folder, settings.file), ...args], cwd, env });
    },
  };

  beforeEach(async () => {
    process.env[SESSION_TOKEN_ENV] = 'token';
    root = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), 'tiger-runs-')));
    process.env.TIGER_DATA_DIR = path.join(root, 'data');
    fs.mkdirSync(project());
    storage = new StorageService();
    storage.onModuleInit();
    projects = new ProjectsService(storage, new ItemCollectionsService(storage));
    terminals = new TerminalsService();
    output = new Map();
    terminals.watch({
      send: (event: TerminalEvent) => {
        if (event.type === 'data') output.set(event.id, (output.get(event.id) ?? '') + event.data);
        return true;
      },
      end: () => undefined,
    });
    const java = new JavaToolchains(new SoftwareStore(() => path.join(root, 'data', 'toolchains'), () => undefined));
    runs = new RunService(storage, { getSecret: () => Buffer.alloc(32, 7).toString('base64'), saveSecret: () => undefined } as unknown as CredentialService, new BackupRegistry(), projects, terminals, [script, javaRecipe(java)]);
    projectId = (await projects.add({ path: project() })).id;
  });
  afterEach(async () => {
    await terminals.onModuleDestroy();
    storage.onModuleDestroy();
    if (token === undefined) delete process.env[SESSION_TOKEN_ENV];
    else process.env[SESSION_TOKEN_ENV] = token;
    delete process.env.TIGER_DATA_DIR;
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('keeps what may be a password encrypted', () => {
    const wanted = payload({ args: '--password one', env: [{ name: 'DB', value: 'two' }], settings: { file: 'run.sh', options: '-Dp=three' }, envFile: '.env' });
    const { id, ...saved } = runs.create(wanted);
    expect(saved).toEqual(wanted);
    const row = storage.getDatabase().prepare('SELECT * FROM run_configurations').get();
    expect(JSON.stringify(row)).not.toMatch(/one|two|three/);
    expect(runs.update(id, payload({ name: ' Other ' }))).toEqual({ id, ...payload({ name: 'Other' }) });
    projects.remove(projectId);
    expect(runs.list()).toEqual([]);
  });

  it('refuses what cannot be run', async () => {
    expect(() => runs.create(payload({ settings: {} }))).toThrow('Enter "File"');
    expect(() => runs.create(payload({ args: '"a' }))).toThrow('not closed');
    expect(() => runs.create(payload({ type: 'cobol' }))).toThrow('cannot be run');
    await expect(runs.start(runs.create(payload({ workingDirectory: 'gone' })).id)).rejects.toThrow('was not found');
    await expect(runs.start(runs.create(payload({ envFile: '.env' })).id)).rejects.toThrow('.env was not found');
  });

  (posix ? describe : describe.skip)('of programs', () => {
    it('gives arguments, environment and folder, and keeps the output', async () => {
      put('.env', 'A=file\nB=file');
      put('run.sh', 'echo "[$1][$2][$A][$B][$(basename "$PWD")]"; exit 3');
      put('sub/x', '');
      const { id } = runs.create(payload({ args: '"a b" c', envFile: '.env', env: [{ name: 'B', value: 'own' }], workingDirectory: 'sub' }));
      const { terminalId } = await runs.start(id);
      await until(() => stateOf(id)?.state === 'ended');
      expect(stateOf(id)?.exitCode).toBe(3);
      await until(() => output.get(terminalId)!.includes('Finished with exit code 3'));
      expect(output.get(terminalId)).toContain('[a b][c][file][own][sub]');
      expect(terminals.has(terminalId)).toBe(true);
      expect(await terminals.running()).toEqual([]);
      terminals.close(terminalId);
      expect(stateOf(id)).toBeUndefined();
    });

    it('does not run what could not be built', async () => {
      put('build.sh', 'echo broken; exit 1');
      put('run.sh', 'echo ran');
      const { id } = runs.create(payload());
      const { terminalId } = await runs.start(id);
      await until(() => output.get(terminalId)?.includes('exit code 1') ?? false);
      expect(output.get(terminalId)).toContain('The build failed.');
      expect(output.get(terminalId)).not.toContain('ran');
    });

    it('lets a program finish when it is stopped, and ends it when it does not', async () => {
      put('run.sh', `trap 'echo bye; exit 7' TERM\necho ready\nwhile true; do sleep 0.05; done`);
      const { id } = runs.create(payload());
      const { terminalId } = await runs.start(id);
      await until(() => output.get(terminalId)?.includes('ready') ?? false);
      expect(await terminals.running()).toEqual([{ id: terminalId, name: 'the terminal', program: 'Mine' }]);
      runs.stop(id);
      await until(() => stateOf(id)?.state === 'ended');
      expect([stateOf(id)?.exitCode, output.get(terminalId)?.includes('bye')]).toEqual([7, true]);

      put('run.sh', `trap '' TERM\necho stubborn\nwhile true; do sleep 0.05; done`);
      const second = await runs.start(id);
      expect(terminals.has(terminalId)).toBe(false);
      await until(() => output.get(second.terminalId)?.includes('stubborn') ?? false);
      runs.stop(id);
      await delay(150);
      expect(stateOf(id)?.state).toBe('stopping');
      runs.stop(id);
      // `stop` a second time ends it at once.
      await until(() => stateOf(id)?.state === 'ended');
      expect(stateOf(id)?.exitCode).toBe(137);
    });

    it('stops what still runs before it runs again, and reads what is typed', async () => {
      put('run.sh', 'echo ready; read line; echo "got $line"');
      const { id } = runs.create(payload());
      const first = await runs.start(id);
      await until(() => output.get(first.terminalId)?.includes('ready') ?? false);
      await terminals.restartTask(first.terminalId);
      const second = stateOf(id)!;
      expect(second.terminalId).not.toBe(first.terminalId);
      expect(terminals.has(first.terminalId)).toBe(false);
      await until(() => output.get(second.terminalId)?.includes('ready') ?? false);
      terminals.write(second.terminalId, 'hello\r');
      await until(() => output.get(second.terminalId)!.includes('got hello'));
    });
  });

  describe('of Java', () => {
    it('finds the file of a class', async () => {
      put('src/com/example/App.java', 'package com.example; class App { public static void main(String[] a) {} }');
      put('src/Odd.java', 'class Different { public static void main(String[] a) {} }');
      expect((await findMainClasses(project())).map(({ value, path: file }) => [value, file])).toEqual([['com.example.App', 'src/com/example/App.java'], ['Different', 'src/Odd.java']]);
      expect(await fileOfClass(project(), 'Different')).toBe('src/Odd.java');
      expect(await fileOfClass(project(), 'org.gone.X')).toBeNull();
      expect(await runs.targets(projectId, 'java', 'src/Odd.java')).toHaveLength(1);
      await expect(runs.targets(projectId, 'java', '../x')).rejects.toThrow('not a valid name');
    });

    it('puts a long classpath in a file', () => {
      const long = Array.from({ length: 4000 }, (_, index) => `/libraries/with a space/library-${index}.jar`);
      expect(() => classpathOptions(long, 8, root)).toThrow('too long');
      const [option] = classpathOptions(long, 17, root);
      expect(fs.readFileSync(option.slice(1), 'utf8')).toMatch(/^-cp\n"\/libraries\/with a space/);
      expect(classpathOptions(['/a', '/b'], 17, root)).toEqual(['-cp', `/a${path.delimiter}/b`]);
    });

    it('compiles and runs a project without a build tool', async () => {
      const java = new JavaToolchains(new SoftwareStore(() => path.join(root, 'none'), () => undefined));
      const { defaultHome } = await java.list();
      // Only where a JDK is installed.
      if (!defaultHome) return;
      expect((await java.check(path.join(defaultHome, 'bin'))).home).toBe(defaultHome);
      put('src/com/example/App.java', 'package com.example;\npublic class App { public static void main(String[] a) throws Exception { System.out.println(Helper.text() + a[0] + System.getProperty("x") + System.getenv("Y") + new String(App.class.getResourceAsStream("note.txt").readAllBytes())); System.exit(4); } }');
      put('src/com/example/Helper.java', 'package com.example;\nclass Helper { static String text() { return "ğüş "; } }');
      put('src/com/example/note.txt', '-note');
      const { id } = runs.create(payload({ type: 'java', settings: { mainClass: 'com.example.App', vmOptions: '-Dx=-prop' }, args: 'arg', env: [{ name: 'Y', value: '-env' }] }));
      const { terminalId } = await runs.start(id);
      await until(() => stateOf(id)?.state === 'ended');
      await until(() => output.get(terminalId)!.includes('exit code'));
      expect(output.get(terminalId)).toContain('ğüş arg-prop-env-note');
      expect(stateOf(id)?.exitCode).toBe(4);
      expect(fs.readdirSync(project())).toEqual(['src']);

      put('src/com/example/Helper.java', 'broken');
      await runs.start(id);
      await until(() => stateOf(id)?.state === 'ended');
      const again = stateOf(id)!.terminalId;
      await until(() => output.get(again)!.includes('exit code'));
      expect(output.get(again)).toContain('could not be compiled');
    }, 30_000);
  });

  (posix ? it : it.skip)('downloads a JDK, checks it and deletes it', async () => {
    const files = path.join(root, 'jdk-17.0.9+1', ...(process.platform === 'darwin' ? ['Contents', 'Home'] : []));
    fs.mkdirSync(path.join(files, 'bin'), { recursive: true });
    for (const name of ['java', 'javac']) fs.writeFileSync(path.join(files, 'bin', name), '');
    fs.writeFileSync(path.join(files, 'release'), 'IMPLEMENTOR="Test"\nJAVA_VERSION="17.0.9"\n');
    const archive = path.join(root, 'jdk.tar.gz');
    execFileSync('tar', ['-czf', archive, '-C', root, 'jdk-17.0.9+1']);
    const data = fs.readFileSync(archive);
    let checksum = createHash('sha256').update(data).digest('hex');
    const server = http.createServer((_request, response) => response.end(data)).listen(0, '127.0.0.1');
    await until(() => server.listening);
    const store = new SoftwareStore(() => path.join(root, 'toolchains'), () => undefined);
    const asked: string[] = [];
    Object.assign(store, {
      readText: (url: string) => {
        asked.push(url);
        return Promise.resolve(JSON.stringify([{ binary: { package: { link: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`, name: 'jdk.tar.gz', checksum } }, version: { major: 17, minor: 0, security: 9 } }]));
      },
    });
    const java = new JavaToolchains(store);
    const finish = async () => {
      for (;;) {
        const [download] = (await java.list()).downloads;
        if (!download.progress) return download;
        await delay(20);
      }
    };
    try {
      java.download('17');
      const { home, error } = await finish();
      expect(error).toBeNull();
      expect(asked[0]).toContain('/assets/latest/17/hotspot?');
      const found = (await java.list()).installed.find((item) => item.home === home);
      expect(found).toMatchObject({ version: '17.0.9', name: 'Test', complete: true, managed: true });
      await expect(java.remove(root)).rejects.toThrow('Only a Java that the app');
      await java.remove(home!);
      expect((await java.list()).installed.some((item) => item.managed)).toBe(false);

      checksum = '0'.repeat(64);
      java.download('17');
      expect((await finish()).error).toContain('checksum differs');
      expect(() => java.download('../1')).toThrow('not a release');
    } finally {
      server.close();
    }
  });

  it('knows nothing of a configuration that is not there', async () => {
    await expect(runs.start(randomUUID())).rejects.toThrow('not there anymore');
  });
});
