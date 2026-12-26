import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { HttpCollectionNode, LoadRunDetail } from '@tiger-developer-platform/contracts';

import { convertJMeter as convertPlan, importedRequestIds, jmeterCollection, jmeterScenario, parseXml } from './jmeter.ts';
import { createLoadConfig } from './load.ts';
import { failedRate, loadHtmlReport, loadJunitReport, loadReportFileName } from './load-report.ts';
import { carriedFields, createRequest, resolveVariables } from './request.ts';

/** The first thread group of a plan. */
const convertJMeter = (source: string) => convertPlan(source).groups[0].imported!;

const PLAN = `<?xml version="1.0" encoding="UTF-8"?>
<jmeterTestPlan version="1.2" properties="5.0" jmeter="5.6.3">
  <hashTree>
    <TestPlan guiclass="TestPlanGui" testclass="TestPlan" testname="Shop API" enabled="true">
      <elementProp name="TestPlan.user_defined_variables" elementType="Arguments">
        <collectionProp name="Arguments.arguments">
          <elementProp name="host" elementType="Argument">
            <stringProp name="Argument.name">host</stringProp>
            <stringProp name="Argument.value">shop.example.com</stringProp>
          </elementProp>
        </collectionProp>
      </elementProp>
    </TestPlan>
    <hashTree>
      <ConfigTestElement guiclass="HttpDefaultsGui" testclass="ConfigTestElement" testname="HTTP Request Defaults" enabled="true">
        <stringProp name="HTTPSampler.domain">\${host}</stringProp>
        <stringProp name="HTTPSampler.protocol">https</stringProp>
      </ConfigTestElement>
      <hashTree/>
      <HeaderManager guiclass="HeaderPanel" testclass="HeaderManager" testname="Headers" enabled="true">
        <collectionProp name="HeaderManager.headers">
          <elementProp name="" elementType="Header">
            <stringProp name="Header.name">Accept</stringProp>
            <stringProp name="Header.value">application/json</stringProp>
          </elementProp>
        </collectionProp>
      </HeaderManager>
      <hashTree/>
      <ThreadGroup guiclass="ThreadGroupGui" testclass="ThreadGroup" testname="Shoppers" enabled="true">
        <stringProp name="ThreadGroup.num_threads">25</stringProp>
        <stringProp name="ThreadGroup.ramp_time">10</stringProp>
        <boolProp name="ThreadGroup.scheduler">true</boolProp>
        <stringProp name="ThreadGroup.duration">120</stringProp>
        <elementProp name="ThreadGroup.main_controller" elementType="LoopController">
          <intProp name="LoopController.loops">-1</intProp>
        </elementProp>
      </ThreadGroup>
      <hashTree>
        <UniformRandomTimer guiclass="UniformRandomTimerGui" testclass="UniformRandomTimer" testname="Think" enabled="true">
          <stringProp name="ConstantTimer.delay">500</stringProp>
          <stringProp name="RandomTimer.range">1000</stringProp>
        </UniformRandomTimer>
        <hashTree/>
        <CSVDataSet guiclass="TestBeanGUI" testclass="CSVDataSet" testname="Users CSV" enabled="true">
          <stringProp name="filename">C:\\data\\users.csv</stringProp>
          <stringProp name="variableNames">user,password</stringProp>
        </CSVDataSet>
        <hashTree/>
        <HTTPSamplerProxy guiclass="HttpTestSampleGui" testclass="HTTPSamplerProxy" testname="Log in" enabled="true">
          <boolProp name="HTTPSampler.postBodyRaw">true</boolProp>
          <elementProp name="HTTPsampler.Arguments" elementType="Arguments">
            <collectionProp name="Arguments.arguments">
              <elementProp name="" elementType="HTTPArgument">
                <stringProp name="Argument.value">{"user":"\${user}","password":"\${password}"}</stringProp>
              </elementProp>
            </collectionProp>
          </elementProp>
          <stringProp name="HTTPSampler.path">/api/login</stringProp>
          <stringProp name="HTTPSampler.method">POST</stringProp>
        </HTTPSamplerProxy>
        <hashTree>
          <HeaderManager guiclass="HeaderPanel" testclass="HeaderManager" testname="JSON" enabled="true">
            <collectionProp name="HeaderManager.headers">
              <elementProp name="" elementType="Header">
                <stringProp name="Header.name">Content-Type</stringProp>
                <stringProp name="Header.value">application/json</stringProp>
              </elementProp>
            </collectionProp>
          </HeaderManager>
          <hashTree/>
          <ResponseAssertion guiclass="AssertionGui" testclass="ResponseAssertion" testname="Is 200" enabled="true">
            <collectionProp name="Asserion.test_strings">
              <stringProp name="49586">200</stringProp>
            </collectionProp>
            <stringProp name="Assertion.test_field">Assertion.response_code</stringProp>
            <intProp name="Assertion.test_type">8</intProp>
          </ResponseAssertion>
          <hashTree/>
          <JSONPostProcessor guiclass="JSONPostProcessorGui" testclass="JSONPostProcessor" testname="Token" enabled="true">
            <stringProp name="JSONPostProcessor.referenceNames">token</stringProp>
            <stringProp name="JSONPostProcessor.jsonPathExprs">$.data.token</stringProp>
          </JSONPostProcessor>
          <hashTree/>
          <RegexExtractor guiclass="RegexExtractorGui" testclass="RegexExtractor" testname="Session" enabled="true">
            <stringProp name="RegexExtractor.refname">session</stringProp>
          </RegexExtractor>
          <hashTree/>
        </hashTree>
        <TransactionController guiclass="TransactionControllerGui" testclass="TransactionController" testname="Browse" enabled="true"/>
        <hashTree>
          <HTTPSamplerProxy guiclass="HttpTestSampleGui" testclass="HTTPSamplerProxy" testname="Search &amp; list" enabled="true">
            <elementProp name="HTTPsampler.Arguments" elementType="Arguments">
              <collectionProp name="Arguments.arguments">
                <elementProp name="q" elementType="HTTPArgument">
                  <stringProp name="Argument.name">q</stringProp>
                  <stringProp name="Argument.value">\${__RandomString(5,abc)}</stringProp>
                </elementProp>
              </collectionProp>
            </elementProp>
            <stringProp name="HTTPSampler.path">/api/products</stringProp>
            <stringProp name="HTTPSampler.method">GET</stringProp>
          </HTTPSamplerProxy>
          <hashTree>
            <ConstantTimer guiclass="ConstantTimerGui" testclass="ConstantTimer" testname="Wait" enabled="true">
              <stringProp name="ConstantTimer.delay">300</stringProp>
            </ConstantTimer>
            <hashTree/>
            <DurationAssertion guiclass="DurationAssertionGui" testclass="DurationAssertion" testname="Fast" enabled="true">
              <stringProp name="DurationAssertion.duration">800</stringProp>
            </DurationAssertion>
            <hashTree/>
          </hashTree>
          <HTTPSamplerProxy guiclass="HttpTestSampleGui" testclass="HTTPSamplerProxy" testname="Disabled" enabled="false">
            <stringProp name="HTTPSampler.path">/never</stringProp>
          </HTTPSamplerProxy>
          <hashTree/>
        </hashTree>
      </hashTree>
      <ThreadGroup guiclass="ThreadGroupGui" testclass="ThreadGroup" testname="Admins" enabled="true">
        <stringProp name="ThreadGroup.num_threads">1</stringProp>
      </ThreadGroup>
      <hashTree/>
    </hashTree>
  </hashTree>
</jmeterTestPlan>
`;

