import type { HttpCollectionNode, HttpImportItem, ImportHttpCollectionPayload, LoadPlanConfig, LoadProfile } from '@tiger-developer-platform/contracts';

import { DEFAULT_LOAD_CONFIG, MAX_SECONDS, MAX_THINK_MS, MAX_USERS } from './load.ts';
import { HTTP_METHODS, newId, paramsFromUrl, urlWithParams, type KeyValue } from './request.ts';
import { moveToCollection } from './scenario-variables.ts';
import { delayStep, requestStep, type ScenarioDefinition, type ScenarioStep } from './scenario.ts';
import type { DataSetConfig, ScenarioData } from './scenario-data.ts';
import { convertScript, joinScripts, type ConvertedScript } from './jmeter-script.ts';
import { regexOf, type ExtractRow, type TestOperator, type TestRow, type ValueSource } from './tests.ts';
import { extractorPattern } from './jmeter-regex.ts';

/*
 * JMeter test plans (.jmx): each thread group is converted to a collection of
 * requests, a scenario that sends them in order and a load test config, so
 * that the ones to import can be chosen. JMeter has far more
 * elements than a scenario has; what cannot be converted is listed in
 * `notices` instead of being dropped silently.
 */

// ---------------------------------------------------------------------------
// XML (the subset JMeter writes: elements, attributes, text, CDATA, comments)
// ---------------------------------------------------------------------------

export interface XmlElement {
  name: string;
  attributes: Record<string, string>;
  children: XmlElement[];
  text: string;
}

const ENTITIES: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

const decode = (text: string) =>
  text.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (whole, entity: string) => {
    if (entity[0] === '#') {
      const code = entity[1] === 'x' || entity[1] === 'X' ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[entity] ?? whole;
  });

