import type { LoadRunDetail, LoadRunSummary, LoadStats } from '@tiger-developer-platform/contracts';

import { peakUsers, profileSeconds } from './load.ts';

/*
 * Reports of a load test run: JUnit XML (one test case per threshold, for CI
 * tools) and a self-contained HTML page with the timeline as inline SVG.
 */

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

const STATUS_LABELS: Record<LoadRunDetail['status'], string> = {
  running: 'Running',
  passed: 'Passed',
  failed: 'Failed',
  stopped: 'Stopped',
  aborted: 'Aborted',
  error: 'Error',
};

/** Share of failed requests, in %. */
export const failedRate = (stats: Pick<LoadStats, 'count' | 'failed'>) => (stats.count ? (stats.failed / stats.count) * 100 : 0);

/**
 * How a run ended, as shown. A run without thresholds has nothing to pass: it
 * is "Completed", with a warning when some of its requests failed.
 */
export function runOutcome(run: Pick<LoadRunSummary, 'status' | 'thresholds' | 'totals'>): { label: string; tone: 'good' | 'warn' | 'bad' } {
  if (run.status === 'passed' && !run.thresholds.length) return { label: 'Completed', tone: run.totals.failed ? 'warn' : 'good' };
  const label = STATUS_LABELS[run.status];
  if (run.status === 'passed' || run.status === 'running') return { label, tone: 'good' };
  return { label, tone: run.status === 'stopped' ? 'warn' : 'bad' };
}

const ms = (value: number) => `${value >= 100 ? Math.round(value) : value.toFixed(1)} ms`;

