import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { numberColumn, numberText } from './numberColumns.ts';

describe('number columns', () => {
  it('reads numbers that came as text only when the column has numbers', () => {
    assert.equal(numberText('63200000', numberColumn('total', { type: 'numeric(18,2)' })), '63200000');
    assert.equal(numberText('12.50', numberColumn('total', { type: 'packed(9,2)' })), '12.50');
    assert.equal(numberText('63200000', numberColumn('phone', { type: 'varchar(20)' })), null);
    assert.equal(numberText(20240506, numberColumn('created', { type: 'date' })), null);
    assert.equal(numberText('63200000', numberColumn('count', undefined)), null);
    assert.equal(numberText(63200000, numberColumn('count', undefined)), '63200000');
    assert.equal(numberText('$1,234.00', numberColumn('price', { type: 'money' })), null);
    assert.equal(numberText([1, 2], numberColumn('list', { type: 'int4[]' })), null);
    assert.equal(numberText(true, numberColumn('flag', undefined)), null);
  });

  it('does not separate the digits of keys and years', () => {
    const grouped = (name: string, type = 'int', more = {}, isKey = false) => numberColumn(name, { type, ...more }, isKey).grouped;
    for (const name of ['id', 'ID', 'customer_id', 'CUSTOMER_ID', 'customerId', 'customerID', 'year', 'SALES_YEAR', 'fiscalYear']) assert.equal(grouped(name), false, name);
    for (const name of ['amount', 'PAID', 'paid', 'grid', 'bid', 'years']) assert.equal(grouped(name), true, name);
    assert.equal(grouped('code', 'int', { primaryKey: true }), false);
    assert.equal(grouped('code', 'int', { foreignKey: true }), false);
    assert.equal(grouped('code', 'int', {}, true), false);
    assert.equal(grouped('built', 'year'), false);
  });
});
