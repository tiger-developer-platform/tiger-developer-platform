import type { HttpSendRequest, HttpSendResponse, LoadRunDetail } from '@tiger-developer-platform/contracts';
import type { ScenarioStepResult } from '@tiger-developer-platform/http-engine/scenario';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import * as path from 'node:path';
import { parseArgs, parseEnv } from 'node:util';
import { EnvHttpProxyAgent, setGlobalDispatcher } from 'undici';

import type { CredentialService } from '../core/credentials/credential.service';
import type { StorageService } from '../core/storage/storage.service';
import { HttpClientService } from '../modules/http/http-client.service';
import { OAuthService } from '../modules/http/oauth/oauth.service';

/** Exit codes: everything passed, a check or threshold failed, the run could not be made. */
export const EXIT = { passed: 0, failed: 1, unusable: 2 } as const;

export interface CliHost {
  out: (line: string) => void;
  error: (line: string) => void;
  env: Record<string, string | undefined>;
  /** Stops the run (Ctrl+C). */
  signal: AbortSignal;
}

const USAGE = `Runs scenarios and load tests exported from Tiger Developer Platform.

Usage: node tiger-cli.cjs run <file> [options]

The file is made in the app: right-click a scenario or a load test and choose
"Export for Command Line…".

Options:
  --var <name=value>   Value of a variable (may be repeated)
  --env-file <file>    Values in a .env file (NAME=value lines)
  --data <file>        CSV or JSON data file to use instead of the scenario's
  --junit <file>       Writes a JUnit XML report
  --html <file>        Writes an HTML report
  --insecure           Accepts any TLS certificate
  --quiet              Prints only failures and the summary
  --help               Shows this help

Secrets are not in the file. Give them with --var, --env-file, or environment
variables named TIGER_VAR_<NAME> (for example TIGER_VAR_API_KEY for api-key).

Exit codes: 0 passed, 1 failed, 2 the run could not be made.`;

/** The engine is an ES module; the tool is CommonJS. */
const engine = () =>
  Promise.all([
    import('@tiger-developer-platform/http-engine/run-file'),
    import('@tiger-developer-platform/http-engine/load-bundle'),
    import('@tiger-developer-platform/http-engine/load-runner'),
    import('@tiger-developer-platform/http-engine/load-samples'),
    import('@tiger-developer-platform/http-engine/load-report'),
    import('@tiger-developer-platform/http-engine/scenario'),
    import('@tiger-developer-platform/http-engine/scenario-data'),
    import('@tiger-developer-platform/http-engine/scenario-report'),
    import('@tiger-developer-platform/http-engine/secrets'),
  ]).then(([file, bundle, runner, samples, loadReport, scenario, data, report, secrets]) => ({ ...file, ...bundle, ...runner, ...samples, ...loadReport, ...scenario, ...data, ...report, ...secrets }));

type Engine = Awaited<ReturnType<typeof engine>>;

/** A problem with how the tool was called, shown without a stack. */
class UsageError extends Error {}

const readText = async (file: string, what: string) => {
  try {
    return await readFile(file, 'utf8');
  } catch (error) {
    throw new UsageError(`The ${what} ${file} could not be read: ${(error as Error).message}`);
  }
};

const environmentName = (variable: string) => `TIGER_VAR_${variable.replace(/[^A-Za-z0-9]+/g, '_').toUpperCase()}`;

/** Values given for variables; --var wins over the .env file, which wins over the environment. */
async function givenValues(names: string[], options: { var?: string[]; 'env-file'?: string }, env: CliHost['env']): Promise<Record<string, string>> {
  const values: Record<string, string> = {};
  for (const name of names) {
    const value = env[environmentName(name)];
    if (value !== undefined) values[name] = value;
  }
  if (options['env-file']) {
    for (const [name, value] of Object.entries(parseEnv(await readText(options['env-file'], '.env file')))) if (value !== undefined) values[name] = value;
  }
  for (const pair of options.var ?? []) {
    const at = pair.indexOf('=');
    if (at < 1) throw new UsageError(`--var needs name=value, not "${pair}".`);
    values[pair.slice(0, at).trim()] = pair.slice(at + 1);
  }
  return values;
}

