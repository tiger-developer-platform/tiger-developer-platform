import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { convertScript, joinScripts } from './jmeter-script.ts';
import { runScripts, scriptVariables, type ScriptState } from './script.ts';

const convert = (script: string, language = 'groovy', file = '') => convertScript({ name: 'Setup', language, script, file });

const initial = (variables: Record<string, string>, body = ''): ScriptState => ({
  variables: { environment: variables, collection: {} },
  locals: {},
  request: { method: 'POST', url: 'http://x.test', headers: [{ key: 'X-Old', value: '1' }], body: { mode: 'raw', raw: body } },
  scopes: { environment: true, collection: true },
  environmentName: null,
  requestName: 'Send',
  iteration: 1,
});

/** Converts a script, runs it in the app's script engine and returns what it left. */
async function run(script: string, { variables = {}, body = '', language = 'groovy' }: { variables?: Record<string, string>; body?: string; language?: string } = {}) {
  const converted = convert(script, language);
  assert.equal(converted.problem, null, `${converted.problem}\n${script}`);
  const code = joinScripts([{ name: 'Setup', converted }]);
  const outcome = await runScripts([{ source: 'Collection', code }], initial(variables, body), { send: () => Promise.reject(new Error('no network')) });
  assert.equal(outcome.error, null, `${outcome.error}\n${code}`);
  return { variables: scriptVariables(outcome.state), environment: outcome.changes.environment, request: outcome.state.request, logs: outcome.logs.map((log) => log.text), code };
}

const problem = (script: string, language?: string) => convert(script, language).problem ?? 'converted';

