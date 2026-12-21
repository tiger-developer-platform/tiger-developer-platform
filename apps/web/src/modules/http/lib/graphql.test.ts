import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { HttpCollection, HttpCollectionNode } from '@tiger-developer-platform/contracts';

import { parseCurl } from './curl.ts';
import { fieldSnippet, graphqlBody, graphqlFromBody, graphqlVariablesProblem, operationName, parseSchema } from '@tiger-developer-platform/http-engine/graphql';
import { parsePostman } from './postman.ts';
import { exportPostmanCollection } from './postman-export.ts';
import { createRequest, toCurl, toSendRequest, unresolvedVariables } from '@tiger-developer-platform/http-engine/request';

const query = 'query User($id: ID!) {\n  user(id: $id) { name }\n}';

describe('GraphQL requests', () => {
  it('send query and variables as JSON, with {{variables}} filled in', () => {
    const draft = createRequest({
      method: 'POST',
      url: '{{base}}/graphql',
      bodyMode: 'graphql',
      graphql: { query, variables: '{ "id": "{{userId}}" }' },
    });
    assert.deepEqual(unresolvedVariables(draft, {}), ['base', 'userId']);
    const sent = toSendRequest(draft, { base: 'https://api.test', userId: '7' });
    assert.deepEqual(JSON.parse(sent.body ?? ''), { query, variables: { id: '7' } });
    assert.deepEqual(sent.headers, [{ name: 'Content-Type', value: 'application/json' }]);
    assert.match(toCurl(draft, { base: 'https://api.test', userId: '7' }), /--data-raw '\{"query":"query User/);
    assert.equal(graphqlBody({ query: '{ a }', variables: '' }), '{"query":"{ a }"}');
  });

  it('check variables and find the operation name', () => {
    assert.equal(graphqlVariablesProblem(''), null);
    assert.equal(graphqlVariablesProblem('{"a":1}'), null);
    assert.match(graphqlVariablesProblem('[1]') ?? '', /must be a JSON object/);
    assert.match(graphqlVariablesProblem('{a:1}') ?? '', /not valid JSON/);
    assert.equal(operationName(query), 'User');
    assert.equal(operationName('# query Old\n{ me { id } }'), null);
    assert.equal(operationName('mutation\n  Save { save }'), 'Save');
  });

  it('are recognized in cURL commands and JSON bodies', () => {
    const { request } = parseCurl(`curl https://api.test/graphql -H 'Content-Type: application/json' --data '{"query":"{ me { id } }","variables":{"a":1}}'`);
    assert.equal(request.bodyMode, 'graphql');
    assert.deepEqual(request.graphql, { query: '{ me { id } }', variables: '{\n  "a": 1\n}' });
    assert.deepEqual(request.headers, []);
    assert.equal(graphqlFromBody('{"query":"{ a }","extra":1}'), null);
    assert.equal(parseCurl(`curl https://api.test -d '{"name":"x"}'`).request.bodyMode, 'json');
  });

  it('round-trip through Postman', () => {
    const collection: HttpCollection = { id: 'c1', name: 'API', variables: [], auth: null, script: '', createdAt: '', updatedAt: '' } as unknown as HttpCollection;
    const node = {
      id: 'r1',
      collectionId: 'c1',
      parentId: null,
      kind: 'request',
      name: 'User',
      position: 0,
      auth: null,
      script: '',
      updatedAt: '',
      request: createRequest({ method: 'POST', url: 'https://api.test/graphql', bodyMode: 'graphql', graphql: { query, variables: '{"id":1}' } }),
    } as unknown as HttpCollectionNode;
    const exported = JSON.parse(exportPostmanCollection(collection, [node], { includeSecrets: false }).json);
    assert.deepEqual(exported.item[0].request.body, { mode: 'graphql', graphql: { query, variables: '{"id":1}' } });
    const back = parsePostman(JSON.stringify(exported));
    assert.equal(back.kind, 'collection');
    if (back.kind !== 'collection') return;
    const request = createRequest(back.items[0].request);
    assert.equal(request.bodyMode, 'graphql');
    assert.deepEqual(request.graphql, { query, variables: '{"id":1}' });
  });
});

describe('GraphQL schema', () => {
  const ref = (kind: string, name: string | null, ofType: unknown = null) => ({ kind, name, ofType });
  const schema = parseSchema(
    JSON.stringify({
      data: {
        __schema: {
          queryType: { name: 'Query' },
          mutationType: null,
          subscriptionType: null,
          types: [
            {
              kind: 'OBJECT',
              name: 'Query',
              fields: [
                {
                  name: 'user',
                  description: 'One user',
                  isDeprecated: false,
                  args: [
                    { name: 'id', type: ref('NON_NULL', null, ref('SCALAR', 'ID')), defaultValue: null },
                    { name: 'locale', type: ref('NON_NULL', null, ref('SCALAR', 'String')), defaultValue: '"en"' },
                  ],
                  type: ref('OBJECT', 'User'),
                },
                { name: 'users', isDeprecated: false, args: [], type: ref('NON_NULL', null, ref('LIST', null, ref('NON_NULL', null, ref('OBJECT', 'User')))) },
              ],
            },
            {
              kind: 'OBJECT',
              name: 'User',
              fields: [
                { name: 'id', args: [], type: ref('NON_NULL', null, ref('SCALAR', 'ID')) },
                { name: 'role', args: [], type: ref('ENUM', 'Role') },
                { name: 'friends', args: [], type: ref('LIST', null, ref('OBJECT', 'User')) },
              ],
            },
            { kind: 'ENUM', name: 'Role', enumValues: [{ name: 'ADMIN' }, { name: 'USER' }] },
            { kind: 'SCALAR', name: 'ID' },
            { kind: 'SCALAR', name: 'String' },
          ],
        },
      },
    }),
  );

  it('reads roots, types and type labels', () => {
    assert.deepEqual(schema.roots, [{ operation: 'query', type: 'Query' }]);
    const users = schema.types.Query.fields[1];
    assert.deepEqual(users.type, { label: '[User!]!', name: 'User' });
    assert.deepEqual(schema.types.Role.enumValues, ['ADMIN', 'USER']);
  });

  it('makes a starting query for a field', () => {
    assert.equal(
      fieldSnippet(schema, 'query', schema.types.Query.fields[0]),
      'query User($id: ID!) {\n  user(id: $id) {\n    id\n    role\n  }\n}\n',
    );
  });

  it('reports answers that are not a schema', () => {
    assert.throws(() => parseSchema('<html>'), /did not answer with JSON/);
    assert.throws(() => parseSchema('{"errors":[{"message":"introspection is disabled"}]}'), /refused the schema query: introspection is disabled/);
  });
});
