import { failedResult, type ScenarioStepResult, type ScenarioSummary } from './scenario.ts';

/*
 * Reports of a scenario run to keep or share: JUnit XML for CI tools and a
 * self-contained HTML page.
 */

export interface ReportRun {
  scenario: string;
  /** ISO time the run started. */
  startedAt: string;
  environment: string | null;
  summary: ScenarioSummary;
  results: ScenarioStepResult[];
}

/** Characters of a response body or query shown in the HTML report. */
const HTML_BODY_LIMIT = 8000;
/** Rows of a query result shown in the HTML report. */
const HTML_ROW_LIMIT = 20;

const xml = (text: string) =>
  text
    // Characters XML 1.0 does not allow.
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');

const html = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const seconds = (ms: number | null) => ((ms ?? 0) / 1000).toFixed(3);

/** Steps that are tested (delays are left out of reports). */
const testedSteps = (results: ScenarioStepResult[]) => results.filter((result) => result.kind !== 'delay');

const isSkipped = (result: ScenarioStepResult) => typeof result.skipped === 'string';

/** "1. Log in" (with the try a retried step finished on). */
const stepName = (result: ScenarioStepResult) =>
  `${result.position}. ${result.name || '(deleted request)'}${(result.attempts ?? 1) > 1 ? ` (try ${result.attempts})` : ''}`;

const rows = (count: number) => `${count} ${count === 1 ? 'row' : 'rows'}`;

const rowText = (row: Record<string, string>) =>
  Object.entries(row)
    .map(([name, value]) => `${name}=${value}`)
    .join(', ');

/** What a step did, as plain text lines. */
function stepLines(result: ScenarioStepResult): string[] {
  const lines: string[] = [];
  if (result.url) lines.push(`${result.method ?? ''} ${result.url} → ${result.status ?? 'no response'}`.trim());
  if (result.query) lines.push(`${result.query.connectionName}: ${result.query.query} → ${rows(result.query.rowCount)}`);
  for (const test of result.tests) lines.push(`${test.passed ? '✓' : '✗'} ${test.label}${test.passed ? '' : ` — ${test.message ?? `got ${test.actual ?? 'nothing'}`}`}`);
  for (const extract of result.extracts) lines.push(`{{${extract.variable}}} ${extract.value === null ? `not found${extract.message ? `: ${extract.message}` : ''}` : `= ${extract.value}`}`);
  return lines;
}

function groupByIteration(results: ScenarioStepResult[]) {
  const groups = new Map<number, ScenarioStepResult[]>();
  for (const result of results) groups.set(result.iteration, [...(groups.get(result.iteration) ?? []), result]);
  return [...groups.entries()];
}

