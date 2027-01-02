import type { Options, Plugin } from 'prettier';

import { findIndent } from './encoding.ts';
import { foldersTo, join, nameOf } from './paths.ts';

/** Loads the plugins of a parser; the first one is its language. */
interface Formatter {
  parser: string;
  plugins: () => Promise<Array<{ default: Plugin } | Plugin>>;
  /** Prettier can format a part of the file. */
  ranges?: boolean;
}

const estree = () => import('prettier/plugins/estree');
const scripts = () => Promise.all([import('prettier/plugins/babel'), estree()]);
const styles = () => Promise.all([import('prettier/plugins/postcss')]);
/** Files in which others can be embedded. */
const pages = () => Promise.all([import('prettier/plugins/html'), import('prettier/plugins/babel'), import('prettier/plugins/typescript'), estree(), import('prettier/plugins/postcss')]);

const FORMATTERS: Array<[extensions: string, formatter: Formatter]> = [
  ['ts mts cts tsx', { parser: 'typescript', plugins: () => Promise.all([import('prettier/plugins/typescript'), estree()]), ranges: true }],
  ['js mjs cjs jsx', { parser: 'babel', plugins: scripts, ranges: true }],
  ['json webmanifest', { parser: 'json', plugins: scripts, ranges: true }],
  ['jsonc json5', { parser: 'jsonc', plugins: scripts, ranges: true }],
  ['css', { parser: 'css', plugins: styles, ranges: true }],
  ['scss', { parser: 'scss', plugins: styles, ranges: true }],
  ['less', { parser: 'less', plugins: styles, ranges: true }],
  ['html htm', { parser: 'html', plugins: pages }],
  ['vue', { parser: 'vue', plugins: pages }],
  ['md markdown', { parser: 'markdown', plugins: () => Promise.all([import('prettier/plugins/markdown')]) }],
  ['mdx', { parser: 'mdx', plugins: () => Promise.all([import('prettier/plugins/markdown'), import('prettier/plugins/babel'), estree()]) }],
  ['yaml yml', { parser: 'yaml', plugins: () => Promise.all([import('prettier/plugins/yaml')]) }],
  ['graphql gql', { parser: 'graphql', plugins: () => Promise.all([import('prettier/plugins/graphql')]), ranges: true }],
  ['java', { parser: 'java', plugins: () => Promise.all([import('prettier-plugin-java')]) }],
];

const extensionOf = (path: string) => nameOf(path).split('.').slice(1).pop()?.toLowerCase() ?? '';
const formatterOf = (path: string): Formatter | null => FORMATTERS.find(([extensions]) => extensions.split(' ').includes(extensionOf(path)))?.[1] ?? (nameOf(path) === '.prettierrc' ? { parser: 'json', plugins: scripts } : null);

/** Whether the whole file can be formatted; of others only the indentation is corrected. */
export const canFormat = (path: string) => extensionOf(path) === 'sql' || formatterOf(path) !== null;
export const canFormatRange = (path: string) => formatterOf(path)?.ranges === true;

export async function formatText(path: string, text: string, config: Options, range?: { from: number; to: number }): Promise<string> {
  const indent = findIndent(text) ?? (extensionOf(path) === 'java' ? '    ' : '  ');
  if (extensionOf(path) === 'sql') {
    const { format } = await import('sql-formatter');
    return `${format(text, { language: 'sql', keywordCase: 'upper', useTabs: indent === '\t', tabWidth: indent === '\t' ? 4 : indent.length })}\n`;
  }
  const formatter = formatterOf(path);
  if (!formatter) throw new Error('Files of this kind cannot be formatted.');
  const [{ format }, plugins] = await Promise.all([import('prettier/standalone'), formatter.plugins()]);
  return format(text, {
    // What the file looks like already, unless the project says something else.
    useTabs: indent === '\t',
    tabWidth: indent === '\t' ? 4 : indent.length,
    printWidth: 120,
    ...config,
    parser: formatter.parser,
    plugins: plugins.map((plugin) => ('default' in plugin ? (plugin.default as Plugin) : (plugin as Plugin))),
    // The editor has its own line endings.
    endOfLine: 'lf',
    ...(range && { rangeStart: range.from, rangeEnd: range.to }),
  });
}

const SAFE = new Set(['arrowParens', 'bracketSameLine', 'bracketSpacing', 'embeddedLanguageFormatting', 'experimentalOperatorPosition', 'experimentalTernaries', 'htmlWhitespaceSensitivity', 'jsxSingleQuote', 'objectWrap', 'printWidth', 'proseWrap', 'quoteProps', 'semi', 'singleAttributePerLine', 'singleQuote', 'tabWidth', 'trailingComma', 'useTabs', 'vueIndentScriptAndStyle']);
const value = (text: string): unknown => (/^(true|false|\d+)$/.test(text) ? (JSON.parse(text) as unknown) : text.replace(/^(["'])(.*)\1$/, '$2'));

/** The options in a configuration file: JSON, or the simple lines of YAML. */
export function readConfig(name: string, text: string): Options | null {
  let found: Record<string, unknown> | undefined;
  try {
    const json = JSON.parse(text) as Record<string, unknown>;
    found = name === 'package.json' ? (json.prettier as typeof found) : json;
  } catch {
    if (name === 'package.json') return null;
    found = Object.fromEntries([...text.matchAll(/^(\w+):[ \t]*([^#\r\n]+?)[ \t]*(?:#.*)?$/gm)].map(([, key, word]) => [key, value(word)]));
  }
  if (!found || typeof found !== 'object') return null;
  return Object.fromEntries(Object.entries(found).filter(([key]) => SAFE.has(key)));
}

const CONFIG_FILES = ['.prettierrc', '.prettierrc.json', '.prettierrc.yaml', '.prettierrc.yml', 'package.json'];

/** The Prettier options of the project: of the nearest file that has some. */
export async function findConfig(path: string, list: (folders: string[]) => Promise<Array<{ path: string; names: string[] }>>, read: (path: string) => Promise<string>): Promise<Options> {
  const folders = ['', ...foldersTo(path)].reverse();
  const found = await list(folders);
  for (const folder of folders) {
    const names = found.find((item) => item.path === folder)?.names ?? [];
    for (const name of CONFIG_FILES.filter((file) => names.includes(file))) {
      const config = readConfig(name, await read(join(folder, name)).catch(() => ''));
      if (config) return config;
    }
  }
  return {};
}
