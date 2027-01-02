import { readFile } from 'node:fs/promises';
import * as path from 'node:path';

import { listFiles } from '../projects/file-list';

/** Read at the same time. */
const PARALLEL = 32;
const BUILD = /(?:^|\/)(?:pom\.xml|(?:build|settings)\.gradle(?:\.kts)?|\.classpath)$/;

/** The folder the packages begin in, by what a file says about its own; null when it is not in the folder of its package. */
export function sourceFolder(file: string, source: string): string | null {
  const text = source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, ' ');
  const name = /^\s*(?:@[\w.]+(?:\([^)]*\))?\s*)*package\s+([\p{L}\p{N}_$.]+)\s*;/u.exec(text)?.[1];
  const folder = path.posix.dirname(file) === '.' ? '' : path.posix.dirname(file);
  if (!name) return folder;
  const end = name.replaceAll('.', '/');
  if (folder === end) return '';
  return folder.endsWith(`/${end}`) ? folder.slice(0, -end.length - 1) : null;
}

/**
 * Where the sources of a project without a build tool are, which the server cannot find out.
 * Null for one with a build: the server asks that.
 */
export async function findSources(root: string): Promise<{ folders: string[]; file: string } | null> {
  const { files } = await listFiles(root);
  const sources = files.filter((file) => file.endsWith('.java'));
  if (!sources.length || files.some((file) => BUILD.test(file))) return null;
  const folders = new Set<string>();
  for (let start = 0; start < sources.length; start += PARALLEL) {
    const found = await Promise.all(sources.slice(start, start + PARALLEL).map(async (file) => sourceFolder(file, await readFile(path.join(root, file), 'utf8').catch(() => ''))));
    for (const folder of found) if (folder !== null) folders.add(folder);
  }
  return { folders: [...folders].sort(), file: sources[0] };
}
