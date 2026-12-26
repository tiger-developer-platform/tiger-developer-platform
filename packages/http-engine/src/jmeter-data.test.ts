import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { HttpSendResponse } from '@tiger-developer-platform/contracts';

import { extractorPattern } from './jmeter-regex.ts';
import { convertJMeter, jmeterScenario } from './jmeter.ts';
import { joinDataSets, MAX_DATA_ROWS, parseDataSet, type DataSetConfig } from './scenario-data.ts';
import { extractRow, extractValues, regexOf } from './tests.ts';

const response = (body: string, headers: Array<[string, string]> = []) =>
  ({ status: 200, statusText: 'OK', headers: headers.map(([name, value]) => ({ name, value })), body, bodyEncoding: 'text', totalMs: 1, size: body.length }) as unknown as HttpSendResponse;

const saved = (pattern: string, body: string) => extractValues([extractRow({ variable: 'v', source: 'body', pattern })], response(body))[0];

const props = (values: Record<string, string>) =>
  Object.entries(values)
    .map(([name, value]) => `<stringProp name="${name}">${value.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</stringProp>`)
    .join('');

const plan = (inGroup: string, inSampler = '') => `<jmeterTestPlan><hashTree><TestPlan testname="P"/><hashTree><ThreadGroup testname="G"/><hashTree>${inGroup}
  <HTTPSamplerProxy testname="A">${props({ 'HTTPSampler.domain': 'x.test', 'HTTPSampler.path': '/a' })}</HTTPSamplerProxy><hashTree>${inSampler}</hashTree>
  <HTTPSamplerProxy testname="B">${props({ 'HTTPSampler.domain': 'x.test', 'HTTPSampler.path': '/b' })}</HTTPSamplerProxy><hashTree/>
</hashTree></hashTree></hashTree></jmeterTestPlan>`;

const convert = (inGroup: string, inSampler = '') => convertJMeter(plan(inGroup, inSampler)).groups[0].imported!;
const regex = (values: Record<string, string>) =>
  `<RegexExtractor testname="R">${props({ 'RegexExtractor.refname': 'token', 'RegexExtractor.template': '$1$', 'RegexExtractor.match_number': '1', ...Object.fromEntries(Object.entries(values).map(([name, value]) => [`RegexExtractor.${name}`, value])) })}</RegexExtractor><hashTree/>`;

describe('patterns of value saves', () => {
  it('saves the first group, or the whole match without groups', () => {
    assert.equal(saved('id=(\\d+)', 'x id=42;').value, '42');
    assert.equal(saved('id=\\d+', 'x id=42;').value, 'id=42');
    assert.equal(saved('(?i)ID=(\\d+)', 'x id=42;').value, '42');
    assert.equal(saved('no', 'x').value, null);
    assert.match(saved('(', 'x').message!, /not a valid regular expression/);
  });

  it('reads one header or all of them, and fills variables', () => {
    const answer = response('', [['Set-Cookie', 'sid=abc; Path=/'], ['X-Id', '7']]);
    const rows = [
      extractRow({ variable: 'one', source: 'header', path: 'set-cookie', pattern: 'sid=([^;]+)' }),
      extractRow({ variable: 'all', source: 'header', pattern: 'X-Id: {{digits}}' }),
    ];
    assert.deepEqual(extractValues(rows, answer, (text) => text.replace('{{digits}}', '(\\d)')).map((row) => row.value), ['abc', '7']);
    assert.equal(regexOf('(?is)a').flags, 'is');
  });
});

