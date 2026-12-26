import { createExtracts, createTests, describeTest, parseJsonPath, regexOf, UNARY_OPERATORS, type ExtractRow, type TestRow, type ValueSource } from '@tiger-developer-platform/http-engine/tests';

/**
 * Checks and variable saves as a Postman test script. The script runs in
 * Postman; the first line keeps the rows, so an import back into this app
 * restores them (Postman scripts are otherwise not run here).
 */
const MARKER = '// tiger-developer-platform:checks ';
/** Written before the app was renamed (Tiger Database Studio); still read. */
const LEGACY_MARKER = '// tiger-database-studio:checks ';

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** A JavaScript expression reading the value in Postman. */
function valueExpression(source: ValueSource, path: string): string {
  switch (source) {
    case 'status':
      return 'pm.response.code';
    case 'time':
      return 'pm.response.responseTime';
    case 'body':
      return 'pm.response.text()';
    case 'header':
      return `pm.response.headers.get(${JSON.stringify(path.trim())})`;
    case 'json': {
      let expression = 'pm.response.json()';
      for (const part of path.trim() ? parseJsonPath(path) : []) {
        expression += typeof part === 'number' ? (part < 0 ? `?.at(${part})` : `?.[${part}]`) : `?.[${JSON.stringify(part)}]`;
      }
      return expression;
    }
  }
}

/** The expected value as a literal: JSON values as they are, text as a string; {{variables}} resolved by Postman. */
function expectedLiteral(expected: string): string {
  // Filled in by Postman, then read as JSON when it is (as this app does).
  if (expected.includes('{{')) {
    return `((text) => { try { return JSON.parse(text); } catch { return text; } })(pm.variables.replaceIn(${JSON.stringify(expected)}))`;
  }
  const trimmed = expected.trim();
  try {
    if (trimmed) return JSON.stringify(JSON.parse(trimmed));
  } catch {
    // Text.
  }
  return JSON.stringify(expected);
}

function assertion(row: TestRow, value: string): string {
  const expected = expectedLiteral(row.expected);
  switch (row.operator) {
    case 'equals':
      return `pm.expect(${value}).to.eql(${expected})`;
    case 'notEquals':
      return `pm.expect(${value}).to.not.eql(${expected})`;
    case 'contains':
      return `pm.expect(${value}).to.include(${expected})`;
    case 'notContains':
      return `pm.expect(${value}).to.not.include(${expected})`;
    case 'exists':
      return `pm.expect(${value}).to.exist`;
    case 'notExists':
      return `pm.expect(${value}).to.not.exist`;
    case 'lessThan':
      return `pm.expect(Number(${value})).to.be.below(Number(${expected}))`;
    case 'greaterThan':
      return `pm.expect(Number(${value})).to.be.above(Number(${expected}))`;
    case 'matches':
      return `pm.expect(String(${value})).to.match(new RegExp(${JSON.stringify(row.expected)}))`;
  }
}

/** Lines of a Postman test script, or [] when the request has no checks or saves. */
export function toPostmanTestScript(tests: TestRow[], extracts: ExtractRow[]): string[] {
  if (tests.length === 0 && extracts.length === 0) return [];
  const lines = [`${MARKER}${JSON.stringify({ tests, extracts })}`];
  for (const row of tests.filter((item) => item.enabled)) {
    let value: string;
    try {
      value = valueExpression(row.source, row.path);
    } catch {
      continue;
    }
    const check = UNARY_OPERATORS.includes(row.operator) || row.expected !== '' || row.operator === 'equals' ? assertion(row, value) : null;
    if (check) lines.push(`pm.test(${JSON.stringify(describeTest(row))}, () => ${check});`);
  }
  for (const row of extracts.filter((item) => item.enabled && item.variable.trim())) {
    let value: string;
    try {
      value = row.source === 'header' && row.pattern && !row.path.trim() ? "pm.response.headers.all().map((header) => `${header.key}: ${header.value}`).join('\\n')" : valueExpression(row.source, row.path);
      if (row.pattern) {
        // Flags written at the start ("(?i)") are not JavaScript.
        const pattern = regexOf(row.pattern);
        const source = `new RegExp(pm.variables.replaceIn(${JSON.stringify(pattern.source)}), ${JSON.stringify(pattern.flags)})`;
        const target = row.scope === 'collection' ? 'pm.collectionVariables' : 'pm.environment';
        lines.push(`((value) => { const match = ${source}.exec(typeof value === 'string' ? value : JSON.stringify(value)); if (match) ${target}.set(${JSON.stringify(row.variable.trim())}, (match.length > 1 ? match[1] : match[0]) ?? ''); })(${value});`);
        continue;
      }
    } catch {
      continue;
    }
    const target = row.scope === 'collection' ? 'pm.collectionVariables' : 'pm.environment';
    lines.push(`${target}.set(${JSON.stringify(row.variable.trim())}, ((value) => typeof value === 'string' ? value : JSON.stringify(value))(${value}));`);
  }
  return lines;
}

