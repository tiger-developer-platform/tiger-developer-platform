/** A GraphQL operation as edited: the query document and its variables (JSON text). */
export interface GraphqlDraft {
  query: string;
  variables: string;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown) => (typeof value === 'string' ? value : '');

export function createGraphql(value: unknown): GraphqlDraft {
  const draft = isObject(value) ? value : {};
  return { query: text(draft.query), variables: text(draft.variables) };
}

/** Why the variables cannot be sent (null: they can). */
export function graphqlVariablesProblem(variables: string): string | null {
  if (!variables.trim()) return null;
  try {
    const parsed = JSON.parse(variables) as unknown;
    return isObject(parsed) ? null : 'GraphQL variables must be a JSON object, for example { "id": 1 }.';
  } catch (error) {
    return `GraphQL variables are not valid JSON: ${error instanceof Error ? error.message : String(error)}`;
  }
}

/** The operation the query runs: its first named operation (null: anonymous). */
export function operationName(query: string): string | null {
  // Comments and strings could hold the words; strip them first.
  const code = query.replace(/"""[\s\S]*?"""|"(?:\\.|[^"\\])*"|#[^\n]*/g, ' ');
  return /\b(?:query|mutation|subscription)\s+([_A-Za-z][_0-9A-Za-z]*)/.exec(code)?.[1] ?? null;
}

/**
 * The JSON body of a GraphQL request. Variables that are not valid JSON go
 * as they are (sending checks them first with graphqlVariablesProblem).
 */
export function graphqlBody(graphql: GraphqlDraft): string {
  const variables = graphql.variables.trim();
  if (variables && graphqlVariablesProblem(variables) === null) {
    return JSON.stringify({ query: graphql.query, variables: JSON.parse(variables) as unknown });
  }
  if (variables) return `{"query":${JSON.stringify(graphql.query)},"variables":${variables}}`;
  return JSON.stringify({ query: graphql.query });
}

/** Reads a JSON body (Postman, cURL) that holds a GraphQL request. */
export function graphqlFromBody(body: string): GraphqlDraft | null {
  try {
    const parsed = JSON.parse(body) as unknown;
    if (!isObject(parsed) || typeof parsed.query !== 'string') return null;
    if (Object.keys(parsed).some((key) => !['query', 'variables', 'operationName'].includes(key))) return null;
    return {
      query: parsed.query,
      variables: parsed.variables === undefined || parsed.variables === null ? '' : JSON.stringify(parsed.variables, null, 2),
    };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Schema (introspection)
// ---------------------------------------------------------------------------

export const INTROSPECTION_QUERY = `query IntrospectionQuery {
  __schema {
    queryType { name }
    mutationType { name }
    subscriptionType { name }
    types {
      kind name description
      fields(includeDeprecated: true) { name description isDeprecated args { name description type { ...TypeRef } defaultValue } type { ...TypeRef } }
      inputFields { name description type { ...TypeRef } defaultValue }
      enumValues(includeDeprecated: true) { name description isDeprecated }
    }
  }
}
fragment TypeRef on __Type { kind name ofType { kind name ofType { kind name ofType { kind name ofType { kind name ofType { kind name } } } } } }`;

export interface SchemaTypeRef {
  /** As written in GraphQL, for example "[User!]!". */
  label: string;
  /** The named type inside the lists and non-nulls. */
  name: string;
}

export interface SchemaField {
  name: string;
  description: string;
  deprecated: boolean;
  type: SchemaTypeRef;
  args: Array<{ name: string; description: string; type: SchemaTypeRef; defaultValue: string | null }>;
}

export interface SchemaType {
  kind: string;
  name: string;
  description: string;
  /** Fields of objects and interfaces, or input fields of input objects. */
  fields: SchemaField[];
  enumValues: string[];
}

export interface GraphqlSchema {
  roots: Array<{ operation: 'query' | 'mutation' | 'subscription'; type: string }>;
  types: Record<string, SchemaType>;
}

function typeRef(value: unknown): SchemaTypeRef {
  const ref = isObject(value) ? value : {};
  if (ref.kind === 'NON_NULL') {
    const inner = typeRef(ref.ofType);
    return { label: `${inner.label}!`, name: inner.name };
  }
  if (ref.kind === 'LIST') {
    const inner = typeRef(ref.ofType);
    return { label: `[${inner.label}]`, name: inner.name };
  }
  const name = text(ref.name) || '?';
  return { label: name, name };
}

const list = (value: unknown) => (Array.isArray(value) ? value.filter(isObject) : []);

/** The schema from an introspection response body; throws when the body is not one. */
export function parseSchema(body: string): GraphqlSchema {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    throw new Error('The server did not answer with JSON.');
  }
  const data = isObject(parsed) && isObject(parsed.data) ? parsed.data : null;
  const schema = data && isObject(data.__schema) ? data.__schema : null;
  if (!schema) {
    const errors = isObject(parsed) ? list(parsed.errors).map((error) => text(error.message)).filter(Boolean) : [];
    throw new Error(errors.length ? `The server refused the schema query: ${errors.join('; ')}` : 'The answer holds no GraphQL schema.');
  }
  const types: Record<string, SchemaType> = {};
  for (const type of list(schema.types)) {
    const name = text(type.name);
    if (!name) continue;
    const field = (item: Record<string, unknown>): SchemaField => ({
      name: text(item.name),
      description: text(item.description),
      deprecated: item.isDeprecated === true,
      type: typeRef(item.type),
      args: list(item.args).map((arg) => ({
        name: text(arg.name),
        description: text(arg.description),
        type: typeRef(arg.type),
        defaultValue: typeof arg.defaultValue === 'string' ? arg.defaultValue : null,
      })),
    });
    types[name] = {
      kind: text(type.kind),
      name,
      description: text(type.description),
      fields: [...list(type.fields), ...list(type.inputFields)].map(field),
      enumValues: list(type.enumValues).map((value) => text(value.name)),
    };
  }
  const roots: GraphqlSchema['roots'] = [];
  for (const operation of ['query', 'mutation', 'subscription'] as const) {
    const root = schema[`${operation}Type`];
    const name = isObject(root) ? text(root.name) : '';
    if (name && types[name]) roots.push({ operation, type: name });
  }
  return { roots, types };
}

/** A selection to start from: the field with its required arguments as variables, and scalar subfields. */
export function fieldSnippet(schema: GraphqlSchema, operation: string, field: SchemaField): string {
  const required = field.args.filter((arg) => arg.type.label.endsWith('!') && arg.defaultValue === null);
  const signature = required.length ? `(${required.map((arg) => `$${arg.name}: ${arg.type.label}`).join(', ')})` : '';
  const args = required.length ? `(${required.map((arg) => `${arg.name}: $${arg.name}`).join(', ')})` : '';
  const target = schema.types[field.type.name];
  const scalars = target?.fields.filter((item) => {
    const kind = schema.types[item.type.name]?.kind;
    return (kind === 'SCALAR' || kind === 'ENUM') && item.args.every((arg) => !arg.type.label.endsWith('!'));
  }) ?? [];
  const selection = target && (target.kind === 'OBJECT' || target.kind === 'INTERFACE')
    ? ` {\n${(scalars.length ? scalars : target.fields.slice(0, 1)).slice(0, 12).map((item) => `    ${item.name}`).join('\n')}\n  }`
    : target?.kind === 'UNION'
      ? ' {\n    __typename\n  }'
      : '';
  const name = field.name.charAt(0).toUpperCase() + field.name.slice(1);
  return `${operation} ${name}${signature} {\n  ${field.name}${args}${selection}\n}\n`;
}
