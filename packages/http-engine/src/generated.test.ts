import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { fillGenerated } from './generated.ts';
import { SAMPLE_DATA } from './sample-data.ts';
import { createRequest, fillVariables, keyValue, resolveVariables, toSendRequest, unresolvedVariables } from './request.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('built-in variables', () => {
  it('makes values in the Postman formats', () => {
    assert.match(fillGenerated('{{$guid}}'), UUID);
    assert.match(fillGenerated('{{ $timestamp }}'), /^\d{10}$/);
    assert.match(fillGenerated('{{$isoTimestamp}}'), /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
    const number = Number(fillGenerated('{{$randomInt}}'));
    assert.ok(Number.isInteger(number) && number >= 0 && number <= 1000);
    assert.equal(fillGenerated('{{$other}} {{guid}} $guid'), '{{$other}} {{guid}} $guid');
  });

  it('fills them in when a request is sent, with a new value for each use', () => {
    const draft = createRequest({
      method: 'POST',
      url: 'http://x.test/{{$guid}}',
      headers: [keyValue('X-Request-Id', '{{$guid}}')],
      bodyMode: 'json',
      body: '{"transactionId":"{{$guid}}"}',
    });
    const first = toSendRequest(draft);
    const second = toSendRequest(draft);
    const ids = [first, second].flatMap((request) => [request.url.split('/').pop()!, request.headers[0].value, JSON.parse(request.body!).transactionId as string]);
    for (const id of ids) assert.match(id, UUID);
    assert.equal(new Set(ids).size, 6);
    assert.deepEqual(unresolvedVariables(draft, {}), []);
  });

  it('knows the $random names of Postman', () => {
    for (const key of Object.keys(SAMPLE_DATA)) {
      const value = fillGenerated(`{{$random${key}}}`);
      assert.ok(value && !value.includes('{{') && !value.includes('undefined'), key);
    }
    assert.match(fillGenerated('{{$randomUUID}}'), UUID);
    assert.match(fillGenerated('{{$randomEmail}}'), /^[\w.]+@[\w.]+$/);
    assert.match(fillGenerated('{{$randomBankAccountIban}}'), /^DE\d{20}$/);
  });

  it('fills in variables used by the values of others', () => {
    const variables = { base: '{{host}}/v1', host: 'http://x.test', loop: '{{loop}}', gap: '{{nope}}' };
    assert.equal(resolveVariables('{{base}}/a {{loop}}', variables), 'http://x.test/v1/a {{loop}}');
    assert.deepEqual(unresolvedVariables(createRequest({ url: '{{base}}/{{gap}}' }), variables), ['nope']);
  });

  it('keeps previews still, and lets a variable of the same name win or hold one', () => {
    assert.equal(resolveVariables('{{$guid}}', {}), '{{$guid}}');
    assert.equal(fillVariables('{{$guid}}', { $guid: 'mine' }), 'mine');
    assert.match(fillVariables('{{id}}', { id: '{{$guid}}' }), UUID);
  });
});
