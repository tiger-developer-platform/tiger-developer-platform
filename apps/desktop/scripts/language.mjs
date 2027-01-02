#!/usr/bin/env node
/**
 * Language servers for the editor of projects:
 *
 * - typescript-language-server with the TypeScript compiler, for JavaScript,
 *   TypeScript and React: packages of the service, without what is not needed.
 * - Eclipse JDT LS for Java: an archive pinned in vendor/language, which is
 *   downloaded when it is not there. It runs on the bundled Java 21.
 *
 * Used by package.mjs. Run by itself it unpacks JDT LS for development, into
 * apps/local-service/language.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const vendorDir = path.join(repoRoot, 'vendor/language');
const serviceDir = path.join(repoRoot, 'apps/local-service');
const MARKER = '.tiger-version';

const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const readEntry = () => JSON.parse(readFileSync(path.join(vendorDir, 'language.lock.json'), 'utf8')).jdtls;

async function ensureArchive(entry, allowDownload) {
  const file = path.join(vendorDir, entry.file);
  if (existsSync(file) && sha256(readFileSync(file)) === entry.sha256) return file;
  if (!allowDownload) throw new Error(`${entry.file} is not in vendor/language. Copy it there from ${entry.url}`);

  console.log(`  downloading ${entry.file} (${Math.round(entry.size / 1_048_576)} MB)`);
  const response = await fetch(entry.url);
  if (!response.ok) throw new Error(`The download failed: ${response.status} ${entry.url}`);
  const data = Buffer.from(await response.arrayBuffer());
  if (sha256(data) !== entry.sha256) throw new Error(`Checksum mismatch for ${entry.file}; refusing to use it.`);
  writeFileSync(file, data);
  return file;
}

/** JDT LS with the configuration of one platform. */
async function unpackJdtls(destination, platform, arch, allowDownload) {
  const entry = readEntry();
  const archive = await ensureArchive(entry, allowDownload);
  rmSync(destination, { recursive: true, force: true });
  mkdirSync(destination, { recursive: true });
  // The system's own tar on Windows: that of Git takes "C:" for another computer.
  const systemTar = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe');
  execFileSync(process.platform === 'win32' && existsSync(systemTar) ? systemTar : 'tar', ['-xf', archive, '-C', destination], { stdio: 'inherit' });

  const system = { win32: 'win', darwin: 'mac' }[platform] ?? 'linux';
  const keep = `config_${system}${arch === 'arm64' && system !== 'win' ? '_arm' : ''}`;
  for (const name of readdirSync(destination)) {
    if (name === 'bin' || (name.startsWith('config_') && name !== keep)) rmSync(path.join(destination, name), { recursive: true });
  }
  if (!existsSync(path.join(destination, keep, 'config.ini'))) throw new Error(`JDT LS has no ${keep}.`);
  return entry;
}

const NEEDED = {
  'typescript-language-server': /^(lib\/cli\.mjs|package\.json|LICENSE.*)$/,
  // Without its translations, the command line and the types of its own API.
  typescript: /^(lib\/(_?tsserver|typescript|watchGuard)\.js|lib\/lib(\..+)?\.d\.ts|lib\/typesMap\.json|package\.json|LICENSE\.txt|ThirdPartyNoticeText\.txt)$/,
};

/** Everything for the packaged app, in one folder. */
export async function prepareLanguageServers(destination, platform, arch, { allowDownload = true } = {}) {
  rmSync(destination, { recursive: true, force: true });
  for (const [name, needed] of Object.entries(NEEDED)) {
    const root = realpathSync(path.join(serviceDir, 'node_modules', name));
    const files = readdirSync(root, { recursive: true }).map((file) => file.replaceAll('\\', '/')).filter((file) => needed.test(file));
    for (const file of files) cpSync(path.join(root, file), path.join(destination, name, file));
    console.log(`  ${name} ${JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).version} (${files.length} files)`);
  }
  const { version } = await unpackJdtls(path.join(destination, 'jdtls'), platform, arch, allowDownload);
  console.log(`  Eclipse JDT LS ${version}`);
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const destination = path.join(serviceDir, 'language/jdtls');
  const marker = path.join(destination, MARKER);
  const { version } = readEntry();
  if (existsSync(marker) && readFileSync(marker, 'utf8') === version) {
    console.log(`Eclipse JDT LS ${version} is there already.`);
  } else {
    await unpackJdtls(destination, process.platform, process.arch, true);
    writeFileSync(marker, version);
    console.log(`Eclipse JDT LS ${version} is in ${path.relative(repoRoot, destination)}.`);
  }
}