/** JUnit XML: one test case per step; one suite per iteration when there are several. */
export function junitReport(run: ReportRun): string {
  const steps = testedSteps(run.results);
  const groups = groupByIteration(steps);
  const several = groups.length > 1;
  const count = (items: ScenarioStepResult[]) => ({
    tests: items.length,
    failures: items.filter((item) => !isSkipped(item) && item.error === null && failedResult(item)).length,
    errors: items.filter((item) => !isSkipped(item) && item.error !== null).length,
    skipped: items.filter(isSkipped).length,
    time: seconds(items.reduce((total, item) => total + (item.totalMs ?? 0), 0)),
  });
  const attributes = (values: Record<string, string | number>) =>
    Object.entries(values)
      .map(([name, value]) => `${name}="${xml(String(value))}"`)
      .join(' ');

  const suites = groups.map(([iteration, items]) => {
    const data = items[0]?.data;
    const name = several ? `${run.scenario} · iteration ${iteration}${data ? ` (${rowText(data)})` : ''}` : run.scenario;
    const cases = items.map((result) => {
      const head = `    <testcase ${attributes({ classname: name, name: stepName(result), time: seconds(result.totalMs) })}`;
      const out = stepLines(result);
      const body: string[] = [];
      if (isSkipped(result)) body.push(`      <skipped ${attributes({ message: result.skipped ? `Runs when ${result.skipped}` : 'Skipped' })}/>`);
      else if (result.error !== null) body.push(`      <error ${attributes({ message: result.error, type: 'error' })}>${xml(result.error)}</error>`);
      else if (failedResult(result)) {
        const failed = result.tests.filter((test) => !test.passed);
        body.push(
          `      <failure ${attributes({ message: `${failed.length} of ${result.tests.length} checks failed`, type: 'checks' })}>${xml(
            failed.map((test) => `${test.label} — ${test.message ?? `got ${test.actual ?? 'nothing'}`}`).join('\n'),
          )}</failure>`,
        );
      }
      if (out.length) body.push(`      <system-out>${xml(out.join('\n'))}</system-out>`);
      return body.length ? `${head}>\n${body.join('\n')}\n    </testcase>` : `${head}/>`;
    });
    const properties = [
      ...(run.environment ? [`      <property ${attributes({ name: 'environment', value: run.environment })}/>`] : []),
      ...(data ? Object.entries(data).map(([key, value]) => `      <property ${attributes({ name: `data.${key}`, value })}/>`) : []),
    ];
    return [
      `  <testsuite ${attributes({ name, timestamp: run.startedAt.replace(/\.\d+Z$/, ''), hostname: 'tiger-developer-platform', ...count(items) })}>`,
      ...(properties.length ? ['    <properties>', ...properties, '    </properties>'] : []),
      ...cases,
      '  </testsuite>',
    ].join('\n');
  });

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<testsuites ${attributes({ name: run.scenario, ...count(steps), time: seconds(run.summary.totalMs) })}>`,
    ...suites,
    '</testsuites>',
    '',
  ].join('\n');
}

const STYLE = `
body{font:14px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;color:#1f2937;margin:0;background:#f6f7f9}
main{max-width:1000px;margin:0 auto;padding:32px 24px}
h1{font-size:22px;margin:0 0 4px}
.meta{color:#6b7280;font-size:13px;margin:0 0 20px}
.totals{display:flex;flex-wrap:wrap;gap:12px;margin-bottom:24px}
.total{background:#fff;border:1px solid #e5e7eb;border-radius:8px;padding:10px 14px;min-width:110px}
.total b{display:block;font-size:20px}
.total span{color:#6b7280;font-size:12px}
.badge{display:inline-block;border-radius:4px;padding:1px 8px;font-size:12px;font-weight:600;vertical-align:middle;margin-left:8px}
.pass{background:#d1fae5;color:#047857}.fail{background:#fee2e2;color:#b91c1c}.stop{background:#fef3c7;color:#92400e}
h2{font-size:13px;text-transform:uppercase;letter-spacing:.04em;color:#6b7280;margin:24px 0 8px}
h2 small{text-transform:none;letter-spacing:0;font-weight:400;font-family:ui-monospace,Consolas,monospace}
details{background:#fff;border:1px solid #e5e7eb;border-radius:8px;margin-bottom:6px}
summary{display:flex;gap:10px;align-items:center;padding:8px 12px;cursor:pointer;list-style:none}
summary::-webkit-details-marker{display:none}
.icon{width:16px;text-align:center;font-weight:700}
.ok{color:#059669}.bad{color:#dc2626}.skip{color:#9ca3af}
.name{flex:1;min-width:0}
.where{color:#9ca3af}
.num{font-family:ui-monospace,Consolas,monospace;font-size:12px;color:#6b7280;white-space:nowrap}
.body{border-top:1px solid #f0f1f3;padding:10px 12px 12px 38px;font-size:13px}
.body h3{font-size:11px;text-transform:uppercase;letter-spacing:.04em;color:#6b7280;margin:10px 0 4px}
.body ul{margin:0;padding:0;list-style:none;font-family:ui-monospace,Consolas,monospace;font-size:12px}
pre{background:#f3f4f6;border-radius:6px;padding:8px;overflow:auto;max-height:320px;font-size:12px;white-space:pre-wrap;word-break:break-word;margin:0}
.error{color:#b91c1c;font-family:ui-monospace,Consolas,monospace;font-size:12px}
table{border-collapse:collapse;font-family:ui-monospace,Consolas,monospace;font-size:12px}
td,th{border:1px solid #e5e7eb;padding:2px 8px;text-align:left}
th{background:#f9fafb}
footer{color:#9ca3af;font-size:12px;margin-top:28px}
@media print{body{background:#fff}details{break-inside:avoid}}
`;

function pretty(body: string): string {
  try {
    return JSON.stringify(JSON.parse(body), null, 2);
  } catch {
    return body;
  }
}

const cut = (text: string, limit: number) => (text.length > limit ? `${text.slice(0, limit)}\n…` : text);

function stepHtml(result: ScenarioStepResult): string {
  const skipped = isSkipped(result);
  const failed = !skipped && failedResult(result);
  const icon = skipped ? '<span class="icon skip">–</span>' : failed ? '<span class="icon bad">✗</span>' : '<span class="icon ok">✓</span>';
  const passed = result.tests.filter((test) => test.passed).length;
  const parts: string[] = [];
  if (skipped) parts.push(`<p>Skipped${result.skipped ? `: runs when <code>${html(result.skipped)}</code>` : ''}.</p>`);
  if (result.url) parts.push(`<p class="num">${html(result.method ?? '')} ${html(result.url)}</p>`);
  if (result.error) parts.push(`<p class="error">${html(result.error)}</p>`);
  if (result.tests.length) {
    parts.push(
      `<h3>Checks</h3><ul>${result.tests
        .map(
          (test) =>
            `<li class="${test.passed ? 'ok' : 'bad'}">${test.passed ? '✓' : '✗'} ${html(test.label)}${
              test.passed ? '' : ` — ${html(test.message ?? `got ${test.actual ?? 'nothing'}`)}`
            }</li>`,
        )
        .join('')}</ul>`,
    );
  }
  if (result.extracts.length) {
    parts.push(
      `<h3>Saved values</h3><ul>${result.extracts
        .map((extract) => `<li>{{${html(extract.variable)}}} ${extract.value === null ? '<span class="bad">not found</span>' : `= ${html(cut(extract.value, 300))}`}</li>`)
        .join('')}</ul>`,
    );
  }
  if (result.query) {
    const query = result.query;
    const shown = query.rows.slice(0, HTML_ROW_LIMIT);
    parts.push(`<h3>Query · ${html(query.connectionName)} · ${rows(query.rowCount)}</h3><pre>${html(cut(query.query, HTML_BODY_LIMIT))}</pre>`);
    if (query.columns.length && shown.length) {
      const cell = (value: unknown) => html(value === null || value === undefined ? 'NULL' : typeof value === 'object' ? JSON.stringify(value) : String(value));
      parts.push(
        `<table><tr>${query.columns.map((column) => `<th>${html(column)}</th>`).join('')}</tr>${shown
          .map((row) => `<tr>${query.columns.map((column) => `<td>${cell(row[column])}</td>`).join('')}</tr>`)
          .join('')}</table>`,
      );
    }
  }
  if (result.response) {
    const response = result.response;
    parts.push(`<h3>Response · ${response.status} ${html(response.statusText)}</h3>`);
    parts.push(response.binary ? '<p>Binary content.</p>' : response.body ? `<pre>${html(cut(pretty(response.body), HTML_BODY_LIMIT))}</pre>` : '<p>Empty body.</p>');
  }
  const where = result.location ? ` <span class="where">· ${html(result.location)}</span>` : '';
  const tries = (result.attempts ?? 1) > 1 ? ` <span class="where">· try ${result.attempts}</span>` : '';
  return `<details${failed ? ' open' : ''}><summary>${icon}<span class="name">${result.position}. ${html(result.name || '(deleted request)')}${where}${tries}</span>${
    result.tests.length ? `<span class="num ${passed === result.tests.length ? 'ok' : 'bad'}">${passed}/${result.tests.length}</span>` : ''
  }<span class="num">${skipped ? '' : result.kind === 'query' && result.status !== null ? rows(result.status) : html(String(result.status ?? 'ERR'))}</span><span class="num">${result.totalMs === null ? '' : `${result.totalMs} ms`}</span></summary><div class="body">${parts.join('')}</div></details>`;
}

/** A self-contained HTML page (no scripts, no outside resources). */
export function htmlReport(run: ReportRun): string {
  const { summary } = run;
  const steps = testedSteps(run.results);
  const groups = groupByIteration(steps);
  const skipped = steps.filter(isSkipped).length;
  const outcome = summary.failedSteps > 0 ? ['fail', 'Failed'] : summary.stopped ? ['stop', 'Stopped'] : ['pass', 'Passed'];
  const started = new Date(run.startedAt);
  const total = (value: string | number, label: string) => `<div class="total"><b>${html(String(value))}</b><span>${label}</span></div>`;
  const sections = groups.map(([iteration, items]) => {
    const data = items[0]?.data;
    const title = groups.length > 1 ? `<h2>Iteration ${iteration}${data ? ` <small>${html(rowText(data))}</small>` : ''}</h2>` : '';
    return title + items.map(stepHtml).join('');
  });
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${html(run.scenario)} · test report</title>
<style>${STYLE}</style>
</head>
<body>
<main>
<h1>${html(run.scenario)}<span class="badge ${outcome[0]}">${outcome[1]}</span></h1>
<p class="meta">${html(started.toLocaleString())}${run.environment ? ` · environment ${html(run.environment)}` : ''} · ${(summary.totalMs / 1000).toFixed(2)} s</p>
<div class="totals">${total(`${summary.steps - summary.failedSteps}/${summary.steps}`, 'steps passed')}${total(
    `${summary.checks - summary.failedChecks}/${summary.checks}`,
    'checks passed',
  )}${skipped ? total(skipped, 'skipped') : ''}${groups.length > 1 ? total(groups.length, 'iterations') : ''}</div>
${sections.join('\n')}
<footer>Generated by Tiger Developer Platform.</footer>
</main>
</body>
</html>
`;
}

/** A file name for the report: "Checkout flow 2026-12-21 1630.xml". */
export function reportFileName(run: ReportRun, extension: 'xml' | 'html'): string {
  const date = new Date(run.startedAt);
  const pad = (value: number) => String(value).padStart(2, '0');
  const stamp = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}${pad(date.getMinutes())}`;
  const name = run.scenario.replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim() || 'Scenario';
  return `${name} ${stamp}.${extension}`;
}
