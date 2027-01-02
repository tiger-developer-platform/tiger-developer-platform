#!/usr/bin/env node
/**
 * Bundles the command line tool (apps/local-service/src/cli) into one file,
 * apps/desktop/release/tiger-cli.cjs. The service must be built first
 * (pnpm package:cli does both).
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { build } from 'rolldown';

const desktopDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const output = path.join(desktopDir, 'release/tiger-cli.cjs');

await build({
  input: path.join(desktopDir, '../local-service/dist/cli/main.js'),
  platform: 'node',
  // Nest loads these only when they are installed.
  external: [/^@nestjs\/(microservices|websockets)(\/|$)/, /^class-(transformer|validator)/],
  // Native modules of the service's database and credential store, which the tool does not use.
  resolve: { alias: { 'better-sqlite3': false, '@napi-rs/keyring': false, 'node-pty': false } },
  logLevel: 'warn',
  output: { file: output, format: 'cjs', codeSplitting: false, minify: false, banner: '#!/usr/bin/env node' },
});

console.log(output);