describe('xml', () => {
  it('reads elements, attributes, entities and CDATA', () => {
    const root = parseXml('<?xml version="1.0"?><!-- note --><a x="1 &amp; 2"><b>&lt;hi&gt; &#65;</b><c/><![CDATA[<raw>]]></a>');
    const a = root.children[0];
    assert.equal(a.attributes.x, '1 & 2');
    assert.equal(a.children[0].text, '<hi> A');
    assert.equal(a.children[1].name, 'c');
    assert.equal(a.text, '<raw>');
  });

  it('reports malformed markup', () => {
    assert.throws(() => parseXml('<a><b></a>'), /Unexpected <\/a>/);
    assert.throws(() => parseXml('<a>'), /Unclosed <a>/);
  });
});

describe('JMeter import', () => {
  const imported = convertJMeter(PLAN);

  it('converts the requests with defaults, headers and bodies', () => {
    assert.equal(imported.planName, 'Shop API');
    assert.equal(imported.name, 'Shoppers');
    assert.deepEqual(
      imported.requests.map((item) => item.name),
      ['Log in', 'Search & list'],
    );
    const login = createRequest(imported.requests[0].request);
    assert.equal(login.method, 'POST');
    assert.equal(login.url, 'https://{{host}}/api/login');
    assert.equal(login.bodyMode, 'json');
    assert.equal(login.body, '{"user":"{{user}}","password":"{{password}}"}');
    assert.deepEqual(
      login.headers.map((header) => `${header.name}: ${header.value}`),
      ['Accept: application/json', 'Content-Type: application/json'],
    );
    const search = createRequest(imported.requests[1].request);
    // The parameters are part of the URL: that is what is sent.
    assert.match(search.url, /^https:\/\/\{\{host\}\}\/api\/products\?q=./);
    assert.deepEqual(
      search.params.map((row) => [row.name, row.value]),
      [['q', '${__RandomString(5,abc)}']],
    );
  });

  it('converts checks, value saves, timers and variables', () => {
    assert.deepEqual(
      imported.steps.map((step) => step.kind),
      ['request', 'delay', 'request'],
    );
    const login = imported.steps[0];
    assert.ok(login.kind === 'request');
    assert.deepEqual(
      login.tests.map((row) => [row.source, row.operator, row.expected]),
      [['status', 'equals', '200']],
    );
    assert.deepEqual(
      login.extracts.map((row) => [row.variable, row.source, row.path]),
      [['token', 'json', 'data.token']],
    );
    assert.deepEqual(imported.steps[1], { kind: 'delay', ms: 300 });
    const search = imported.steps[2];
    assert.ok(search.kind === 'request');
    assert.deepEqual(
      search.tests.map((row) => [row.source, row.operator, row.expected]),
      [['time', 'lessThan', '800']],
    );
    assert.deepEqual(
      imported.variables.map((row) => [row.name, row.value]),
      [['host', 'shop.example.com']],
    );
  });

  it('turns the thread group into a load profile with think time', () => {
    assert.deepEqual(imported.config.profile, {
      kind: 'ramping',
      startUsers: 0,
      stages: [
        { seconds: 10, users: 25 },
        { seconds: 110, users: 25 },
      ],
    });
    assert.deepEqual(imported.config.thinkTime, { minMs: 500, maxMs: 1500 });
    assert.deepEqual(createLoadConfig(imported.config), imported.config);
  });

  it('lists what was not converted', () => {
    const notices = imported.notices.join('\n');
    assert.match(notices, /Regular expression extractor "Session" was not converted: it has no regular expression/);
    assert.match(notices, /__RandomString/);
    assert.doesNotMatch(notices, /Transaction/);
  });

  it('builds the scenario once the requests are saved', () => {
    const definition = jmeterScenario(imported, ['node-1', 'node-2']);
    assert.deepEqual(
      definition.steps.map((step) => (step.kind === 'request' ? step.nodeId : step.kind)),
      ['node-1', 'delay', 'node-2'],
    );
    // The collection has the variables, so that its requests can be sent on their own.
    assert.deepEqual(jmeterCollection(imported).variables?.map((row) => [row.name, row.value]), [['host', 'shop.example.com']]);
    assert.deepEqual(definition.variables, []);
  });

  it('turns loop counts into a duration and rejects other files', () => {
    const loops = PLAN.replace('<boolProp name="ThreadGroup.scheduler">true</boolProp>', '').replace('<intProp name="LoopController.loops">-1</intProp>', '<stringProp name="LoopController.loops">5</stringProp>');
    const converted = convertJMeter(loops);
    assert.equal(converted.config.profile.kind, 'ramping');
    assert.match(converted.notices.join('\n'), /runs 5 loops/);
    assert.throws(() => convertJMeter('<html></html>'), /not a JMeter test plan/);
    assert.throws(() => convertJMeter(PLAN.replace(/<HTTPSamplerProxy[\s\S]*?<\/HTTPSamplerProxy>/g, '')), /no enabled HTTP request/);
  });
});

