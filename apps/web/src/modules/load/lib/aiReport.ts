import type { AiChatAttachment, LoadPoint, LoadRunDetail, LoadStats } from '@tiger-developer-platform/contracts';
import { failedRate, runOutcome } from '@tiger-developer-platform/http-engine/load-report';
import { MASK, replaceSecretFields } from '@tiger-developer-platform/http-engine/secrets';

/** Rows of the timeline; longer runs are averaged. */
const TIMELINE_ROWS = 40;
const MAX_ISSUES = 30;

const round = (value: number) => Math.round(value * 100) / 100;
const ms = (value: number) => `${value >= 100 ? Math.round(value) : round(value)} ms`;
const percent = (stats: Pick<LoadStats, 'count' | 'failed'>) => `${round(failedRate(stats))}%`;

/** Error messages can repeat what was sent or received. */
const withoutSecrets = (text: string) =>
  replaceSecretFields(text, () => MASK)
    .replace(/(\/\/[^/\s:@]*:)[^/\s@]+@/g, `$1${MASK}@`)
    .replace(/\beyJ[\w-]+\.[\w-]+\.[\w-]*/g, MASK)
    .replace(/\b(Bearer|Basic)\s+[\w+/=.~-]{8,}/gi, `$1 ${MASK}`);

function profileText({ profile, thinkTime }: LoadRunDetail['config']): string {
  const load =
    profile.kind === 'constant'
      ? `${profile.users} users for ${profile.seconds} s`
      : `from ${profile.startUsers} users, ${profile.stages.map((stage) => `to ${stage.users} in ${stage.seconds} s`).join(', then ')}`;
  return `Load: ${load}\nThink time: ${thinkTime.minMs}-${thinkTime.maxMs} ms`;
}

/** The seconds of a run in at most `rows` parts, weighted by requests. */
export function summarizedTimeline(points: LoadPoint[], rows = TIMELINE_ROWS): string[] {
  const size = Math.max(1, Math.ceil(points.length / rows));
  const lines: string[] = [];
  for (let index = 0; index < points.length; index += size) {
    const part = points.slice(index, index + size);
    const requests = part.reduce((sum, point) => sum + point.requests, 0);
    const failed = part.reduce((sum, point) => sum + point.failed, 0);
    const mean = (key: 'avg' | 'p95') => (requests ? ms(part.reduce((sum, point) => sum + point[key] * point.requests, 0) / requests) : '-');
    lines.push(`${part[0].second}${part.length > 1 ? `-${part[part.length - 1].second}` : ''} s | ${Math.max(...part.map((point) => point.users))} | ${round(requests / part.length)}/s | ${failed} | ${mean('avg')} | ${mean('p95')}`);
  }
  return lines;
}

/** The results of a run as text: figures and messages, no requests or responses. */
export function loadRunAttachment(run: LoadRunDetail): AiChatAttachment {
  const { totals } = run;
  const issues = run.issues.slice(0, MAX_ISSUES);
  const sections = [
    [
      `Load test of the scenario "${run.scenarioName}"${run.environmentName ? ` in the environment "${run.environmentName}"` : ''}`,
      `Result: ${runOutcome(run).label}${run.error ? ` (${withoutSecrets(run.error)})` : ''}`,
      profileText(run.config),
      `Ran for ${round(run.durationMs / 1000)} s with up to ${run.peakUsers} users and ${run.iterations} iterations`,
    ],
    [
      'Totals',
      `Requests: ${totals.count}, ${round(run.rps)}/s, ${totals.failed} failed (${percent(totals)})`,
      `Response time: average ${ms(totals.avg)}, min ${ms(totals.min)}, median ${ms(totals.p50)}, p90 ${ms(totals.p90)}, p95 ${ms(totals.p95)}, p99 ${ms(totals.p99)}, max ${ms(totals.max)}`,
      ...(run.checks ? [`Checks: ${run.checks}, ${run.failedChecks} failed`] : []),
    ],
    run.thresholds.length ? ['Thresholds', ...run.thresholds.map(({ label, passed, actual }) => `${passed ? 'Passed' : 'FAILED'}: ${label} (got ${actual === null ? 'no value' : round(actual)})`)] : [],
    run.steps.length
      ? [
          'Steps: name | kind | requests | failed | average | median | p95 | p99 | max | statuses',
          ...run.steps.map((step) =>
            [step.name, step.kind === 'query' ? 'database query' : 'HTTP request', step.count, `${step.failed} (${percent(step)})`, ms(step.avg), ms(step.p50), ms(step.p95), ms(step.p99), ms(step.max), Object.entries(step.statuses).map(([status, count]) => `${status} x${count}`).join(', ') || '-'].join(' | '),
          ),
        ]
      : [],
    run.points.length ? ['Timeline: time | users | requests | failed | average | p95', ...summarizedTimeline(run.points)] : [],
    issues.length
      ? ['Errors and failed checks', ...issues.map((issue) => `x${issue.count} ${issue.stepName}: ${withoutSecrets(issue.message).slice(0, 500)}`), ...(run.issues.length > issues.length ? [`(${run.issues.length - issues.length} more)`] : [])]
      : [],
  ];
  return { kind: 'load', title: `${run.scenarioName} load test`, text: sections.filter((lines) => lines.length).map((lines) => lines.join('\n')).join('\n\n') };
}
