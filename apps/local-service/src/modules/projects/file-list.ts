import type { ProjectFileList } from '@tiger-developer-platform/contracts';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { promisify } from 'node:util';

import { commandEnvironment } from '../../core/shell-environment';

const run = promisify(execFile);
const MAX_FILES = 50_000;
/** Folders with what is installed or built; only for folders that are not in a Git repository. */
const SKIPPED = new Set(['.git', '.svn', '.hg', 'node_modules', 'bower_components', 'dist', 'build', 'out', 'target', 'bin', 'obj', 'vendor', 'coverage', '.next', '.nuxt', '.gradle', '.idea', '.venv', 'venv', '__pycache__', '.cache', '.turbo', '.DS_Store']);

/** The files a user looks for: in a Git repository without those it ignores. */
export async function listFiles(root: string, max = MAX_FILES): Promise<ProjectFileList> {
  const files = (await gitFiles(root)) ?? (await walk(root, max + 1));
  return { files: files.slice(0, max), truncated: files.length > max };
}

/** Git with its full path: by its name alone, Windows would first take a program of that name in the project. */
function findGit(env: NodeJS.ProcessEnv): string | null {
  const name = process.platform === 'win32' ? 'git.exe' : 'git';
  const folders = (env.PATH ?? env.Path ?? '').split(path.delimiter).map((folder) => folder.replace(/^"|"$/g, ''));
  const git = folders.filter((folder) => path.isAbsolute(folder)).map((folder) => path.join(folder, name)).find(existsSync) ?? null;
  // Without the developer tools, this one on macOS only asks the user to install them.
  if (process.platform === 'darwin' && git === '/usr/bin/git' && !['/Library/Developer/CommandLineTools/usr/bin/git', '/Applications/Xcode.app/Contents/Developer/usr/bin/git'].some(existsSync)) return null;
  return git;
}

async function gitFiles(root: string): Promise<string[] | null> {
  const env: NodeJS.ProcessEnv = { ...commandEnvironment(process.env), GIT_OPTIONAL_LOCKS: '0' };
  const git = findGit(env);
  if (!git) return null;
  const list = async (...options: string[]) => {
    // The settings of a repository could name a program to run.
    const { stdout } = await run(git, ['-c', 'core.fsmonitor=false', 'ls-files', '-z', ...options], { cwd: root, env, maxBuffer: 128 * 1024 * 1024, timeout: 15_000, windowsHide: true });
    return stdout.split('\0').filter(Boolean);
  };
  try {
    const [files, deleted] = await Promise.all([list('--cached', '--others', '--exclude-standard'), list('--deleted')]);
    const gone = new Set(deleted);
    return [...new Set(files)].filter((file) => !gone.has(file) && !file.endsWith('/')).sort();
  } catch {
    return null;
  }
}

async function walk(root: string, max: number): Promise<string[]> {
  const files: string[] = [];
  let folders = [''];
  while (folders.length > 0 && files.length < max) {
    const next: string[] = [];
    for (const folder of folders) {
      const entries = await fs.readdir(path.join(root, folder), { withFileTypes: true }).catch(() => []);
      for (const entry of entries) {
        if (SKIPPED.has(entry.name)) continue;
        const name = folder ? `${folder}/${entry.name}` : entry.name;
        if (entry.isDirectory()) next.push(name);
        else files.push(name);
      }
      if (files.length >= max) break;
    }
    folders = next;
  }
  return files.sort();
}
