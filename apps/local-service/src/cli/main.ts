import { Logger } from '@nestjs/common';

import { trustSystemRoots } from '../core/system-certificates';
import { runCli } from './run-cli';

/*
 * The command line tool (tiger-cli.cjs, built by apps/desktop/scripts/build-cli.mjs).
 * It uses the service's HTTP client, without its database or a server.
 */
trustSystemRoots();
Logger.overrideLogger(false);

const stop = new AbortController();
process.on('SIGINT', () => {
  if (stop.signal.aborted) process.exit(130);
  stop.abort();
});
process.on('SIGTERM', () => stop.abort());

void runCli(process.argv.slice(2), { out: (line) => console.log(line), error: (line) => console.error(line), env: process.env, signal: stop.signal }).then((code) => {
  process.exitCode = code;
  // Kept-alive connections would hold the process for a while.
  setTimeout(() => process.exit(code), 100).unref();
});
