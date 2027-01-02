import type { ProjectKind } from '@tiger-developer-platform/contracts';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

const PACKAGES: Array<[name: string, kind: ProjectKind]> = [
  ['@nestjs/core', 'nestjs'],
  ['next', 'nextjs'],
  ['@angular/core', 'angular'],
  ['vue', 'vue'],
  ['react', 'react'],
];

const FILES: Array<[name: RegExp, kind: ProjectKind]> = [
  [/^(pom\.xml|build\.gradle(\.kts)?|settings\.gradle(\.kts)?)$/, 'java'],
  [/\.(sln|slnx|csproj|fsproj|vbproj)$/i, 'dotnet'],
  [/^(pyproject\.toml|requirements\.txt|setup\.py|Pipfile|manage\.py)$/, 'python'],
  [/^go\.mod$/, 'go'],
  [/^Cargo\.toml$/, 'rust'],
  [/^composer\.json$/, 'php'],
];

/** What a project is made with, by the files in its folder. */
export async function projectKind(root: string): Promise<ProjectKind | null> {
  const names = await fs.readdir(root).catch(() => [] as string[]);
  const found = FILES.find(([pattern]) => names.some((name) => pattern.test(name)))?.[1] ?? null;
  if (!names.includes('package.json')) return found;
  try {
    const { dependencies, devDependencies } = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8')) as Record<string, Record<string, string> | undefined>;
    const used = { ...devDependencies, ...dependencies };
    const kind = PACKAGES.find(([name]) => name in used)?.[1];
    if (kind) return kind;
  } catch {
    // Not valid just now.
  }
  // Tools such as formatters bring a package.json to projects of other languages.
  return found ?? 'node';
}
