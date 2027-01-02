import * as path from 'node:path';

/** Folder of the language servers in the packaged app, put together by apps/desktop/scripts/language.mjs. */
const packaged = () => process.env.TIGER_LANGUAGE_DIR;

/** The server for JavaScript and TypeScript, and the compiler it asks; in development they are packages of the service. */
export function typescriptAssets(): { server: string; compiler: string } {
  const root = packaged() ?? path.join(process.cwd(), 'node_modules');
  return { server: path.join(root, 'typescript-language-server/lib/cli.mjs'), compiler: path.join(root, 'typescript/lib/tsserver.js') };
}

/** Eclipse JDT LS; in development it is unpacked by `npm run build:language`. */
export const jdtlsHome = (): string => path.join(packaged() ?? path.join(process.cwd(), 'language'), 'jdtls');
