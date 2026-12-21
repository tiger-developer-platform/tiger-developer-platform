import { createExtracts, createTests, describeTest, parseJsonPath, UNARY_OPERATORS, type ExtractRow, type TestRow, type ValueSource } from '@tiger-developer-platform/http-engine/tests';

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
      value = valueExpression(row.source, row.path);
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

/**
 * Reads a Postman item's events: its pre-request script, the check rows this
 * app wrote, and whether there are other test scripts (which are left out).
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
      if (event.disabled !== true) preRequest.push(exec.join('\n'));
      continue;
    }
    const marker =
      event.listen === 'test' ? exec.find((line) => line.startsWith(MARKER) || line.startsWith(LEGACY_MARKER)) : undefined;
    if (!marker) {
      otherScripts = true;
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