/** A pre-request script as a Postman event. */
export const toPostmanPreRequestEvent = (script: string) => ({
  listen: 'prerequest',
  script: { type: 'text/javascript', exec: script.replace(/\r\n/g, '\n').split('\n') },
});

const JSON_BODY = String.raw`(?:pm\.response\.json\(\)|JSON\.parse\(\s*(?:responseBody|pm\.response\.text\(\))\s*\))`;
const MEMBERS = String.raw`(?:\??\.[A-Za-z_$][\w$]*|(?:\?\.)?\[\s*(?:-?\d+|'[^']*'|"[^"]*")\s*\])*`;
const DECLARATION = new RegExp(String.raw`\b(?:const|let|var)\s+(\w+)\s*=\s*${JSON_BODY}\s*(?:;|$)`, 'gm');
const SAVE = new RegExp(
  String.raw`\b(?:pm\.(environment|collectionVariables|globals)\.set|postman\.set(Environment|Global)Variable)\(\s*(['"])([^'"{}\r\n]+)\3\s*,\s*` +
    String.raw`(?:pm\.response\.headers\.get\(\s*(['"])([^'"]+)\5\s*\)|(${JSON_BODY}|\w+)(${MEMBERS}))\s*,?\s*\)\s*;?`,
  'g',
);

/**
 * The response values a Postman test script saves into variables, such as
 * pm.environment.set("token", pm.response.json().token), and whether the
 * script does anything else.
 */
export function readPostmanSaves(script: string): { extracts: ExtractRow[]; rest: boolean } {
  const code = script.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const bodies = new Set<string>();
  const extracts: Array<Partial<ExtractRow>> = [];
  const rest = code
    .replace(DECLARATION, (_match, name: string) => {
      bodies.add(name);
      return '';
    })
    .replace(SAVE, (match, scope: string | undefined, legacy: string | undefined, _quote, variable: string, _quote2, header: string | undefined, root: string | undefined, members: string | undefined) => {
      const target = { variable: variable.trim(), scope: scope === 'environment' || legacy === 'Environment' ? ('environment' as const) : ('collection' as const) };
      if (header !== undefined) {
        extracts.push({ ...target, source: 'header', path: header });
        return '';
      }
      if (!root || (/^\w+$/.test(root) && !bodies.has(root))) return match;
      extracts.push({ ...target, source: 'json', path: (members ?? '').replace(/\?\.(?=\[)|\?/g, '').replace(/^\./, '') });
      return '';
    });
  return { extracts: createExtracts(extracts), rest: rest.trim() !== '' };
}

/** pm.globals is not supported here: Postman's globals are imported into the collection. */
const withoutGlobals = (script: string) => script.replace(/\bpm\.globals\b/g, 'pm.collectionVariables');

/**
 * Reads a Postman item's events: its pre-request script, the check rows this
 * app wrote or the values a test script saves, and whether test scripts do
 * more than that (which is left out).
 */
export function readPostmanEvents(events: unknown): {
  preRequest: string;
  tests: TestRow[];
  extracts: ExtractRow[];
  otherScripts: boolean;
} {
  let tests: TestRow[] = [];
  let extracts: ExtractRow[] = [];
  let otherScripts = false;
  const preRequest: string[] = [];
  for (const event of Array.isArray(events) ? events.filter(isObject) : []) {
    const script = isObject(event.script) ? event.script : {};
    const exec = Array.isArray(script.exec) ? script.exec.filter((line): line is string => typeof line === 'string') : typeof script.exec === 'string' ? script.exec.split('\n') : [];
    if (exec.every((line) => !line.trim())) continue;
    if (event.listen === 'prerequest') {
      if (event.disabled !== true) preRequest.push(withoutGlobals(exec.join('\n')));
      continue;
    }
    const marker =
      event.listen === 'test' ? exec.find((line) => line.startsWith(MARKER) || line.startsWith(LEGACY_MARKER)) : undefined;
    if (!marker) {
      const saves = event.listen === 'test' && event.disabled !== true ? readPostmanSaves(exec.join('\n')) : { extracts: [], rest: true };
      extracts = [...extracts, ...saves.extracts];
      if (saves.rest) otherScripts = true;
      continue;
    }
    try {
      const saved = JSON.parse(marker.slice((marker.startsWith(MARKER) ? MARKER : LEGACY_MARKER).length)) as unknown;
      if (isObject(saved)) {
        tests = createTests(saved.tests);
        extracts = createExtracts(saved.extracts);
      }
    } catch {
      otherScripts = true;
    }
  }
  return { preRequest: preRequest.join('\n\n'), tests, extracts, otherScripts };
}