/** Parses an XML document; throws on malformed markup. */
export function parseXml(source: string): XmlElement {
  const root: XmlElement = { name: '#document', attributes: {}, children: [], text: '' };
  const stack = [root];
  let at = 0;
  const fail = (message: string): never => {
    const line = source.slice(0, at).split('\n').length;
    throw new Error(`${message} (line ${line}).`);
  };
  while (at < source.length) {
    const open = source.indexOf('<', at);
    if (open === -1) {
      stack[stack.length - 1].text += decode(source.slice(at));
      break;
    }
    if (open > at) stack[stack.length - 1].text += decode(source.slice(at, open));
    at = open;
    if (source.startsWith('<!--', at)) {
      const end = source.indexOf('-->', at);
      if (end === -1) fail('Unclosed comment');
      at = end + 3;
    } else if (source.startsWith('<![CDATA[', at)) {
      const end = source.indexOf(']]>', at);
      if (end === -1) fail('Unclosed CDATA section');
      stack[stack.length - 1].text += source.slice(at + 9, end);
      at = end + 3;
    } else if (source.startsWith('<?', at)) {
      const end = source.indexOf('?>', at);
      if (end === -1) fail('Unclosed processing instruction');
      at = end + 2;
    } else if (source.startsWith('<!', at)) {
      const end = source.indexOf('>', at);
      if (end === -1) fail('Unclosed declaration');
      at = end + 1;
    } else if (source.startsWith('</', at)) {
      const end = source.indexOf('>', at);
      if (end === -1) fail('Unclosed end tag');
      const name = source.slice(at + 2, end).trim();
      const element = stack.pop();
      if (!element || element === root || element.name !== name) fail(`Unexpected </${name}>`);
      at = end + 1;
    } else {
      const tag = /^<([A-Za-z_][\w.:-]*)((?:\s+[\w.:-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/.exec(source.slice(at, at + 100_000));
      if (!tag) fail('Malformed tag');
      const attributes: Record<string, string> = {};
      for (const match of tag![2].matchAll(/([\w.:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) attributes[match[1]] = decode(match[2] ?? match[3] ?? '');
      const element: XmlElement = { name: tag![1], attributes, children: [], text: '' };
      stack[stack.length - 1].children.push(element);
      if (!tag![3]) stack.push(element);
      at += tag![0].length;
    }
  }
  if (stack.length > 1) fail(`Unclosed <${stack[stack.length - 1].name}>`);
  return root;
}

// ---------------------------------------------------------------------------
// JMeter properties and the test tree
// ---------------------------------------------------------------------------

const PROP_TAGS = new Set(['stringProp', 'intProp', 'longProp', 'boolProp', 'doubleProp', 'floatProp']);

/** A simple property of an element ('' when it is not there). */
function prop(element: XmlElement, name: string): string {
  return element.children.find((child) => PROP_TAGS.has(child.name) && child.attributes.name === name)?.text ?? '';
}

const elementProp = (element: XmlElement, name: string) =>
  element.children.find((child) => child.name === 'elementProp' && child.attributes.name === name) ?? null;

const collectionProp = (element: XmlElement | null, name: string) =>
  element?.children.find((child) => child.name === 'collectionProp' && child.attributes.name === name)?.children ?? [];

const number = (text: string, fallback: number) => {
  const value = Number(text.trim());
  return text.trim() !== '' && Number.isFinite(value) ? value : fallback;
};

interface TreeNode {
  element: XmlElement;
  children: TreeNode[];
}

/** JMeter's hashTree: each element is followed by a hashTree holding its children. */
function readTree(hashTree: XmlElement): TreeNode[] {
  const nodes: TreeNode[] = [];
  const items = hashTree.children;
  for (let index = 0; index < items.length; index += 1) {
    const element = items[index];
    if (element.name === 'hashTree') continue;
    const next = items[index + 1];
    nodes.push({ element, children: next?.name === 'hashTree' ? readTree(next) : [] });
  }
  return nodes;
}

const enabled = (node: TreeNode) => node.element.attributes.enabled !== 'false';
const nameOf = (node: TreeNode) => node.element.attributes.testname?.trim() || node.element.name;
const guiOf = (node: TreeNode) => node.element.attributes.guiclass ?? '';

/** The built-in variable that does what a JMeter function call does, if there is one. */
function builtIn(call: string): string | null {
  const text = call.replace(/\s/g, '');
  if (/^__UUID(\(\))?$/.test(text)) return '{{$guid}}';
  // Without "/1000" the function gives milliseconds, which has no built-in variable.
  if (/^__time\(\/1000,?\)$/.test(text)) return '{{$timestamp}}';
  if (/^__Random\(0,1000,?\)$/.test(text)) return '{{$randomInt}}';
  return null;
}

/** `${name}` written as `{{name}}`; JMeter functions (`${__…}`) without a built-in variable are kept and reported. */
function variables(text: string, functions: Set<string>): string {
  return text.replace(/\$\{([^{}]+)\}/g, (whole, inner: string) => {
    if (inner.startsWith('__')) {
      const variable = builtIn(inner);
      if (variable) return variable;
      functions.add(inner.split('(')[0]);
      return whole;
    }
    return `{{${inner.trim()}}}`;
  });
}

// ---------------------------------------------------------------------------
// Conversion
// ---------------------------------------------------------------------------

/** One step of the converted scenario: a request of the collection (by its index) or a pause. */
export type JMeterStep =
  | { kind: 'request'; index: number; tests: TestRow[]; extracts: ExtractRow[] }
  | { kind: 'delay'; ms: number };

/** A pre-processor script of the plan. */
export interface JMeterScript {
  name: string;
  /** Where it was put: "collection", "folder …" or "request …". */
  place: string;
  /** Why it could not be converted: it is kept there as comments (null: converted). */
  problem: string | null;
  code: string;
}

export interface JMeterImport {
  /** Name of the thread group (of the test plan, when it has only one). */
  name: string;
  /** Name of the test plan. */
  planName: string;
  /** What is in the new collection: requests, and folders for the controllers that have scripts. */
  items: HttpImportItem[];
  /** Pre-request script of the collection. */
  script: string;
  /** The requests of `items`, in the order they run. */
  requests: HttpImportItem[];
  scripts: JMeterScript[];
  steps: JMeterStep[];
  /** User defined variables: for the collection (see jmeterCollection), so that its requests can also be sent on their own. */
  variables: KeyValue[];
  config: LoadPlanConfig;
  /** CSV files the plan reads: they are not in it, so they are chosen in the import. */
  dataSets: DataSetConfig[];
  /** What was not converted, or converted only in part. */
  notices: string[];
}

export interface JMeterGroup {
  name: string;
  /** False when it is disabled in JMeter. */
  enabled: boolean;
  /** Null when it cannot be imported. */
  imported: JMeterImport | null;
  /** Why it cannot be imported. */
  problem: string | null;
}

export interface JMeterPlan {
  /** Name of the test plan. */
  name: string;
  /** Its thread groups, in order. */
  groups: JMeterGroup[];
}

interface HttpDefaults {
  protocol: string;
  domain: string;
  port: string;
  path: string;
}

interface Scope {
  defaults: HttpDefaults;
  headers: KeyValue[];
  /** Assertions and extractors of the levels above, which JMeter applies to every request under them. */
  after: TreeNode[];
}

const test = (source: ValueSource, operator: TestOperator, expected: string, path = ''): TestRow => ({ id: newId(), enabled: true, source, path, operator, expected });

/** "$.data.token" as the path the checks use ("data.token"). */
const jsonPath = (expression: string) => expression.trim().replace(/^\$\.?/, '').replace(/^\[/, '[');

const TIMERS = new Set(['ConstantTimer', 'UniformRandomTimer', 'GaussianRandomTimer', 'PoissonRandomTimer']);

/** Pause range of a timer (ms). */
function timerRange(element: XmlElement): { minMs: number; maxMs: number } {
  const delay = Math.max(0, number(prop(element, 'ConstantTimer.delay'), 0));
  const range = Math.max(0, number(prop(element, 'RandomTimer.range'), 0));
  switch (element.name) {
    case 'UniformRandomTimer':
      return { minMs: delay, maxMs: delay + range };
    case 'GaussianRandomTimer':
      return { minMs: Math.max(0, delay - range), maxMs: delay + range };
    case 'PoissonRandomTimer':
      return { minMs: delay, maxMs: delay + 2 * range };
    default:
      return { minMs: delay, maxMs: delay };
  }
}

const AFTER_RESPONSE = /^(?:ResponseAssertion|DurationAssertion|JSONPathAssertion|JSONPostProcessor|RegexExtractor|BoundaryExtractor|XPathExtractor|XPath2Extractor|HtmlExtractor)$/;

const clampMs = (value: number) => Math.min(MAX_THINK_MS, Math.max(0, Math.round(value)));

const CONTROLLERS = new Set(['GenericController', 'TransactionController', 'LoopController', 'IfController', 'WhileController', 'OnceOnlyController', 'ForeachController', 'RandomController', 'InterleaveControl', 'RunTime', 'SwitchController', 'ThroughputController', 'RandomOrderController', 'ModuleController', 'IncludeController', 'CriticalSectionController']);

/** Controllers whose requests simply run in order (no loops or conditions). */
const PLAIN_CONTROLLERS = new Set(['GenericController', 'TransactionController', 'CriticalSectionController']);

const PRE_PROCESSORS = new Set(['JSR223PreProcessor', 'BeanShellPreProcessor']);

class Converter {
  readonly notices = new Set<string>();
  readonly functions = new Set<string>();
  readonly items: HttpImportItem[] = [];
  /** Where requests are added: `items`, or the children of a folder. */
  target = this.items;
  readonly requests: HttpImportItem[] = [];
  readonly scripts: JMeterScript[] = [];
  readonly steps: JMeterStep[] = [];
  readonly variables: KeyValue[] = [];
  readonly dataSets: DataSetConfig[] = [];
  thinkTime: { minMs: number; maxMs: number } | null = null;

  text(value: string) {
    return variables(value, this.functions);
  }

  readVariables(element: XmlElement | null) {
    for (const argument of collectionProp(element, 'Arguments.arguments')) {
      const name = prop(argument, 'Argument.name').trim();
      if (!name) continue;
      const value = this.text(prop(argument, 'Argument.value'));
      const existing = this.variables.find((row) => row.name === name);
      if (existing) existing.value = value;
      else this.variables.push({ id: newId(), name, value, enabled: true });
    }
  }

  headersOf(element: XmlElement): KeyValue[] {
    return collectionProp(element, 'HeaderManager.headers').flatMap((header) => {
      const name = prop(header, 'Header.name').trim();
      return name ? [{ id: newId(), name, value: this.text(prop(header, 'Header.value')), enabled: true }] : [];
    });
  }

  /** The enabled pre-processor scripts among `nodes`, converted. */
  preProcessors(nodes: TreeNode[], place: string): Array<{ name: string; converted: ConvertedScript }> {
    return nodes.filter((node) => enabled(node) && PRE_PROCESSORS.has(node.element.name)).flatMap((node) => {
      const { element } = node;
      const script = prop(element, 'script');
      const file = prop(element, 'filename').trim();
      if (!script.trim() && !file) return [];
      const language = element.name === 'BeanShellPreProcessor' ? 'beanshell' : prop(element, 'scriptLanguage');
      const converted = convertScript({ name: nameOf(node), language, script, file });
      this.scripts.push({ name: nameOf(node), place, problem: converted.problem, code: converted.code });
      return [{ name: nameOf(node), converted }];
    });
  }

  /** Config elements of a level (defaults, headers, variables, timers), applied to what is under it. */
  scopeOf(nodes: TreeNode[], parent: Scope, level: 'plan' | 'group' | 'controller'): Scope {
    let defaults = parent.defaults;
    let headers = parent.headers;
    for (const node of nodes.filter(enabled)) {
      const element = node.element;
      if (element.name === 'ConfigTestElement' && guiOf(node).includes('HttpDefaults')) {
        const pick = (name: string, fallback: string) => prop(element, `HTTPSampler.${name}`).trim() || fallback;
        defaults = { protocol: pick('protocol', defaults.protocol), domain: this.text(pick('domain', defaults.domain)), port: pick('port', defaults.port), path: this.text(pick('path', defaults.path)) };
      } else if (element.name === 'HeaderManager') {
        headers = mergeHeaders(headers, this.headersOf(element));
      } else if (element.name === 'Arguments') {
        this.readVariables(element);
      } else if (TIMERS.has(element.name) && level !== 'controller') {
        // A timer above the requests pauses before each of them: the users' think time.
        this.thinkTime = timerRange(element);
      } else if (TIMERS.has(element.name)) {
        this.notices.add(`Timer "${nameOf(node)}" in a controller was used as the think time of every request.`);
        this.thinkTime = timerRange(element);
      } else if (element.name === 'CSVDataSet') {
        this.dataSet(node);
      } else if (element.name === 'AuthManager') {
        this.notices.add(`HTTP Authorization Manager "${nameOf(node)}" was not converted: set the auth on the collection.`);
      } else if (element.name === 'DNSCacheManager' || element.name === 'KeystoreConfig') {
        this.notices.add(`${nameOf(node)} was not converted.`);
      }
    }
    return { defaults, headers, after: [...parent.after, ...nodes.filter((node) => enabled(node) && AFTER_RESPONSE.test(node.element.name))] };
  }

  dataSet(node: TreeNode) {
    const element = node.element;
    const text = (name: string) => prop(element, name).trim();
    const columns = text('variableNames');
    const delimiter = prop(element, 'delimiter');
    this.dataSets.push({
      name: nameOf(node),
      fileName: text('filename').split(/[\\/]/).pop() || 'data.csv',
      columns: columns ? columns.split(',').map((name) => name.trim()) : null,
      delimiter: delimiter === '\\t' ? '\t' : delimiter || ',',
      skipFirst: text('ignoreFirstLine') === 'true',
      quoted: text('quotedData') === 'true',
      recycle: text('recycle') !== 'false',
    });
  }

  /** Requests, controllers and what they hold, in run order (`scope`: the config elements of their level). */
  walk(nodes: TreeNode[], scope: Scope) {
    for (const node of nodes.filter(enabled)) {
      const element = node.element;
      if (element.name === 'HTTPSamplerProxy' || element.name === 'HTTPSampler') {
        this.sampler(node, scope);
      } else if (CONTROLLERS.has(element.name)) {
        if (!PLAIN_CONTROLLERS.has(element.name)) {
          this.notices.add(`${element.name.replace(/Controller$|Control$/, '')} controller "${nameOf(node)}": its requests run once each, in order.`);
        }
        const inner = this.scopeOf(node.children, scope, 'controller');
        // A script of a controller runs before each request in it: the controller becomes a folder that has it.
        const script = joinScripts(this.preProcessors(node.children, `folder "${nameOf(node)}"`));
        const outer = this.target;
        if (script) {
          const folder = { kind: 'folder' as const, name: nameOf(node), script, children: [] };
          outer.push(folder);
          this.target = folder.children;
        }
        this.walk(node.children, inner);
        this.target = outer;
      } else if (/^(?:JSR223|BeanShell)(?:PostProcessor|Assertion|Listener)$/.test(element.name)) {
        this.notices.add(`${nameOf(node)} (${element.name}) was not converted: it runs after the response, where the app has checks and value saves instead of scripts.`);
      } else if (!PRE_PROCESSORS.has(element.name) && /Sampler$|^JSR223|^BeanShell|^JDBC/.test(element.name) && !element.name.startsWith('HTTP')) {
        this.notices.add(`${nameOf(node)} (${element.name}) was skipped: only HTTP requests are converted.`);
      }
    }
  }

  sampler(node: TreeNode, scope: Scope) {
    const element = node.element;
    const notices = this.notices;
    const pick = (name: string) => prop(element, `HTTPSampler.${name}`).trim();
    const methodText = (pick('method') || 'GET').toUpperCase();
    const method = HTTP_METHODS.find((item) => item === methodText) ?? 'GET';
    if (method !== methodText) notices.add(`"${nameOf(node)}" uses ${methodText}; it was imported as GET.`);

    // The address: the request's own parts over the defaults ("path" may be a whole URL).
    const path = this.text(pick('path')) || scope.defaults.path;
    let url: string;
    if (/^https?:\/\//i.test(path)) {
      url = path;
    } else {
      const protocol = (pick('protocol') || scope.defaults.protocol || 'http').toLowerCase();
      const domain = this.text(pick('domain')) || scope.defaults.domain;
      const port = pick('port') || scope.defaults.port;
      const standard = (protocol === 'http' && port === '80') || (protocol === 'https' && port === '443');
      url = `${protocol}://${domain}${port && !standard ? `:${port}` : ''}${path && !path.startsWith('/') ? '/' : ''}${path}`;
    }

    const headers = mergeHeaders(scope.headers, node.children.filter(enabled).flatMap((child) => (child.element.name === 'HeaderManager' ? this.headersOf(child.element) : [])));
    const argumentsList = collectionProp(elementProp(element, 'HTTPsampler.Arguments'), 'Arguments.arguments');
    const request: Record<string, unknown> = { method, url, headers, params: paramsFromUrl(url, []), form: [], bodyMode: 'none', body: '' };
    const files = collectionProp(elementProp(element, 'HTTPsampler.Files'), 'HTTPFileArgs.files').flatMap((file) => {
      const path = this.text(prop(file, 'File.path')).trim();
      return path ? [{ path, name: this.text(prop(file, 'File.paramname')).trim(), contentType: this.text(prop(file, 'File.mimetype')).trim() }] : [];
    });
    const takesBody = method === 'POST' || method === 'PUT' || method === 'PATCH';
    // JMeter also sends the values as they are when none of them has a name.
    const raw = prop(element, 'HTTPSampler.postBodyRaw') === 'true' || (takesBody && argumentsList.length > 0 && argumentsList.every((argument) => !prop(argument, 'Argument.name')));
    if (raw) {
      const body = this.text(argumentsList.map((argument) => prop(argument, 'Argument.value')).join(''));
      request.body = body;
      request.bodyMode = /^\s*[[{]/.test(body) ? 'json' : 'text';
    } else {
      const contentType = headers.find((header) => header.name.toLowerCase() === 'content-type')?.value.toLowerCase() ?? '';
      const marked = prop(element, 'HTTPSampler.DO_MULTIPART_POST') === 'true';
      const namedFiles = files.filter((file) => file.name);
      // A header that says urlencoded wins over the multipart box: a body that contradicts its Content-Type is rejected.
      const multipart = takesBody && (namedFiles.length > 0 || (marked && !contentType.startsWith('application/x-www-form-urlencoded')));
      const rows = argumentsList.flatMap((argument) => {
        const name = this.text(prop(argument, 'Argument.name'));
        if (!name) return [];
        const value = prop(argument, 'Argument.value');
        // Without "URL Encode?" the value is already encoded (multipart values never are).
        const encoded = !multipart && prop(argument, 'HTTPArgument.always_encode') !== 'true';
        return [{ id: newId(), name, value: this.text(encoded ? decodeFormValue(value) : value), enabled: true }];
      });
      if (multipart) {
        request.bodyMode = 'multipart';
        request.multipart = [
          ...rows.map((row) => ({ ...row, kind: 'text', file: null })),
          ...namedFiles.map((file) => ({
            id: newId(),
            name: file.name,
            value: '',
            enabled: true,
            kind: 'file',
            file: { fileName: file.path.split(/[\\/]/).pop() ?? file.path, size: 0, contentType: file.contentType, path: file.path },
          })),
        ];
        if (!namedFiles.length) {
          notices.add(`"${nameOf(node)}" is sent as multipart, as the test plan says. If the server answers 400 or 415, change its body to Form (urlencoded).`);
        }
      } else if (takesBody && rows.length) {
        request.bodyMode = 'form';
        request.form = rows;
        if (marked) notices.add(`"${nameOf(node)}" was imported as a urlencoded form: its Content-Type header says so, although the plan also marks it as multipart.`);
      } else {
        // The URL holds the parameters that are sent; the table mirrors it.
        const params = [...paramsFromUrl(url, []), ...rows];
        request.url = urlWithParams(url, params);
        request.params = params;
      }
    }
    if (files.length) {
      notices.add(
        !raw && takesBody && files.every((file) => file.name)
          ? `"${nameOf(node)}" uploads files: check that their paths exist on this computer.`
          : `"${nameOf(node)}" uploads files: choose them again in the request's body.`,
      );
    }
    const connectTimeout = number(pick('connect_timeout'), 0);
    const responseTimeout = number(pick('response_timeout'), 0);
    if (connectTimeout || responseTimeout) request.options = { timeoutSeconds: Math.max(1, Math.ceil((connectTimeout + responseTimeout) / 1000)) };
    if (pick('follow_redirects') === 'false' || prop(element, 'HTTPSampler.follow_redirects') === 'false') {
      request.options = { ...(request.options as object), followRedirects: false };
    }

    const tests: TestRow[] = [];
    const extracts: ExtractRow[] = [];
    let pause: number | null = null;
    for (const child of [...scope.after, ...node.children.filter(enabled)]) {
      const item = child.element;
      if (item.name === 'ResponseAssertion') tests.push(...this.responseAssertion(child));
      else if (item.name === 'DurationAssertion') tests.push(test('time', 'lessThan', String(number(prop(item, 'DurationAssertion.duration'), 0))));
      else if (item.name === 'JSONPathAssertion') tests.push(this.jsonAssertion(item));
      else if (item.name === 'JSONPostProcessor') extracts.push(...this.jsonExtractor(item));
      else if (TIMERS.has(item.name)) {
        const range = timerRange(item);
        pause = Math.round((range.minMs + range.maxMs) / 2);
      } else if (item.name === 'RegexExtractor' || item.name === 'BoundaryExtractor') {
        extracts.push(...this.patternExtractor(child));
      } else if (item.name === 'CSVDataSet') {
        this.dataSet(child);
      } else if (item.name === 'XPathExtractor' || item.name === 'XPath2Extractor' || item.name === 'HtmlExtractor') {
        notices.add(`${item.name.replace(/([a-z])([A-Z])/g, '$1 $2')} "${nameOf(child)}" was not converted: add a value save on the step (JSON path, header or body).`);
      } else if (PRE_PROCESSORS.has(item.name)) {
        // Converted below.
      } else if (item.name.startsWith('JSR223') || item.name.startsWith('BeanShell')) {
        notices.add(`Script "${nameOf(child)}" was not converted: it runs after the response, where the app has checks and value saves instead of scripts.`);
      } else if (item.name !== 'HeaderManager' && /Assertion$/.test(item.name)) {
        notices.add(`${nameOf(child)} (${item.name}) was not converted.`);
      }
    }
    // A timer of the request pauses before it.
    if (pause !== null && pause > 0) this.steps.push({ kind: 'delay', ms: Math.min(60_000, pause) });
    const script = joinScripts(this.preProcessors(node.children, `request "${nameOf(node)}"`));
    if (script) request.preRequestScript = script;
    const item: HttpImportItem = { kind: 'request', name: nameOf(node), request };
    this.target.push(item);
    this.requests.push(item);
    this.steps.push({ kind: 'request', index: this.requests.length - 1, tests, extracts });
  }

  responseAssertion(node: TreeNode): TestRow[] {
    const element = node.element;
    const field = prop(element, 'Assertion.test_field');
    const type = number(prop(element, 'Assertion.test_type'), 2);
    const not = (type & 4) !== 0;
    if (type & 32) this.notices.add(`Response Assertion "${nameOf(node)}" uses OR: each pattern became a check of its own.`);
    const source: ValueSource | null =
      field === 'Assertion.response_code' ? 'status' : field === 'Assertion.response_data' || field === 'Assertion.response_data_as_document' || field === '' ? 'body' : null;
    if (!source) {
      this.notices.add(`Response Assertion "${nameOf(node)}" checks ${field.replace('Assertion.', '').replace(/_/g, ' ')}: not converted.`);
      return [];
    }
    const patterns = collectionProp(element, 'Asserion.test_strings').concat(collectionProp(element, 'Assertion.test_strings'));
    return patterns.flatMap((pattern) => {
      const expected = this.text(pattern.text);
      if (!expected) return [];
      if (source === 'status') return [test('status', not ? 'notEquals' : 'equals', expected)];
      try {
        regexOf(expected);
      } catch {
        this.notices.add(`Response Assertion "${nameOf(node)}": the pattern ${expected} is not valid in JavaScript; correct its check.`);
      }
      if (type & 1) {
        if (not) this.notices.add(`Response Assertion "${nameOf(node)}": "not matches" became "does not contain".`);
        return [not ? test('body', 'notContains', expected) : test('body', 'matches', wholeMatch(expected))];
      }
      if (type & 8) return [not ? test('body', 'notEquals', expected) : test('body', 'equals', expected)];
      if (type & 16) return [test('body', not ? 'notContains' : 'contains', expected)];
      // Contains (2) is a regular expression search in JMeter.
      return [not ? test('body', 'notContains', expected) : test('body', 'matches', expected)];
    });
  }

  jsonAssertion(element: XmlElement): TestRow {
    const path = jsonPath(prop(element, 'JSON_PATH'));
    const invert = prop(element, 'INVERT') === 'true';
    if (prop(element, 'JSONVALIDATION') === 'true') {
      const expected = this.text(prop(element, 'EXPECTED_VALUE'));
      return test('json', invert ? 'notEquals' : prop(element, 'ISREGEX') === 'true' ? 'matches' : 'equals', expected, path);
    }
    return test('json', invert ? 'notExists' : 'exists', '', path);
  }

  /** A regular expression or boundary extractor. */
  patternExtractor(node: TreeNode): ExtractRow[] {
    const element = node.element;
    const kind = element.name;
    const text = (name: string) => prop(element, `${kind}.${name}`);
    const title = `${kind === 'RegexExtractor' ? 'Regular expression' : 'Boundary'} extractor "${nameOf(node)}"`;
    const skip = (reason: string) => {
      this.notices.add(`${title} was not converted: ${reason}`);
      return [];
    };
    const variable = text('refname').trim();
    if (!variable) return skip('it has no variable name.');
    const field = text('useHeaders').trim();
    const source = ({ '': 'body', false: 'body', unescaped: 'body', as_document: 'body', true: 'header', code: 'status' } as const)[field];
    if (!source) return skip(`it reads the ${field === 'URL' ? 'URL' : field.replace(/_/g, ' ')}, not the response.`);
    if (field === 'unescaped') this.notices.add(`${title} reads the body with its HTML entities decoded in JMeter; here it reads the body as it was received.`);
    if (field === 'as_document') this.notices.add(`${title} reads documents such as PDF as text in JMeter; here it only reads text responses.`);
    const matchText = text('match_number').trim();
    const match = number(matchText, matchText ? 1 : 0);
    if (match < 0) return skip(`it saves every match (${variable}_1, ${variable}_2, …); a value save keeps one.`);
    if (match === 0) this.notices.add(`${title} takes a random match in JMeter; here it takes the first one.`);
    const found = extractorPattern(
      kind === 'RegexExtractor' ? { regex: this.text(text('regex')), template: text('template') } : { left: this.text(text('lboundary')), right: this.text(text('rboundary')) },
      Math.max(1, Math.round(match)),
    );
    if ('problem' in found) return skip(found.problem);
    const fallback = text('default');
    if (fallback) this.notices.add(`${title} sets ${variable} to "${fallback}" when nothing matches; here the variable is left as it was.`);
    return [{ id: newId(), enabled: true, variable, source, path: '', pattern: found.pattern, scope: 'environment' }];
  }

  jsonExtractor(element: XmlElement): ExtractRow[] {
    const names = prop(element, 'JSONPostProcessor.referenceNames').split(';');
    const paths = prop(element, 'JSONPostProcessor.jsonPathExprs').split(';');
    return names.flatMap((name, index) =>
      name.trim() && paths[index]?.trim() ? [{ id: newId(), enabled: true, variable: name.trim(), source: 'json' as const, path: jsonPath(paths[index]), pattern: '', scope: 'environment' as const }] : [],
    );
  }
}

/** A pattern that must match all of the text; flags stay at its start. */
const wholeMatch = (pattern: string) => pattern.replace(/^(\(\?[ims]+\))?([\s\S]*)$/, '$1^(?:$2)$');

/** The text of a form value that is already URL encoded (kept as it is when it is not valid). */
function decodeFormValue(value: string): string {
  try {
    return decodeURIComponent(value.replace(/\+/g, ' '));
  } catch {
    return value;
  }
}

/** Headers of a deeper level win over those above with the same name. */
function mergeHeaders(above: KeyValue[], own: KeyValue[]): KeyValue[] {
  const names = new Set(own.map((header) => header.name.toLowerCase()));
  return [...above.filter((header) => !names.has(header.name.toLowerCase())).map((header) => ({ ...header, id: newId() })), ...own];
}

/** Users and duration of a thread group. */
function profileOf(group: XmlElement, notices: Set<string>, name: string): LoadProfile {
  const users = Math.min(MAX_USERS, Math.max(1, Math.round(number(prop(group, 'ThreadGroup.num_threads'), 1))));
  if (number(prop(group, 'ThreadGroup.num_threads'), 1) > MAX_USERS) notices.add(`"${name}" has more than ${MAX_USERS} threads: it was limited to ${MAX_USERS} users.`);
  const ramp = Math.max(0, Math.round(number(prop(group, 'ThreadGroup.ramp_time'), 0)));
  const scheduled = prop(group, 'ThreadGroup.scheduler') === 'true' && number(prop(group, 'ThreadGroup.duration'), 0) > 0;
  let seconds = scheduled ? Math.round(number(prop(group, 'ThreadGroup.duration'), 60)) : 0;
  if (!scheduled) {
    const loops = number(prop(elementProp(group, 'ThreadGroup.main_controller') ?? group, 'LoopController.loops'), 1);
    seconds = Math.max(60, ramp + 30);
    notices.add(
      loops < 0
        ? `"${name}" loops forever: the load test runs for ${seconds} seconds; change the duration as needed.`
        : `"${name}" runs ${loops} ${loops === 1 ? 'loop' : 'loops'}: load tests run for a time instead (${seconds} seconds); change it as needed.`,
    );
  }
  seconds = Math.min(MAX_SECONDS, Math.max(1, seconds));
  if (ramp > 0 && ramp < seconds) {
    return { kind: 'ramping', startUsers: 0, stages: [{ seconds: ramp, users }, { seconds: seconds - ramp, users }] };
  }
  return { kind: 'constant', users, seconds };
}

const THREAD_GROUPS = new Set(['ThreadGroup', 'SetupThreadGroup', 'PostThreadGroup', 'kg.apc.jmeter.threads.UltimateThreadGroup', 'com.blazemeter.jmeter.threads.concurrency.ConcurrencyThreadGroup', 'com.blazemeter.jmeter.threads.arrivals.ArrivalsThreadGroup']);

/** Converts one thread group, with the config elements and scripts of the plan that apply to it. */
function convertGroup(plan: TreeNode, planName: string, group: TreeNode, name: string): JMeterImport {
  const converter = new Converter();
  converter.readVariables(elementProp(plan.element, 'TestPlan.user_defined_variables'));
  const planScope = converter.scopeOf(plan.children, { defaults: { protocol: '', domain: '', port: '', path: '' }, headers: [], after: [] }, 'plan');
  const groupScope = converter.scopeOf(group.children, planScope, 'group');
  const script = joinScripts([...converter.preProcessors(plan.children, 'collection'), ...converter.preProcessors(group.children, 'collection')]);
  converter.walk(group.children, groupScope);
  if (!converter.requests.length) throw new Error('It has no enabled HTTP request.');
  if (converter.functions.size) {
    converter.notices.add(`These JMeter functions are not evaluated: ${[...converter.functions].sort().join(', ')}. Replace them with variables or a pre-request script.`);
  }
  for (const item of converter.scripts) {
    if (item.problem !== null) converter.notices.add(`Script "${item.name}" could not be converted (${item.problem}). It was kept as comments in the pre-request script of the ${item.place}: variables it sets stay empty until you rewrite it.`);
  }

  const profile = profileOf(group.element, converter.notices, nameOf(group));
  const think = converter.thinkTime ?? { minMs: 0, maxMs: 0 };
  return {
    name,
    planName,
    items: converter.items,
    script,
    requests: converter.requests,
    scripts: converter.scripts,
    steps: converter.steps,
    variables: converter.variables,
    dataSets: converter.dataSets,
    config: {
      ...DEFAULT_LOAD_CONFIG,
      profile,
      thinkTime: { minMs: clampMs(think.minMs), maxMs: clampMs(Math.max(think.minMs, think.maxMs)) },
      thresholds: [],
    },
    notices: [...converter.notices],
  };
}

/** Converts a JMeter test plan; throws when the file is not one or has nothing to import. */
export function convertJMeter(source: string): JMeterPlan {
  const document = parseXml(source);
  const planRoot = document.children.find((child) => child.name === 'jmeterTestPlan');
  const topTree = planRoot?.children.find((child) => child.name === 'hashTree');
  if (!planRoot || !topTree) throw new Error('This is not a JMeter test plan (.jmx).');
  const [plan] = readTree(topTree);
  if (!plan || plan.element.name !== 'TestPlan') throw new Error('The test plan is empty.');
  const planName = nameOf(plan) === 'TestPlan' ? 'JMeter test plan' : nameOf(plan);

  const nodes = plan.children.filter((node) => THREAD_GROUPS.has(node.element.name));
  if (!nodes.length) throw new Error('The test plan has no Thread Group.');
  const names = new Map<string, number>();
  const groups = nodes.map((node): JMeterGroup => {
    const count = (names.get(nameOf(node)) ?? 0) + 1;
    names.set(nameOf(node), count);
    const name = count > 1 ? `${nameOf(node)} (${count})` : nameOf(node);
    const group = { name, enabled: enabled(node) };
    if (node.element.name !== 'ThreadGroup') {
      return { ...group, imported: null, problem: `It is a ${node.element.name.split('.').pop()}: only standard Thread Groups are converted.` };
    }
    try {
      return { ...group, imported: convertGroup(plan, planName, node, nodes.length === 1 ? planName : name), problem: null };
    } catch (error) {
      return { ...group, imported: null, problem: error instanceof Error ? error.message : String(error) };
    }
  });
  if (!groups.some((group) => group.imported)) {
    throw new Error(`Nothing can be imported. ${groups.map((group) => `"${group.name}": ${group.problem}`).join(' ')}`);
  }
  return { name: planName, groups };
}

/** Ids of a new collection's requests in the order of `requests`: depth first, as they were imported. */
export function importedRequestIds(nodes: HttpCollectionNode[], collectionId: string): string[] {
  const under = (parentId: string | null): string[] =>
    nodes
      .filter((node) => node.collectionId === collectionId && node.parentId === parentId)
      .sort((a, b) => a.position - b.position)
      .flatMap((node) => (node.kind === 'folder' ? under(node.id) : [node.id]));
  return under(null);
}

/** The collection of an import. */
export const jmeterCollection = (imported: JMeterImport): ImportHttpCollectionPayload => ({
  name: imported.name,
  items: imported.items,
  script: imported.script,
  variables: moveToCollection(imported.variables).collection,
});

/** The scenario of an import, once its requests are saved (`nodeIds` in the order of `requests`), with the rows of its data sets. */
export function jmeterScenario(imported: JMeterImport, nodeIds: string[], data: ScenarioData | null = null): ScenarioDefinition {
  const steps: ScenarioStep[] = imported.steps.flatMap((step): ScenarioStep[] => {
    if (step.kind === 'delay') return [delayStep(step.ms)];
    const nodeId = nodeIds[step.index];
    return nodeId ? [requestStep(nodeId, { tests: step.tests, extracts: step.extracts })] : [];
  });
  return {
    description: `Imported from the JMeter test plan "${imported.planName}"${imported.name === imported.planName ? '' : `, thread group "${imported.name}"`}.`,
    // The others are read from the collection.
    variables: moveToCollection(imported.variables).scenario,
    steps,
    iterations: 1,
    delayMs: 0,
    stopOnFailure: false,
    environment: 'none',
    data,
  };
}
