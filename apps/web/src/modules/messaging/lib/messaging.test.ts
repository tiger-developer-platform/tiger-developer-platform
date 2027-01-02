import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { MessagingMessage } from '@tiger-developer-platform/contracts';

import { draftOf, draftProblem, emptyDraft, inParts, messageToSendBack, newHeader, toMessage } from './draft.ts';
import { formatJson, formatXml, hexDump, previewOf, propertyHint, readableValue, shortCount, sizeText, timeText } from './format.ts';
import { emptyTopic, topicPayload } from './topic.ts';

const text = (data: string) => ({ encoding: 'text' as const, data });
const message = (more: Partial<MessagingMessage> = {}): MessagingMessage => ({ id: '0:1', partition: 0, offset: '1', timestamp: 1, key: text('k'), value: text('v'), size: 2, cut: false, headers: [], failure: null, ...more });

describe('formatting values', () => {
  it('indents JSON without changing long numbers or strings', () => {
    assert.equal(formatJson('{"id":12345678901234567890,"a":[1,{}],"s":"a, \\"b\\": {","e":[]}'), '{\n  "id": 12345678901234567890,\n  "a": [\n    1,\n    {}\n  ],\n  "s": "a, \\"b\\": {",\n  "e": []\n}');
    const source = '{"a": [true, null, -1.50e+10], "b": {"c": {"d": "x"}}}';
    assert.deepEqual(JSON.parse(formatJson(source)!), JSON.parse(source));
    assert.equal(formatJson(formatJson(source)!), formatJson(source));
    assert.equal(formatJson('{oops'), null);
  });

  it('indents XML, keeping text with its element', () => {
    assert.equal(formatXml('<?xml version="1.0"?><a><b x="1">text</b><c/><d></d><!-- n --></a>'), '<?xml version="1.0"?>\n<a>\n  <b x="1">text</b>\n  <c/>\n  <d></d>\n  <!-- n -->\n</a>');
    assert.equal(formatXml('<a><![CDATA[<b>]]></a>'), '<a><![CDATA[<b>]]></a>');
    assert.equal(formatXml('<a><b></a>'), null);
    assert.equal(formatXml('a < b'), null);
  });

  it('chooses how a value is read', () => {
    assert.equal(readableValue(text(' {"a":1}')).format, 'json');
    assert.equal(readableValue(text('<a/>')).format, 'xml');
    assert.deepEqual(readableValue(text('42')), { format: 'text', text: '42' });
    assert.equal(readableValue({ encoding: 'base64', data: btoa('\0A') }).text, hexDump(btoa('\0A')));
    assert.match(hexDump(btoa('\0A')), /^000000 {2}00 41 +\.A$/);
  });

  it('writes short texts', () => {
    assert.equal(previewOf(text('{\n  "a": 1\n}')), '{ "a": 1 }');
    assert.equal(previewOf(null), '');
    assert.deepEqual([0, 999, 1000, 30_412, 999_999, 2_500_000].map(shortCount), ['0', '999', '1k', '30.4k', '999.9k', '2.5M']);
    assert.deepEqual([1023, 1024, 1_048_588, 2 ** 30, 2 ** 41].map(sizeText), ['1023 B', '1.0 KB', '1.0 MB', '1.0 GB', '2048.0 GB']);
    assert.equal(propertyHint('retention.ms', '604800000'), '7 days');
    assert.equal(propertyHint('retention.bytes', '-1'), 'no limit');
    assert.equal(propertyHint('cleanup.policy', 'delete'), null);
    assert.equal(timeText(-1), '–');
  });
});

describe('sending messages', () => {
  const failed = message({
    headers: [{ name: 'trace', value: text('1') }, { name: 'x-original-topic', value: text('orders') }, { name: 'trace', value: null }],
    failure: { destination: 'orders', partition: 1, offset: '5', type: null, message: 'bad', stack: null, headers: ['x-original-topic'] },
  });

  it('gives a failed message back as it was, with repeated and null headers', () => {
    const expected = { key: text('k'), value: text('v'), headers: [{ name: 'trace', value: text('1') }, { name: 'trace', value: null }], partition: null };
    assert.deepEqual(messageToSendBack(failed), expected);
    assert.deepEqual(toMessage(draftOf(failed, 'orders', true)), expected);
    assert.equal(draftOf(failed, 'orders', false).headers.length, 3);
  });

  it('keeps no value apart from an empty one', () => {
    assert.equal(toMessage(draftOf(message({ key: null, value: null }), 'a', true)).value, null);
    assert.deepEqual(toMessage(draftOf(message({ value: text('') }), 'a', true)).value, text(''));
  });

  it('says what is wrong with a draft', () => {
    assert.match(draftProblem(emptyDraft())!, /where to send/);
    assert.equal(draftProblem(emptyDraft('a')), null);
    assert.match(draftProblem({ ...emptyDraft('a'), partition: '-1' })!, /whole number/);
    assert.match(draftProblem({ ...emptyDraft('a'), valueEncoding: 'base64', value: '%' })!, /not valid base64/);
    assert.match(draftProblem({ ...emptyDraft('a'), headers: [newHeader('', text('x'))] })!, /no name/);
    assert.equal(draftProblem({ ...emptyDraft('a'), headers: [newHeader()] }), null);
  });

  it('splits many or large messages, in their order', () => {
    const many = Array.from({ length: 5 }, (_, index) => messageToSendBack(message({ value: text(String(index).repeat(10)) })));
    assert.deepEqual(inParts(many, 2).map((part) => part.length), [2, 2, 1]);
    assert.deepEqual(inParts(many, 100, 25).map((part) => part.length), [2, 2, 1]);
    assert.deepEqual(inParts(many, 100, 5).flat(), many);
  });
});

describe('new topics', () => {
  it('leaves to the broker what was not filled in', () => {
    assert.deepEqual(topicPayload(emptyTopic(' orders ')), { name: 'orders', partitions: null, replicas: null, properties: [] });
  });

  it('turns choices and lines into settings, and lets lines win', () => {
    const properties = (more: object) => Object.fromEntries(topicPayload({ ...emptyTopic('a'), ...more }).properties.map(({ name, value }) => [name, value]));
    assert.deepEqual(properties({ old: 'delete', after: '2', unit: 'hours' }), { 'cleanup.policy': 'delete', 'retention.ms': '7200000' });
    assert.deepEqual(properties({ old: 'delete', after: '7' }), { 'cleanup.policy': 'delete', 'retention.ms': '604800000' });
    assert.deepEqual(properties({ old: 'keep', extra: '# note\n\n retention.ms = 5 \na=b=c' }), { 'cleanup.policy': 'delete', 'retention.ms': '5', a: 'b=c' });
    assert.deepEqual(properties({ old: 'compact' }), { 'cleanup.policy': 'compact' });
    assert.throws(() => properties({ extra: 'retention.ms' }), /name=value/);
  });
});