describe('JMeter request bodies', () => {
  const argument = (name: string, value: string, encode = false) =>
    `<elementProp name="${name}" elementType="HTTPArgument"><boolProp name="HTTPArgument.always_encode">${encode}</boolProp><stringProp name="Argument.name">${name}</stringProp><stringProp name="Argument.value">${value}</stringProp></elementProp>`;
  const plan = (args: string, props = '', contentType = '') => `<jmeterTestPlan><hashTree><TestPlan testname="P"/><hashTree>
    <ThreadGroup testname="G"/><hashTree>
      <HTTPSamplerProxy testname="Send">
        <elementProp name="HTTPsampler.Arguments" elementType="Arguments"><collectionProp name="Arguments.arguments">${args}</collectionProp></elementProp>
        <stringProp name="HTTPSampler.domain">x.test</stringProp><stringProp name="HTTPSampler.method">POST</stringProp>${props}
      </HTTPSamplerProxy>
      <hashTree>${
        contentType
          ? `<HeaderManager><collectionProp name="HeaderManager.headers"><elementProp name="" elementType="Header"><stringProp name="Header.name">Content-Type</stringProp><stringProp name="Header.value">${contentType}</stringProp></elementProp></collectionProp></HeaderManager><hashTree/>`
          : ''
      }</hashTree>
    </hashTree></hashTree></hashTree></jmeterTestPlan>`;
  const MULTIPART = '<boolProp name="HTTPSampler.DO_MULTIPART_POST">true</boolProp>';
  const convert = (source: string) => {
    const imported = convertJMeter(source);
    return { request: createRequest(imported.requests[0].request), notices: imported.notices.join('\n') };
  };

  it('sends fields as a urlencoded form unless the plan says multipart', () => {
    assert.equal(convert(plan(argument('user', 'ada'))).request.bodyMode, 'form');
    const multipart = convert(plan(argument('user', 'a%40b'), MULTIPART));
    assert.equal(multipart.request.bodyMode, 'multipart');
    assert.equal(multipart.request.multipart[0].value, 'a%40b');
    assert.match(multipart.notices, /sent as multipart/);
  });

  it('follows a urlencoded Content-Type header over the multipart box', () => {
    const { request, notices } = convert(plan(argument('user', 'ada'), MULTIPART, 'application/x-www-form-urlencoded; charset=UTF-8'));
    assert.equal(request.bodyMode, 'form');
    assert.deepEqual(request.form.map((row) => [row.name, row.value]), [['user', 'ada']]);
    assert.match(notices, /urlencoded form/);
  });

  it('turns the functions that have a built-in variable into it and reports the others', () => {
    const { request, notices } = convert(
      plan(argument('id', '\${__UUID()}') + argument('at', '\${__time(/1000,)}') + argument('n', '\${__Random(0,1000)}') + argument('ms', '\${__time()}') + argument('die', '\${__Random(1,6)}')),
    );
    assert.deepEqual(request.form.map((row) => row.value), ['{{$guid}}', '{{$timestamp}}', '{{$randomInt}}', '\${__time()}', '\${__Random(1,6)}']);
    assert.match(notices, /not evaluated: __Random, __time\./);
  });

  it('does not encode values twice', () => {
    const { request } = convert(plan(argument('mail', 'a%40b.c') + argument('raw', 'a%40b', true) + argument('odd', '100%') + argument('v', '\${user}')));
    assert.deepEqual(request.form.map((row) => row.value), ['a@b.c', 'a%40b', '100%', '{{user}}']);
  });

  it('keeps query parameters with {{variables}} in the URL', () => {
    const source = plan(argument('id', '\${id}') + argument('q', 'a b', true), '<stringProp name="HTTPSampler.path">/find?x=1</stringProp>').replace('>POST<', '>GET<');
    const { request } = convert(source);
    assert.equal(resolveVariables(request.url, { id: '7' }), 'http://x.test/find?x=1&id=7&q=a%20b');
    assert.deepEqual(request.params.map((row) => row.name), ['x', 'id', 'q']);
  });

  it('carries fields between form and multipart', () => {
    const { request } = convert(plan(argument('user', 'ada'), MULTIPART));
    assert.deepEqual(carriedFields(request, 'form').form?.map((row) => [row.name, row.value]), [['user', 'ada']]);
    assert.deepEqual(carriedFields(request, 'json'), {});
  });

  it('sends unnamed values as the raw body and keeps files', () => {
    const raw = convert(plan(argument('', '{"a":1}'))).request;
    assert.deepEqual([raw.bodyMode, raw.body], ['json', '{"a":1}']);
    const files =
      '<elementProp name="HTTPsampler.Files" elementType="HTTPFileArgs"><collectionProp name="HTTPFileArgs.files"><elementProp name="f" elementType="HTTPFileArg"><stringProp name="File.path">C:\\data\\a.png</stringProp><stringProp name="File.paramname">photo</stringProp><stringProp name="File.mimetype">image/png</stringProp></elementProp></collectionProp></elementProp>';
    const upload = convert(plan(argument('title', 'x'), files)).request;
    assert.equal(upload.bodyMode, 'multipart');
    assert.deepEqual(upload.multipart.map((row) => [row.name, row.kind, row.file?.fileName ?? null]), [['title', 'text', null], ['photo', 'file', 'a.png']]);
  });
});