/** JUnit XML: one test case per threshold, and one for the run itself (errors, stops). */
export function loadJunitReport(run: LoadRunDetail): string {
  const seconds = (run.durationMs / 1000).toFixed(3);
  const cases: string[] = [];
  const runFailed = run.status === 'error' || run.status === 'aborted';
  const runMessage = run.status === 'error' ? (run.error ?? 'The run failed.') : run.status === 'aborted' ? 'A threshold stopped the run.' : '';
  cases.push(
    `    <testcase classname="${xml(run.scenarioName)}" name="Run" time="${seconds}">${runFailed ? `\n      <failure message="${xml(runMessage)}">${xml(runMessage)}</failure>\n    ` : ''}${
      run.status === 'stopped' ? '\n      <skipped message="Stopped before its end"/>\n    ' : ''
    }</testcase>`,
  );
  for (const threshold of run.thresholds) {
    const actual = threshold.actual === null ? 'no value' : String(Math.round(threshold.actual * 100) / 100);
    cases.push(
      `    <testcase classname="${xml(run.scenarioName)}" name="${xml(threshold.label)}" time="0">${
        threshold.passed ? '' : `\n      <failure message="${xml(`got ${actual}`)}">${xml(`${threshold.label}: got ${actual}`)}</failure>\n    `
      }</testcase>`,
    );
  }
  const failures = run.thresholds.filter((threshold) => !threshold.passed).length + (runFailed ? 1 : 0);
  const totals = run.totals;
  const properties = [
    ['requests', totals.count],
    ['failedRequests', totals.failed],
    ['rps', Math.round(run.rps * 100) / 100],
    ['p95Ms', Math.round(totals.p95)],
    ['peakUsers', run.peakUsers],
    ['iterations', run.iterations],
  ]
    .map(([name, value]) => `      <property name="${name}" value="${value}"/>`)
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="${xml(run.scenarioName)} load test" tests="${cases.length}" failures="${failures}" time="${seconds}">
  <testsuite name="${xml(run.scenarioName)} load test" tests="${cases.length}" failures="${failures}" skipped="${run.status === 'stopped' ? 1 : 0}" time="${seconds}" timestamp="${xml(run.startedAt.replace(/Z$/, ''))}">
    <properties>
${properties}
    </properties>
${cases.join('\n')}
  </testsuite>
</testsuites>
`;
}

/** A line chart of the timeline as inline SVG (one shared y-axis). */
function svgChart(title: string, x: number[], series: Array<{ label: string; color: string; values: number[] }>, unit: string): string {
  const width = 900;
  const height = 200;
  const pad = { top: 10, right: 70, bottom: 22, left: 50 };
  const plotWidth = width - pad.left - pad.right;
  const plotHeight = height - pad.top - pad.bottom;
  const maxX = Math.max(1, x[x.length - 1] ?? 1);
  const maxValue = Math.max(1, ...series.flatMap((item) => item.values));
  const power = 10 ** Math.floor(Math.log10(maxValue / 4));
  const step = [1, 2, 5, 10].map((factor) => factor * power).find((value) => maxValue / value <= 4) ?? 10 * power;
  const maxY = Math.ceil(maxValue / step) * step;
  const px = (value: number) => pad.left + (value / maxX) * plotWidth;
  const py = (value: number) => pad.top + plotHeight - (value / maxY) * plotHeight;
  const grid: string[] = [];
  for (let value = 0; value <= maxY + 1e-9; value += step) {
    grid.push(
      `<line x1="${pad.left}" x2="${pad.left + plotWidth}" y1="${py(value)}" y2="${py(value)}" stroke="#e5e7eb"/><text x="${pad.left - 6}" y="${py(value) + 3}" text-anchor="end">${Math.round(value * 10) / 10}</text>`,
    );
  }
  const lines = series.map(
    (item) =>
      `<path d="${item.values.map((value, index) => `${index ? 'L' : 'M'}${px(x[index]).toFixed(1)},${py(value).toFixed(1)}`).join('')}" fill="none" stroke="${item.color}" stroke-width="2" stroke-linejoin="round"/>` +
      `<text x="${pad.left + plotWidth + 6}" y="${py(item.values[item.values.length - 1] ?? 0) + 3}">${html(item.label)}</text>`,
  );
  return `<figure><figcaption>${html(title)}${unit ? ` <span>(${html(unit)})</span>` : ''}</figcaption><svg viewBox="0 0 ${width} ${height}" role="img" aria-label="${html(title)}">${grid.join('')}<text x="${pad.left}" y="${height - 6}">0:00</text><text x="${pad.left + plotWidth}" y="${height - 6}" text-anchor="end">${Math.floor(maxX / 60)}:${String(maxX % 60).padStart(2, '0')}</text>${lines.join('')}</svg></figure>`;
}

const STYLE = `
body{font:14px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;color:#1f2937;margin:0;background:#f6f7f9}
main{max-width:1000px;margin:0 auto;padding:32px 24px}
h1{font-size:22px;margin:0 0 4px}
h2{font-size:13px;text-transform:uppercase;letter-spacing:.04em;color:#6b7280;margin:28px 0 8px}
.meta{color:#6b7280;font-size:13px;margin:0 0 20px}
.totals{display:flex;flex-wrap:wrap;gap:12px;margin-bottom:8px}
.total{background:#fff;border:1px solid #e5e7eb;border-radius:8px;padding:10px 14px;min-width:110px}
.total b{display:block;font-size:20px}
.total span{color:#6b7280;font-size:12px}
.badge{display:inline-block;border-radius:4px;padding:1px 8px;font-size:12px;font-weight:600;vertical-align:middle;margin-left:8px}
.pass{background:#d1fae5;color:#047857}.fail{background:#fee2e2;color:#b91c1c}.stop{background:#fef3c7;color:#92400e}
.ok{color:#047857}.bad{color:#b91c1c}
table{border-collapse:collapse;width:100%;background:#fff;border:1px solid #e5e7eb;border-radius:8px;font-size:13px}
td,th{padding:6px 10px;text-align:left;border-bottom:1px solid #f0f1f3}
th{font-size:11px;text-transform:uppercase;letter-spacing:.04em;color:#6b7280;font-weight:600}
td.n,th.n{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
.where{color:#9ca3af;font-size:12px}
figure{margin:0 0 16px;background:#fff;border:1px solid #e5e7eb;border-radius:8px;padding:10px 12px}
figcaption{font-size:12px;font-weight:600;color:#374151;margin-bottom:4px}
figcaption span{font-weight:400;color:#9ca3af}
svg{width:100%;height:auto;font-size:10px;fill:#6b7280}
footer{color:#9ca3af;font-size:12px;margin-top:28px}
@media print{body{background:#fff}figure,table{break-inside:avoid}}
`;

/** A self-contained HTML page (no scripts, no outside resources). */
export function loadHtmlReport(run: LoadRunDetail): string {
  const outcome = runOutcome(run);
  const badge = { good: 'pass', warn: 'stop', bad: 'fail' }[outcome.tone];
  const totals = run.totals;
  const total = (value: string, label: string) => `<div class="total"><b>${html(value)}</b><span>${html(label)}</span></div>`;
  const x = run.points.map((point) => point.second);
  const profile = run.config.profile;
  const thresholds = run.thresholds.length
    ? `<h2>Thresholds</h2><table><tr><th>Threshold</th><th class="n">Actual</th><th>Result</th></tr>${run.thresholds
        .map(
          (threshold) =>
            `<tr><td>${html(threshold.label)}</td><td class="n">${threshold.actual === null ? '–' : Math.round(threshold.actual * 100) / 100}</td><td class="${threshold.passed ? 'ok' : 'bad'}">${threshold.passed ? '✓ Passed' : '✗ Failed'}</td></tr>`,
        )
        .join('')}</table>`
    : '';
  const steps = `<h2>Steps</h2><table><tr><th>Step</th><th class="n">Requests</th><th class="n">Failed</th><th class="n">Avg</th><th class="n">Median</th><th class="n">95% under</th><th class="n">99% under</th><th class="n">Slowest</th></tr>${run.steps
    .map(
      (step) =>
        `<tr><td>${html(step.name)} <span class="where">${html(step.location)}</span></td><td class="n">${step.count}</td><td class="n">${step.failed} (${failedRate(step).toFixed(1)}%)</td><td class="n">${ms(step.avg)}</td><td class="n">${ms(step.p50)}</td><td class="n">${ms(step.p95)}</td><td class="n">${ms(step.p99)}</td><td class="n">${ms(step.max)}</td></tr>`,
    )
    .join('')}</table><p class="meta">Median: half of the requests were faster. 95% under (p95): 19 out of 20 requests were answered within this time. 99% under (p99): all but the slowest 1 in 100.</p>`;
  const issues = run.issues.length
    ? `<h2>Errors and failed checks</h2><table><tr><th>Step</th><th>Message</th><th class="n">Count</th></tr>${run.issues
        .map((issue) => `<tr><td>${html(issue.stepName)}</td><td>${html(issue.message)}</td><td class="n">${issue.count}</td></tr>`)
        .join('')}</table>`
    : '';
  const charts = run.points.length
    ? `<h2>Timeline</h2>${svgChart('Throughput', x, [
        { label: 'Requests', color: '#257de0', values: run.points.map((point) => point.requests) },
        { label: 'Failed', color: '#dc3c3d', values: run.points.map((point) => point.failed) },
      ], 'per second')}${svgChart('Response time', x, [
        { label: 'Average', color: '#257de0', values: run.points.map((point) => point.avg) },
        { label: '95% under', color: '#f47230', values: run.points.map((point) => point.p95) },
        { label: '99% under', color: '#00b894', values: run.points.map((point) => point.p99) },
      ], 'ms')}${svgChart('Virtual users', x, [{ label: 'Users', color: '#257de0', values: run.points.map((point) => point.users) }], '')}`
    : '';
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${html(run.scenarioName)} · load test report</title>
<style>${STYLE}</style>
</head>
<body>
<main>
<h1>${html(run.scenarioName)} load test<span class="badge ${badge}">${outcome.label}</span></h1>
<p class="meta">${html(new Date(run.startedAt).toLocaleString())}${run.environmentName ? ` · environment ${html(run.environmentName)}` : ''} · ${(run.durationMs / 1000).toFixed(1)} s · up to ${peakUsers(profile)} users over ${profileSeconds(profile)} s${
    run.error ? ` · <span class="bad">${html(run.error)}</span>` : ''
  }</p>
<div class="totals">${total(String(totals.count), 'requests')}${total(`${run.rps.toFixed(1)}/s`, 'throughput')}${total(`${failedRate(totals).toFixed(2)}%`, 'failed')}${total(
    ms(totals.avg),
    'average',
  )}${total(ms(totals.p95), '95% under')}${total(ms(totals.p99), '99% under')}${total(String(run.peakUsers), 'peak users')}${total(String(run.iterations), 'iterations')}</div>
${thresholds}
${charts}
${steps}
${issues}
<footer>Generated by Tiger Developer Platform.</footer>
</main>
</body>
</html>
`;
}

/** A file name for the report: "Checkout load test 2026-12-21 1630.html". */
export function loadReportFileName(run: Pick<LoadRunDetail, 'scenarioName' | 'startedAt'>, extension: 'xml' | 'html'): string {
  const date = new Date(run.startedAt);
  const pad = (value: number) => String(value).padStart(2, '0');
  const stamp = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}${pad(date.getMinutes())}`;
  const name = run.scenarioName.replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim() || 'Scenario';
  return `${name} load test ${stamp}.${extension}`;
}
