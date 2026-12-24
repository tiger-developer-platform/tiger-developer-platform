import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createRequest, toSendRequest, variablesOf } from '@tiger-developer-platform/http-engine/request';

import { prepareImports } from './import-batch.ts';
import { parsePostman } from './postman.ts';
import { readPostmanSaves } from './postman-tests.ts';

const read = (value: unknown) => parsePostman(JSON.stringify(value));

const collection = read({
  info: { name: 'Shop' },
  // Older exports name variables by id.
  variable: [{ id: 'version', value: 2 }, { key: 'base', value: '{{host}}/v{{version}}' }],
  item: [
    {
      name: 'Users',
      variable: [{ key: 'page', value: '1' }],
      item: [
        {
          name: 'User',
          request: {
            url: { raw: '{{base}}/users/:id/orders/:order?page={{page}}&at=:id', variable: [{ key: 'id', value: '42' }, { key: 'order', value: '' }] },
            header: [{ key: 'Authorization', value: 'Bearer {{token}}' }, { key: 'X-Tenant', value: '{{tenant}}' }, { key: 'X-Id', value: '{{$randomUUID}}' }],
          },
        },
      ],
    },
    {
      name: 'Login',
      event: [{ listen: 'test', script: { exec: ['const data = pm.response.json();', 'pm.environment.set("token", data.access_token);'] } }],
      request: { method: 'POST', url: '{{base}}/login' },
    },
  ],
});
const environment = read({ name: 'Prod', _postman_variable_scope: 'environment', values: [{ key: 'host', value: 'https://shop.test' }] });
const globals = read({ _postman_variable_scope: 'globals', values: [{ key: 'tenant', value: 't1' }, { key: 'base', value: 'ignored' }] });

const loginOf = (batch: ReturnType<typeof prepareImports>) => {
  const imported = batch.imports.find((item) => item.kind === 'collection');
  assert.ok(imported?.kind === 'collection');
  return { imported, login: createRequest(imported.items[1].request), user: createRequest(imported.items[0].children?.[0].request) };
};

describe('prepareImports', () => {
  it('makes a collection work with its environment and globals', () => {
    const batch = prepareImports([collection, globals, environment], null);
    assert.deepEqual(batch.imports.map((item) => item.kind), ['environment', 'collection']);
    assert.equal(batch.selectEnvironment, true);
    const { imported, login, user } = loginOf(batch);
    assert.deepEqual(imported.variables.map((row) => [row.name, row.value]), [['version', '2'], ['base', '{{host}}/v{{version}}'], ['page', '1'], ['tenant', 't1']]);
    // The path variable without a value is left to fill in.
    assert.deepEqual(batch.missing, ['order']);
    assert.equal(login.extracts[0].scope, 'environment');
    const sent = toSendRequest(user, { ...variablesOf(imported), host: 'https://shop.test', order: '7' });
    assert.equal(sent.url, 'https://shop.test/v2/users/42/orders/7?page=1&at=:id');
    assert.equal(sent.headers[1].value, 't1');
    assert.match(sent.headers[2].value, /^[0-9a-f-]{36}$/);
  });

  it('names what the collection file alone lacks and saves values to the collection', () => {
    const batch = prepareImports([collection], null);
    assert.deepEqual(batch.missing, ['host', 'order', 'tenant']);
    assert.equal(loginOf(batch).login.extracts[0].scope, 'collection');
    assert.deepEqual(prepareImports([collection], { host: 'x', order: '1', tenant: 't' }).missing, []);
  });

  it('imports globals alone as an environment', () => {
    const batch = prepareImports([globals], null);
    assert.deepEqual([batch.imports[0].kind, batch.selectEnvironment], ['environment', false]);
  });
});

describe('readPostmanSaves', () => {
  it('reads the usual ways to save a response value', () => {
    const { extracts, rest } = readPostmanSaves(`
      // Keep the token
      var json = JSON.parse(responseBody);
      postman.setEnvironmentVariable("a", json.data.items[0].id);
      pm.collectionVariables.set('b', pm.response.json()["user-id"]);
      pm.globals.set("c", pm.response.headers.get("X-Trace"));
      pm.environment.set("d", json?.user?.name);`);
    assert.equal(rest, false);
    assert.deepEqual(
      extracts.map((row) => [row.variable, row.scope, row.source, row.path]),
      [['a', 'environment', 'json', 'data.items[0].id'], ['b', 'collection', 'json', '["user-id"]'], ['c', 'collection', 'header', 'X-Trace'], ['d', 'environment', 'json', 'user.name']],
    );
  });

  it('leaves out what it does not understand', () => {
    const { extracts, rest } = readPostmanSaves('pm.environment.set("a", compute(x)); pm.environment.set("b", other.token); pm.test("ok", () => {});');
    assert.deepEqual(extracts, []);
    assert.equal(rest, true);
  });
});