describe('JMeter extractors', () => {
  const value = (source: Parameters<typeof extractorPattern>[0], match: number, body: string) => {
    const found = extractorPattern(source, match);
    return 'problem' in found ? found.problem : saved(found.pattern, body).value;
  };

  it('writes the template and the match number into the pattern', () => {
    const body = '[a=1:x][a=2:y][a=3:z]';
    const pattern = '\\[a=(\\d):([a-z])\\]';
    assert.equal(value({ regex: pattern, template: '$1$' }, 1, body), '1');
    assert.equal(value({ regex: pattern, template: '$2$' }, 1, body), 'x');
    assert.equal(value({ regex: pattern, template: '$2$' }, 3, body), 'z');
    assert.equal(value({ regex: pattern, template: '$0$' }, 1, body), '[a=1:x]');
    assert.equal(value({ regex: pattern, template: '$0$' }, 2, body), '[a=2:y]');
    assert.equal(value({ regex: '(?i)[(]?A=(?<n>\\d)', template: '$1$' }, 2, body), '2');
    assert.equal(value({ regex: pattern, template: '$1$' }, 4, body), null);
    assert.match(value({ regex: pattern, template: '$1$-$2$' }, 1, body)!, /joins several parts/);
    assert.match(value({ regex: pattern, template: '$3$' }, 1, body)!, /does not have/);
    assert.equal(value({ regex: 'a=1|b=2', template: '$0$' }, 1, 'b=2'), 'b=2');
  });

  it('turns boundaries into a pattern', () => {
    assert.equal(value({ left: '<b>(', right: ')</b>' }, 1, '<b>(hi)</b>'), 'hi');
    assert.equal(value({ left: '[', right: ']' }, 2, '[1][2]'), '2');
  });

  it('adds them to their request, or to every request under their level', () => {
    const imported = convert(regex({ regex: 'all=(.+?);', useHeaders: 'true' }), regex({ regex: 't="([^"]+)"', useHeaders: 'false', default: 'NONE' }));
    const extracts = imported.steps.flatMap((step) => (step.kind === 'request' ? [step.extracts.map((row) => [row.source, row.pattern])] : []));
    assert.deepEqual(extracts, [
      [['header', 'all=(.+?);'], ['body', 't="([^"]+)"']],
      [['header', 'all=(.+?);']],
    ]);
    assert.match(imported.notices.join('\n'), /to "NONE" when nothing matches/);
  });

  it('reports what a value save cannot do', () => {
    const notices = convert('', regex({ regex: '(a)', match_number: '-1' }) + regex({ regex: '(a)', useHeaders: 'URL' })).notices.join('\n');
    assert.match(notices, /saves every match \(token_1/);
    assert.match(notices, /reads the URL/);
  });
});

describe('JMeter CSV data sets', () => {
  const config: DataSetConfig = { name: 'Users', fileName: 'users.csv', columns: ['user', 'pass'], delimiter: ',', skipFirst: false, quoted: false, recycle: true };

  it('reads their settings', () => {
    const { dataSets } = convert(`<CSVDataSet testname="Users">${props({ filename: '../data/users.csv', variableNames: 'user, pass', delimiter: '\\t', ignoreFirstLine: 'true', quotedData: 'true', recycle: 'false' })}</CSVDataSet><hashTree/>`);
    assert.deepEqual(dataSets, [{ name: 'Users', fileName: 'users.csv', columns: ['user', 'pass'], delimiter: '\t', skipFirst: true, quoted: true, recycle: false }]);
  });

  it('reads files with and without a header line', () => {
    assert.deepEqual(parseDataSet(config, 'u.csv', 'ada,"1\r\nbob,2\r\n').data.rows, [{ user: 'ada', pass: '"1' }, { user: 'bob', pass: '2' }]);
    assert.deepEqual(parseDataSet({ ...config, skipFirst: true }, 'u.csv', 'a,b\nbob,2').data.rows, [{ user: 'bob', pass: '2' }]);
    assert.deepEqual(parseDataSet({ ...config, columns: null, quoted: true }, 'u.csv', '\uFEFFname,,age\n"x, y",-,3').data, { fileName: 'u.csv', columns: ['name', 'age'], rows: [{ name: 'x, y', age: '3' }] });
    assert.throws(() => parseDataSet(config, 'u.csv', '\n'), /no data rows/);
    const many = parseDataSet(config, 'u.csv', 'a,b\n'.repeat(MAX_DATA_ROWS + 5));
    assert.deepEqual([many.data.rows.length, many.total], [MAX_DATA_ROWS, MAX_DATA_ROWS + 5]);
  });

  it('joins several files and gives the rows to the scenario', () => {
    const data = (name: string, values: string[]) => ({ fileName: `${name}.csv`, columns: [name], rows: values.map((value) => ({ [name]: value })) });
    const [a, b] = [data('a', ['1', '2', '3']), data('b', ['x', 'y'])];
    assert.deepEqual(joinDataSets([{ data: a, recycle: true }, { data: b, recycle: true }])!.rows, [{ a: '1', b: 'x' }, { a: '2', b: 'y' }, { a: '3', b: 'x' }]);
    assert.equal(joinDataSets([{ data: a, recycle: true }, { data: b, recycle: false }])!.rows.length, 2);
    assert.equal(joinDataSets([]), null);
    assert.deepEqual(jmeterScenario(convert(''), ['1', '2'], a).data, a);
  });
});
