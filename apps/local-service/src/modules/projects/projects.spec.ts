import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';

import { listFiles } from './file-list';
import { ProjectFiles } from './project-files';
import { projectKind } from './project-kind';

const base64 = (text: string) => Buffer.from(text).toString('base64');

describe('projects', () => {
  let root: string;
  let files: ProjectFiles;
  const put = (name: string, text = '') => {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), text);
  };
  const text = (name: string) => fs.readFileSync(path.join(root, name), 'utf8');

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(tmpdir(), 'tiger-projects-'));
    files = new ProjectFiles(root);
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  it.each(['../x', 'a/../../x', '/etc/passwd', 'a//b', './a', 'a\0b'])('does not take the path %j', async (name) => {
    expect(() => files.resolve(name)).toThrow('not a valid name');
    await expect(files.save({ path: name, data: '', version: null, overwrite: true })).rejects.toThrow('not a valid name');
  });

  it('never deletes or moves the project itself', async () => {
    await expect(files.delete('')).rejects.toThrow('Enter a name');
    await expect(files.move('', 'x')).rejects.toThrow('Enter a name');
  });

  it('lists folders first, in the order of numbers, without .git', async () => {
    for (const name of ['b.ts', 'a10.ts', 'a2.ts', 'src/x.ts', '.git/config', '.env']) put(name);
    expect((await files.list('')).entries?.map(({ name }) => name)).toEqual(['src', '.env', 'a2.ts', 'a10.ts', 'b.ts']);
    expect(await files.list('gone')).toEqual({ path: 'gone', entries: null, more: 0 });
  });

  it('saves only the version that was read', async () => {
    put('a.txt', 'one\r\n');
    fs.chmodSync(path.join(root, 'a.txt'), 0o755);
    const { data, version } = await files.read('a.txt');
    expect(Buffer.from(data, 'base64').toString()).toBe('one\r\n');
    const saved = await files.save({ path: 'a.txt', data: base64('two'), version });
    expect(await files.stamp('a.txt')).toBe(saved.stamp);
    if (process.platform !== 'win32') expect(fs.statSync(path.join(root, 'a.txt')).mode & 0o777).toBe(0o755);

    put('a.txt', 'from elsewhere');
    await expect(files.save({ path: 'a.txt', data: base64('three'), version: saved.version })).rejects.toMatchObject({ status: 409, response: { code: 'FILE_CHANGED' } });
    expect(text('a.txt')).toBe('from elsewhere');
    await files.save({ path: 'a.txt', data: base64('three'), version: saved.version, overwrite: true });
    expect(text('a.txt')).toBe('three');
  });

  it('notices a deleted file, and a new one in its place', async () => {
    await expect(files.save({ path: 'a.txt', data: '', version: 'old' })).rejects.toThrow('was deleted');
    await files.save({ path: 'new/a.txt', data: base64('x'), version: null });
    expect(text('new/a.txt')).toBe('x');
    await expect(files.save({ path: 'new/a.txt', data: '', version: null })).rejects.toThrow('was changed');
  });

  it('creates, renames and moves without replacing anything', async () => {
    await files.create('src/app/main.ts', false);
    await files.create('lib', true);
    await expect(files.create('src/app/main.ts', false)).rejects.toThrow('exists already');
    await expect(files.create('lib', true)).rejects.toThrow('exists already');
    put('lib/main.ts', 'other');
    await expect(files.move('src/app/main.ts', 'lib/main.ts')).rejects.toThrow('exists already');
    expect(text('lib/main.ts')).toBe('other');
    await expect(files.move('src', 'src/app/src')).rejects.toThrow('into itself');
    await files.move('src/app', 'lib/app');
    expect(fs.readdirSync(path.join(root, 'lib')).sort()).toEqual(['app', 'main.ts']);
    await files.move('lib/main.ts', 'lib/Main.ts');
    expect(fs.readdirSync(path.join(root, 'lib')).sort()).toEqual(['Main.ts', 'app']);
  });

  (process.platform === 'win32' ? it.skip : it)('deletes a link and not what it leads to', async () => {
    put('kept/a.txt', 'x');
    fs.symlinkSync(path.join(root, 'kept'), path.join(root, 'link'));
    expect((await files.list('')).entries).toContainEqual({ name: 'link', folder: true });
    await files.delete('link');
    expect(text('kept/a.txt')).toBe('x');
    await files.delete('kept');
    expect(fs.readdirSync(root)).toEqual([]);
  });

  it('does not open folders and very large files', async () => {
    fs.mkdirSync(path.join(root, 'src'));
    await expect(files.read('src')).rejects.toThrow('not a file');
    fs.truncateSync(path.join(root, (put('big'), 'big')), 11 * 1024 * 1024);
    await expect(files.read('big')).rejects.toThrow('too large');
  });

  it('lists the files for Quick Open', async () => {
    for (const name of ['src/ğ ı.ts', 'node_modules/x/index.js', 'logs/a.log', 'old.ts']) put(name);
    expect(await listFiles(root)).toEqual({ files: ['logs/a.log', 'old.ts', 'src/ğ ı.ts'], truncated: false });
    expect(await listFiles(root, 2)).toEqual({ files: ['logs/a.log', 'old.ts'], truncated: true });

    put('.gitignore', 'node_modules\n*.log\n');
    execFileSync('git', ['init', '-q'], { cwd: root });
    execFileSync('git', ['add', '-A'], { cwd: root });
    fs.rmSync(path.join(root, 'old.ts'));
    put('new.ts');
    expect((await listFiles(root)).files).toEqual(['.gitignore', 'new.ts', 'src/ğ ı.ts']);
    // A project inside of a repository.
    expect((await listFiles(path.join(root, 'src'))).files).toEqual(['ğ ı.ts']);
  });

  it('recognizes what a project is made with', async () => {
    expect(await projectKind(root)).toBeNull();
    put('package.json', 'not json');
    expect(await projectKind(root)).toBe('node');
    put('pom.xml');
    expect(await projectKind(root)).toBe('java');
    put('package.json', JSON.stringify({ dependencies: { '@nestjs/core': '1' }, devDependencies: { react: '1' } }));
    expect(await projectKind(root)).toBe('nestjs');
  });
});