describe('load reports', () => {
  const stats = { count: 200, failed: 4, avg: 120, min: 20, max: 900, p50: 100, p90: 200, p95: 300, p99: 600 };
  const run: LoadRunDetail = {
    id: 'run-1',
    planId: 'plan-1',
    status: 'failed',
    startedAt: '2026-12-21T10:30:00.000Z',
    durationMs: 20_000,
    scenarioName: 'Checkout <flow>',
    environmentName: 'staging',
    peakUsers: 10,
    iterations: 100,
    checks: 200,
    failedChecks: 4,
    rps: 10,
    totals: stats,
    thresholds: [
      { id: 't1', label: 'p95 time below 250 ms', actual: 300, passed: false },
      { id: 't2', label: 'Failed requests below 5%', actual: 2, passed: true },
    ],
    error: null,
    config: createLoadConfig({ profile: { kind: 'constant', users: 10, seconds: 20 } }),
    steps: [{ ...stats, stepId: 's1', name: 'Pay', location: 'Shop', kind: 'request', checks: 200, failedChecks: 4, statuses: { '200': 196, '500': 4 } }],
    points: [
      { second: 1, users: 10, requests: 10, failed: 0, avg: 100, p50: 90, p95: 200, p99: 300 },
      { second: 2, users: 10, requests: 12, failed: 1, avg: 130, p50: 110, p95: 280, p99: 500 },
    ],
    issues: [{ stepName: 'Pay', message: 'status equals 200 — got 500', count: 4 }],
  };

  it('writes JUnit XML with one case per threshold', () => {
    const xml = loadJunitReport(run);
    assert.match(xml, /tests="3" failures="1"/);
    assert.match(xml, /name="p95 time below 250 ms"[^>]*>\s*<failure message="got 300"/);
    assert.match(xml, /Checkout &lt;flow&gt;/);
  });

  it('writes a self-contained HTML page', () => {
    const page = loadHtmlReport(run);
    assert.match(page, /<svg/);
    assert.match(page, /Checkout &lt;flow&gt; load test/);
    assert.match(page, /✗ Failed/);
    assert.doesNotMatch(page, /<script|https?:\/\/(?!www\.w3)/);
    assert.equal(failedRate(stats), 2);
    assert.match(loadReportFileName(run, 'html'), /^Checkout flow load test \d{4}-\d\d-\d\d \d{4}\.html$/);
  });
});