describe('JMeter scripts', () => {
  it('sets variables with ids, random values and dates', async () => {
    const { variables, environment } = await run(`
      import java.text.SimpleDateFormat
      import java.time.*
      import java.time.format.DateTimeFormatter
      import org.apache.commons.lang3.RandomStringUtils

      // One id for each request
      def id = UUID.randomUUID().toString()
      vars.put("transactionId", id)
      vars.put('short', id.replace("-", "").substring(0, 8).toUpperCase())
      vars.put("again", "\${id}")
      vars.put("date", new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss").format(new Date()))
      vars.put("tomorrow", LocalDate.now().plusDays(1).format(DateTimeFormatter.ofPattern("dd.MM.yyyy")))
      vars.put("today", LocalDate.now().toString())
      vars.put("at", System.currentTimeMillis().toString())
      vars.put("phone", "5" + RandomStringUtils.randomNumeric(9))
      int n = new Random().nextInt(900) + 100
      vars.put("n", n.toString())
      vars.put("padded", String.format("%05d-%s", 42, "x"))
    `);
    assert.match(variables.transactionId, /^[0-9a-f-]{36}$/);
    assert.equal(variables.again, variables.transactionId);
    assert.equal(variables.short, variables.transactionId.replaceAll('-', '').slice(0, 8).toUpperCase());
    assert.match(variables.date, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d$/);
    const pad = (value: number) => String(value).padStart(2, '0');
    const now = new Date();
    assert.equal(variables.today, `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`);
    const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    assert.equal(variables.tomorrow, `${pad(next.getDate())}.${pad(next.getMonth() + 1)}.${next.getFullYear()}`);
    assert.match(variables.at, /^\d{13}$/);
    assert.match(variables.phone, /^5\d{9}$/);
    assert.ok(Number(variables.n) >= 100 && Number(variables.n) < 1000);
    assert.equal(variables.padded, '00042-x');
    // Kept for the requests after this one.
    assert.equal(environment.transactionId, variables.transactionId);
  });

  it('converts functions, arrays, loops and arithmetic', async () => {
    const { variables } = await run(`
      def createTckn() {
        Random random = new Random()
        int[] digits = new int[11]
        digits[0] = random.nextInt(9) + 1
        for (int i = 1; i < 9; i++) {
          digits[i] = random.nextInt(10)
        }
        int odd = digits[0] + digits[2] + digits[4] + digits[6] + digits[8]
        int even = digits[1] + digits[3] + digits[5] + digits[7]
        digits[9] = ((odd * 7) - even) % 10
        if (digits[9] < 0) digits[9] += 10
        digits[10] = (odd + even + digits[9]) % 10
        StringBuilder text = new StringBuilder()
        for (int digit : digits) {
          text.append(digit)
        }
        return text.toString()
      }
      vars.put("tckn", createTckn())
      def total = 0
      (1..4).each { total += it }
      3.times { total = total + it }
      vars.put("total", "" + total)
      vars.put("half", (7 / 2).intValue() as String)
    `);
    assert.match(variables.tckn, /^[1-9]\d{10}$/);
    const digits = [...variables.tckn].map(Number);
    assert.equal(digits.slice(0, 10).reduce((sum, digit) => sum + digit, 0) % 10, digits[10]);
    assert.equal(variables.total, '13');
    assert.equal(variables.half, '3');
  });

  it('reads and writes the body and headers', async () => {
    const { request, variables } = await run(
      `
      import groovy.json.JsonSlurper
      import groovy.json.JsonOutput
      import org.apache.jmeter.protocol.http.control.Header
      def body = new JsonSlurper().parseText(sampler.getArguments().getArgument(0).getValue())
      body.customer.name = null
      body.items << [id: 2, "full name": "b"]
      body.remove("extra")
      vars.put("first", body.items[0].id.toString())
      def names = body.items.findAll { it.id > 1 }.collect { it["full name"] }.join(",")
      vars.put("names", names)
      sampler.getArguments().removeAllArguments()
      sampler.addNonEncodedArgument("", JsonOutput.toJson(body), "")
      sampler.setPostBodyRaw(true)
      sampler.getHeaderManager().removeHeaderNamed("X-Old")
      sampler.getHeaderManager().add(new Header("X-Auth", "Basic " + "kullanıcı:ş".bytes.encodeBase64().toString()))
    `.replace('"kullanıcı:ş".bytes', '"kullanıcı:ş".getBytes("UTF-8")').replace('body.items <<', 'def items = body.items\n      items.add(').replace('"b"]', '"b"])'),
      { variables: { who: 'ada' }, body: '{"customer":{"name":"{{who}}"},"items":[{"id":1}],"extra":1}' },
    );
    assert.deepEqual(JSON.parse(request.body!.raw), { customer: { name: null }, items: [{ id: 1 }, { id: 2, 'full name': 'b' }] });
    assert.deepEqual([variables.first, variables.names], ['1', 'b']);
    assert.deepEqual(request.headers, [{ key: 'X-Auth', value: `Basic ${Buffer.from('kullanıcı:ş').toString('base64')}` }]);
  });

  it('keeps conditions, defaults and errors as in Groovy', async () => {
    const { variables, logs } = await run(
      `
      def count = (vars.get("count") ?: "0").toInteger() + 1
      vars.put("count", count.toString())
      if (vars.get("missing") == null && !vars.get("empty")) { vars.put("state", "none") } else { vars.put("state", "some") }
      def list = []
      vars.put("list", list ? "full" : "empty")
      try {
        Integer.parseInt("abc")
        vars.put("caught", "no")
      } catch (Exception e) {
        vars.put("caught", "yes")
      }
      vars.put("jmeter", "\${host}/\${__Random(5,5)}")
      vars.put("single", 'a\${host}')
      String kind = count > 5 ? "big"
        : "small"
      vars.put("kind", kind)
      log.info("count is " + count)
      log.info("odd " + [1, 2])
      println "done"
    `,
      { variables: { count: '4', empty: '', host: 'shop' } },
    );
    assert.deepEqual(
      ['count', 'state', 'list', 'caught', 'jmeter', 'single', 'kind'].map((name) => variables[name]),
      ['5', 'none', 'empty', 'yes', 'shop/5', 'ashop', 'small'],
    );
    assert.deepEqual(logs, ['count is 5', 'done']);
  });

  it('follows Java for BeanShell and only fills in vars and log for JavaScript', async () => {
    const java = await run('int a = 7 / 2; String b = "v" + a; vars.put("b", b);', { language: 'beanshell' });
    assert.equal(java.variables.b, 'v3');
    const js = await run('var a = Number(vars.get("n")) + 1; vars.put("n", a); vars.put("h", "${host}"); log.info("ok");', { language: 'javascript', variables: { n: '1', host: 'h1' } });
    assert.deepEqual([js.variables.n, js.variables.h, js.logs[0]], ['2', 'h1', 'ok']);
  });

  it('formats dates as Java does', async () => {
    const { variables } = await run(`
      def day = LocalDate.of(2027, 1, 31)
      vars.put("month", day.plusMonths(1).toString())
      vars.put("year", day.minusYears(1).format(DateTimeFormatter.ofPattern("d/M/yy")))
      vars.put("days", (new Date(0L) + 2).getTime().toString())
    `);
    assert.deepEqual([variables.month, variables.year, variables.days], ['2027-02-28', '31/1/26', '172800000']);
  });

  it('does not convert what it cannot, and says why', async () => {
    assert.match(problem('def x = 1\nprops.put("a", "b")'), /^line 2: JMeter's "props"/);
    assert.match(problem('def c = Class.forName("x")'), /Class: "forName/);
    assert.match(problem('vars.put("a", foo)'), /"foo" is not known/);
    assert.match(problem('def m = "abc" =~ /b/'), /not supported/);
    assert.match(problem('vars.put("a", [1, 2].toString())'), /list written as text/);
    assert.match(problem('vars.put("d", new Date().format("EEE"))'), /letter "EEE"/);
    assert.match(problem('def md = java.security.MessageDigest.getInstance("MD5")'), /MessageDigest/);
    assert.match(problem('java.util.UUID.randomUUID()', 'javascript'), /java\./);
    assert.match(problem('puts 1', 'jruby'), /language "jruby"/);
    const converted = convert('def a = 1\nprops.put("x", "*/ `")');
    assert.ok(converted.code.split('\n').every((line) => line.startsWith('//')));
    assert.match(converted.code, /props\.put/);
    assert.match(convert('', 'groovy', 'C:\\s.groovy').problem!, /runs the file/);
  });

  it('runs several scripts of a level on their own', async () => {
    const parts = ['def a = "1"\nvars.put("a", a)\nreturn', 'def a = "2"\nvars.put("b", a)', 'props.get("x")'].map((script, index) => ({ name: `S${index}`, converted: convert(script) }));
    const outcome = await runScripts([{ source: 'Collection', code: joinScripts(parts) }], initial({}), { send: () => Promise.reject(new Error('no')) });
    assert.equal(outcome.error, null);
    assert.deepEqual(outcome.changes.environment, { a: '1', b: '2' });
  });
});
