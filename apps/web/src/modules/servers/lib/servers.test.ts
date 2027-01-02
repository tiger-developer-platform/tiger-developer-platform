import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { ManagedServer, ServerLogLevel, ServerProduct } from '@tiger-developer-platform/contracts';

import { addPage, EMPTY_LOG, filterLines, MAX_LINES } from './log.ts';
import { defaultsOf, duration, megabytes, progressOf, suggestName } from './servers.ts';

const line = (seq: number, level: ServerLogLevel = 'info', text = `line ${seq}`) => ({ seq, level, text });
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => line(from + i));

describe('server log', () => {
  it('adds new lines, and keeps the latest', () => {
    const one = addPage(EMPTY_LOG, { lines: range(1, 3), next: 3 });
    assert.equal(addPage(one, { lines: [], next: 3 }), one);
    const two = addPage(one, { lines: range(4, MAX_LINES + 2), next: MAX_LINES + 2 });
    assert.equal(two.lines.length, MAX_LINES);
    assert.equal(two.lines[0].seq, 3);
  });

  it('begins anew when the service was started again', () => {
    const before = addPage(EMPTY_LOG, { lines: range(1, 9), next: 9 });
    assert.deepEqual(addPage(before, { lines: range(1, 2), next: 2 }), { lines: range(1, 2), next: 2 });
    assert.deepEqual(addPage(before, { lines: range(1, 20), next: 20 }).lines.length, 20);
    assert.deepEqual(addPage(before, { lines: [], next: 0 }), EMPTY_LOG);
  });

  it('filters by level and text', () => {
    const lines = [line(1, 'app', 'Starting'), line(2, 'info', 'a'), line(3, 'warning', 'Ab'), line(4, 'error', 'b')];
    const seqs = (...args: [Parameters<typeof filterLines>[1], string, number]) => filterLines(lines, ...args).map(({ seq }) => seq);
    assert.equal(filterLines(lines, 'all', ' ', 0), lines);
    assert.deepEqual(seqs('warnings', '', 0), [3, 4]);
    assert.deepEqual(seqs('errors', '', 0), [4]);
    assert.deepEqual(seqs('all', 'AB', 0), [3]);
    assert.deepEqual(seqs('all', '', 2), [3, 4]);
  });
});

describe('server texts', () => {
  it('writes sizes, times and progress', () => {
    assert.deepEqual([5.25 * 2 ** 20, 135_295_923, 2 ** 31].map(megabytes), ['5.3 MB', '129 MB', '2.0 GB']);
    assert.deepEqual([-5, 59_999, 60_000, 7_500_000, 90_000_000].map(duration), ['0 s', '59 s', '1 min', '2 h 5 min', '1 d 1 h']);
    assert.deepEqual(progressOf({ step: 'download', done: 0, total: null }), { text: 'Connecting', part: null });
    assert.deepEqual(progressOf({ step: 'download', done: 2 ** 20, total: 2 ** 22 }), { text: 'Downloading: 1.0 MB of 4.0 MB', part: 0.25 });
    assert.equal(progressOf({ step: 'unpack', done: 0, total: null }).part, null);
  });

  it('suggests a name that is free', () => {
    const product = { name: 'Apache Kafka' } as ServerProduct;
    assert.equal(suggestName(product, '4.2.0', []), 'Kafka 4.2.0');
    assert.equal(suggestName(product, '4.2.0', [{ name: 'kafka 4.2.0' }, { name: 'Kafka 4.2.0 (2)' }] as ManagedServer[]), 'Kafka 4.2.0 (3)');
    assert.equal(suggestName(product, '', []), 'Kafka');
  });

  it('starts a form with the defaults', () => {
    assert.deepEqual(defaultsOf([{ name: 'a', label: '', kind: 'number', default: 3, min: 1, max: 5 }, { name: 'b', label: '', kind: 'secret', maxLength: 5 }]), { a: 3, b: '' });
  });
});
