import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { formatRunTime } from './runTime.ts';

describe('formatRunTime', () => {
  it('keeps the seconds of long runs', () => {
    assert.equal(formatRunTime(850), '850 ms');
    assert.equal(formatRunTime(1000), '1.0 s');
    assert.equal(formatRunTime(59_999), '59.9 s');
    assert.equal(formatRunTime(243_900), '4 min 3 s');
    assert.equal(formatRunTime(3_723_000), '1 h 2 min 3 s');
  });
});