/** Sends requests as the app does, with what differs on another computer. */
function sender(file: string, insecure: boolean) {
  // Tokens are kept in memory: those of owners named "tab-" are never stored.
  const oauth = new OAuthService(null as unknown as StorageService, null as unknown as CredentialService);
  const client = new HttpClientService(oauth);
  const folder = path.dirname(path.resolve(file));
  return {
    close: () => {
      client.onModuleDestroy();
      oauth.onModuleDestroy();
    },
    send: (request: HttpSendRequest, signal: AbortSignal): Promise<HttpSendResponse> =>
      client.send(
        {
          ...request,
          ...(insecure ? { insecure: true } : {}),
          ...(request.oauth ? { oauth: { owner: `tab-${request.oauth.owner}`, config: { ...request.oauth.config, ...(insecure ? { insecure: true } : {}) } } } : {}),
          // Uploaded files that are not at their path are looked for next to the run file.
          ...(request.multipart
            ? {
                multipart: request.multipart.map((part) => {
                  if (!part.file?.path || existsSync(part.file.path)) return part;
                  const beside = path.join(folder, path.basename(part.file.fileName));
                  return existsSync(beside) ? { ...part, file: { ...part.file, path: beside } } : part;
                }),
              }
            : {}),
        },
        signal,
      ),
  };
}

async function writeReport(file: string, text: string) {
  await mkdir(path.dirname(path.resolve(file)), { recursive: true });
  await writeFile(file, text);
}

/** The value with `change` made to every text in it. */
function mapTexts<T>(value: T, change: (text: string) => string): T {
  if (typeof value === 'string') return change(value) as T;
  if (Array.isArray(value)) return value.map((item) => mapTexts(item as unknown, change)) as T;
  if (typeof value === 'object' && value !== null) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, mapTexts(item as unknown, change)])) as T;
  return value;
}

const plural = (count: number, one: string) => `${count} ${one}${count === 1 ? '' : 's'}`;

/** One step of a scenario: its line, and what failed under it. */
function printStep(result: ScenarioStepResult, failed: boolean, quiet: boolean, out: (line: string) => void) {
  if (result.kind === 'delay' || (quiet && !failed)) return;
  if (typeof result.skipped === 'string') return out(`  - ${result.position}. ${result.name} (skipped: ${result.skipped})`);
  const answer = result.status === null ? '' : ` ${result.status}, ${result.totalMs ?? 0} ms`;
  out(`  ${failed ? '✗' : '✓'} ${result.position}. ${result.name || '(deleted request)'}${answer}${(result.attempts ?? 1) > 1 ? ` (try ${result.attempts})` : ''}`);
  if (result.error) out(`      ${result.error}`);
  for (const test of result.tests) if (!test.passed) out(`      ${test.label}: ${test.message ?? `got ${(test.actual ?? 'nothing').slice(0, 300)}`}`);
}

interface Run {
  engine: Engine;
  file: ReturnType<Engine['readRunFile']>;
  filled: ReturnType<Engine['fillRunFile']>;
  dependencies: ReturnType<Engine['bundleDependencies']>;
  options: { junit?: string; html?: string; quiet?: boolean };
  host: CliHost;
}

async function runScenarioFile({ engine: tools, file, filled, dependencies, options, host }: Run): Promise<number> {
  const secrets = new Set(tools.bundleSecrets(filled.bundle));
  /** Everything printed or written goes through this: secrets given to the run, and those it got. */
  const masked = <T>(value: T): T => mapTexts(value, tools.secretReplacer([...secrets], () => tools.MASK));
  const results: ScenarioStepResult[] = [];
  const startedAt = new Date().toISOString();
  const iterations = tools.iterationCount(filled.definition);
  let iteration = 0;
  const summary = await tools.runScenario(filled.definition, host.signal, {
    ...dependencies,
    onResult: (result) => {
      for (const extract of result.extracts) if (extract.value && extract.value.length >= tools.MIN_SECRET && tools.SECRET_NAME.test(extract.variable)) secrets.add(extract.value);
      results.push(result);
      if (iterations > 1 && !options.quiet && result.iteration !== iteration) host.out(`Iteration ${result.iteration} of ${iterations}`);
      iteration = result.iteration;
      printStep(masked(result), tools.failedResult(result), options.quiet === true, host.out);
    },
  });
  const run = { scenario: file.name, startedAt, environment: file.environmentName, summary, results: masked(results) };
  if (options.junit) await writeReport(options.junit, tools.junitReport(run));
  if (options.html) await writeReport(options.html, tools.htmlReport(run));
  host.out(
    `${summary.failedSteps ? 'Failed' : summary.stopped ? 'Stopped' : 'Passed'}: ${summary.steps - summary.failedSteps} of ${plural(summary.steps, 'step')}, ${summary.checks - summary.failedChecks} of ${plural(summary.checks, 'check')} passed in ${(summary.totalMs / 1000).toFixed(1)} s`,
  );
  if (!summary.steps && !summary.stopped) host.error('Warning: no step ran; every one was skipped by its condition.');
  return summary.failedSteps || summary.stopped ? EXIT.failed : EXIT.passed;
}

