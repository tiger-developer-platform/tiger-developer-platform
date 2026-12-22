import type { LoadRunSummary } from '@tiger-developer-platform/contracts';

import InfoTip from '../../../core/components/InfoTip';
import { formatMs } from '../lib/format';

type Totals = LoadRunSummary['totals'];

interface MetricHelp {
  title: string;
  text: string;
  /** The same with the numbers of a run. */
  example?: (totals: Totals) => string;
}

const share = (percent: number, value: (totals: Totals) => number) => (totals: Totals) =>
  `In this run, ${percent}% of the requests were answered within ${formatMs(value(totals))}.`;

/** Explanations by column or tile label. */
const HELP: Record<string, MetricHelp> = {
  Throughput: {
    title: 'Throughput',
    text: 'How many requests finished per second. Higher means the server handled more work.',
  },
  Failed: {
    title: 'Failed requests',
    text: 'Requests that got no answer, an error status (4xx or 5xx) or did not pass a check. A step that checks the status itself decides which statuses are fine.',
  },
  Average: {
    title: 'Average response time',
    text: 'All response times added up and divided by their number. A few very slow requests can hide in it, so read it together with "95% under".',
  },
  Median: {
    title: 'Median (p50)',
    text: 'The typical response time: half of the requests were faster, half were slower.',
    example: share(50, (totals) => totals.p50),
  },
  '90% under': {
    title: '90th percentile (p90)',
    text: '9 out of 10 requests were answered within this time; the slowest 1 in 10 took longer.',
    example: share(90, (totals) => totals.p90),
  },
  '95% under': {
    title: '95th percentile (p95)',
    text: '19 out of 20 requests were answered within this time; the slowest 1 in 20 took longer. It is the usual number for response time targets.',
    example: share(95, (totals) => totals.p95),
  },
  '99% under': {
    title: '99th percentile (p99)',
    text: 'Only the slowest 1 in 100 requests took longer than this: the bad moments some users notice. With fewer than a few hundred requests it says little.',
    example: share(99, (totals) => totals.p99),
  },
  Slowest: {
    title: 'Slowest request',
    text: 'The longest single response time. One unlucky request sets it, so do not judge a run by it alone.',
  },
};

// The tile names the metric: on its own, "95% under" reads as a pass rate.
HELP['p95 time'] = HELP['95% under'];

/** A metric's name, with its explanation on hover when it has one. */
export default function MetricLabel({ label, totals }: { label: string; totals?: Totals }) {
  const help = HELP[label];
  if (!help) return label;
  return (
    <InfoTip title={help.title} text={help.text} example={totals?.count ? help.example?.(totals) : undefined}>
      {label}
    </InfoTip>
  );
}
