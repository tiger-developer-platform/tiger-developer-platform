import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { normalizeNumberPreset, numberFormatter } from './numberFormat.ts';

describe('number display', () => {
  it('separates thousands and keeps every digit', () => {
    const format = numberFormatter('comma');
    assert.equal(format('63200000'), '63,200,000');
    assert.equal(format('999'), '999');
    assert.equal(format('-1234.50'), '-1,234.50');
    assert.equal(format('0.0001234'), '0.0001234');
    assert.equal(format('.5'), '.5');
    assert.equal(format('12345678901234567890123.123456789'), '12,345,678,901,234,567,890,123.123456789');
  });

  it('uses the separators of the preset or the computer', () => {
    assert.equal(numberFormatter('dot')('1234567.89'), '1.234.567,89');
    assert.equal(numberFormatter('space')('1234567.89'), '1\u00a0234\u00a0567,89');
    assert.equal(numberFormatter('system', 'tr')('63200000.5'), '63.200.000,5');
    assert.equal(numberFormatter('system', 'en-US')('63200000.5'), '63,200,000.5');
    assert.equal(numberFormatter('raw')('1234567'), null);
  });

  it('leaves everything else alone', () => {
    for (const text of ['', '-', '.', '00042', '1e21', 'NaN', '1,234', '12 345', '0x10', 'abc']) assert.equal(numberFormatter('comma')(text), null);
  });

  it('normalizes the stored setting', () => {
    assert.equal(normalizeNumberPreset('dot'), 'dot');
    assert.equal(normalizeNumberPreset('bogus'), 'system');
  });
});