describe('JMeter thread groups and scripts', () => {
  const sampler = (name: string, children = '') =>
    `<HTTPSamplerProxy testname="${name}"><stringProp name="HTTPSampler.domain">x.test</stringProp><stringProp name="HTTPSampler.method">GET</stringProp></HTTPSamplerProxy><hashTree>${children}</hashTree>`;
  const script = (name: string, code: string, attributes = '') =>
    `<JSR223PreProcessor testname="${name}"${attributes}><stringProp name="scriptLanguage">groovy</stringProp><stringProp name="script">${code}</stringProp></JSR223PreProcessor><hashTree/>`;
  const plan = convertPlan(`<jmeterTestPlan><hashTree><TestPlan testname="Test Plan"/><hashTree>
    ${script('Everywhere', 'vars.put(&quot;all&quot;, &quot;1&quot;)')}
    <ThreadGroup testname="Sms"/><hashTree>
      ${script('Ids', 'vars.put(&quot;id&quot;, UUID.randomUUID().toString())')}
      ${script('Off', 'nonsense(', ' enabled="false"')}
      ${sampler('One')}
      <RandomController testname="Pick"/><hashTree>${script('Hard', 'props.get(&quot;x&quot;)')}${sampler('Two')}${sampler('Three')}</hashTree>
      ${sampler('Four', script('Own', 'vars.put(&quot;own&quot;, &quot;1&quot;)'))}
    </hashTree>
    <ThreadGroup testname="Email"/><hashTree>${sampler('Mail')}</hashTree>
    <ThreadGroup testname="Email" enabled="false"/><hashTree>${sampler('Old mail')}</hashTree>
    <ThreadGroup testname="invalid"/><hashTree/>
    <SetupThreadGroup testname="setup"/><hashTree>${sampler('Init')}</hashTree>
  </hashTree></hashTree></jmeterTestPlan>`);
  const [sms, email, old, invalid, setup] = plan.groups;

  it('gives every thread group on its own', () => {
    assert.deepEqual(
      plan.groups.map((group) => [group.name, group.enabled, group.imported?.requests.length ?? null]),
      [['Sms', true, 4], ['Email', true, 1], ['Email (2)', false, 1], ['invalid', true, null], ['setup', true, null]],
    );
    assert.match(invalid.problem!, /no enabled HTTP request/);
    assert.match(setup.problem!, /SetupThreadGroup/);
    assert.equal(old.imported!.name, 'Email (2)');
    // Nothing of one group is in another.
    assert.equal(email.imported!.scripts.length, 1);
    assert.doesNotMatch(email.imported!.notices.join('\n'), /Hard|Sms/);
    assert.match(jmeterScenario(email.imported!, ['n']).description, /"Test Plan", thread group "Email"/);
  });

  it('puts scripts where they ran in JMeter', () => {
    const imported = sms.imported!;
    assert.match(imported.script, /setVar\('all', '1'\)[\s\S]*setVar\('id', crypto\.randomUUID\(\)\)/);
    assert.doesNotMatch(imported.script, /nonsense/);
    assert.deepEqual(imported.items.map((item) => [item.kind, item.name]), [['request', 'One'], ['folder', 'Pick'], ['request', 'Four']]);
    assert.match(imported.items[1].script!, /^\/\/ JMeter: Hard\n\/\/ NOT CONVERTED/);
    assert.match(createRequest(imported.items[2].request).preRequestScript, /setVar\('own', '1'\)/);
    assert.deepEqual(imported.scripts.map((item) => [item.name, item.problem === null]), [['Everywhere', true], ['Ids', true], ['Hard', false], ['Own', true]]);
    assert.match(imported.notices.join('\n'), /"Hard" could not be converted[\s\S]*folder "Pick"/);
  });

  it('finds the saved requests in the order they run', () => {
    const node = (id: string, kind: 'folder' | 'request', parentId: string | null, position: number, collectionId = 'c') => ({ id, kind, parentId, position, collectionId }) as HttpCollectionNode;
    const nodes = [node('four', 'request', null, 2), node('three', 'request', 'pick', 1), node('one', 'request', null, 0), node('pick', 'folder', null, 1), node('two', 'request', 'pick', 0), node('other', 'request', null, 0, 'd')];
    assert.deepEqual(importedRequestIds(nodes, 'c'), ['one', 'two', 'three', 'four']);
  });
});
