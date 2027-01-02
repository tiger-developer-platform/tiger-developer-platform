import type { Project } from '@tiger-developer-platform/contracts';

export const nameOf = (path: string) => path.slice(path.lastIndexOf('/') + 1);
export const folderOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')));
export const join = (folder: string, name: string) => (folder ? `${folder}/${name}` : name);

/** Whether it is this file or folder, or in it. */
export const isWithin = (path: string, folder: string) => folder === '' || path === folder || path.startsWith(`${folder}/`);

/** The path after a file or folder was moved. */
export const movedPath = (path: string, from: string, to: string) => (isWithin(path, from) ? `${to}${path.slice(from.length)}` : path);

/** As the system writes it. */
export function fullPath(project: Pick<Project, 'path'>, path: string): string {
  if (!path) return project.path;
  const separator = /^[a-z]:|^\\\\/i.test(project.path) ? '\\' : '/';
  return `${project.path.replace(/[\\/]$/, '')}${separator}${path.replaceAll('/', separator)}`;
}

/** The folders a file is in, from the top. */
export const foldersTo = (path: string) => path.split('/').slice(0, -1).map((_, index, parts) => parts.slice(0, index + 1).join('/'));