async function runLoadFile({ engine: tools, file, filled, dependencies, options, host }: Run): Promise<number> {
  const config = file.config!;
  const secrets = tools.bundleSecrets(filled.bundle);
  const runner = new tools.LoadRunner({
    config,
    definition: filled.definition,
    dependencies,
    secrets,
    onPoint: (point) => {
      if (!options.quiet && point.second % 5 === 0) host.out(`  ${point.second} s: ${point.users} users, ${point.requests} req/s, ${point.failed} failed, p95 ${Math.round(point.p95)} ms`);
    },
  });
  const run = { id: randomUUID(), planId: '', startedAt: new Date().toISOString(), started: Date.now(), config, scenarioName: file.name, environmentName: file.environmentName, runner };
  const stop = () => runner.stop();
  if (host.signal.aborted) stop();
  host.signal.addEventListener('abort', stop, { once: true });
  let detail: LoadRunDetail;
  try {
    const result = await runner.run();
    detail = tools.loadRunDetail(run, tools.loadRunStatus(result), result, null);
  } catch (error) {
    detail = tools.loadRunDetail(run, 'error', null, error instanceof Error ? error.message : String(error));
  }
  detail = mapTexts(detail, tools.secretReplacer(secrets, () => tools.MASK));
  if (options.junit) await writeReport(options.junit, tools.loadJunitReport(detail));
  if (options.html) await writeReport(options.html, tools.loadHtmlReport(detail));
  const { totals } = detail;
  for (const threshold of detail.thresholds) if (!options.quiet || !threshold.passed) host.out(`  ${threshold.passed ? '✓' : '✗'} ${threshold.label}`);
  for (const issue of detail.issues.slice(0, 5)) host.out(`  ! ${issue.count}× ${issue.stepName}: ${issue.message}`);
  if (detail.error) host.error(detail.error);
  host.out(
    `${tools.runOutcome(detail).label}: ${plural(totals.count, 'request')}, ${tools.failedRate(totals).toFixed(1)}% failed, ${detail.rps} req/s, p95 ${Math.round(totals.p95)} ms, up to ${plural(detail.peakUsers, 'user')} in ${(detail.durationMs / 1000).toFixed(1)} s`,
  );
  if (detail.status === 'passed' && !detail.thresholds.length && totals.failed) host.error('Warning: requests failed, but the load test has no thresholds that would fail the run.');
  return detail.status === 'passed' ? EXIT.passed : EXIT.failed;
}

/** Runs the tool; resolves to its exit code. */
export async function runCli(args: string[], host: CliHost): Promise<number> {
  try {
    let parsed;
    try {
      parsed = parseArgs({
        args,
        allowPositionals: true,
        options: {
          var: { type: 'string', multiple: true },
          'env-file': { type: 'string' },
          data: { type: 'string' },
          junit: { type: 'string' },
          html: { type: 'string' },
          insecure: { type: 'boolean' },
          quiet: { type: 'boolean' },
          help: { type: 'boolean' },
        },
      });
    } catch (error) {
      throw new UsageError((error as Error).message);
    }
    const { values: options, positionals } = parsed;
    if (options.help) {
      host.out(USAGE);
      return EXIT.passed;
    }
    const [command, source, ...rest] = positionals;
    if (command !== 'run' || !source || rest.length) throw new UsageError(USAGE);

    const tools = await engine();
    const content = await readText(source, 'run file');
    let file: Run['file'];
    try {
      file = tools.readRunFile(content);
    } catch (error) {
      throw new UsageError(`${source}: ${(error as Error).message}`);
    }
    const filled = tools.fillRunFile(file, await givenValues(file.secrets, options, host.env));
    if (filled.missing.length) {
      throw new UsageError(`These secrets are not in the file and have no value:\n${filled.missing.map((name) => `  ${name}  (--var "${name}=…" or ${environmentName(name)})`).join('\n')}`);
    }
    if (options.data) {
      const text = await readText(options.data, 'data file');
      try {
        filled.definition.data = tools.parseDataFile(path.basename(options.data), text);
      } catch (error) {
        throw new UsageError(`${options.data}: ${(error as Error).message}`);
      }
    }
    if (['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy'].some((name) => host.env[name])) setGlobalDispatcher(new EnvHttpProxyAgent());

    host.out(`${file.kind === 'load' ? 'Load test' : 'Scenario'} "${file.name}"${file.environmentName ? `, environment ${file.environmentName}` : ''}`);
    const { send, close } = sender(source, options.insecure === true);
    try {
      const run: Run = { engine: tools, file, filled, dependencies: tools.bundleDependencies(filled.bundle, file.environmentName, { send }), options, host };
      return await (file.kind === 'load' ? runLoadFile(run) : runScenarioFile(run));
    } finally {
      close();
    }
  } catch (error) {
    host.error(error instanceof UsageError ? error.message : `The run could not be made: ${error instanceof Error ? error.message : String(error)}`);
    return EXIT.unusable;
  }
}
