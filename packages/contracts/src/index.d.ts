/**
 * Tiger Developer Platform — shared API contracts.
 *
 * This file contains types only; both sides use it via `import type`.
 */

// ---------------------------------------------------------------------------
// Connections
// ---------------------------------------------------------------------------

export type DatabaseType =
  | 'postgresql'
  | 'mysql'
  | 'mariadb'
  | 'sqlite'
  | 'mssql'
  | 'clickhouse'
  | 'oracle'
  /** IBM i (AS400) — Db2 for i, via the jt400 JDBC bridge. */
  | 'db2i'
  /** Db2 for Linux, UNIX and Windows, via the IBM Data Server Driver for JDBC (Drivers). */
  | 'db2'
  /** MongoDB: queries use mongosh syntax instead of SQL. */
  | 'mongodb';

/** Database types that can use a JDBC driver (Drivers). */
export type JdbcDatabaseType = Exclude<DatabaseType, 'mongodb'>;

/** SSH tunnel settings (stored in the connection's `options_json` field). */
export interface SshTunnelConfig {
  enabled: boolean;
  host: string;
  port: number;
  username: string;
  authMethod: 'password' | 'privateKey';
  /** Path of the key file for the `privateKey` method. */
  privateKeyPath?: string;
}

/** Connection-specific additional settings (`options_json`). */
export interface ConnectionOptions {
  ssh?: SshTunnelConfig;
  /** Environment label: tabs and the status bar take this color. */
  environment?: ConnectionEnvironment | null;
  /** When true, only read statements run; data changes are rejected. */
  readOnly?: boolean;
  /** Most connections the app opens to this database at once (at least 5); null: no limit. */
  maxConnections?: number | null;
  /** MongoDB-specific settings. */
  mongo?: MongoConnectionOptions;
}

export interface MongoConnectionOptions {
  /** Database the user is defined in (default `admin`). */
  authSource?: string;
  /** Resolve the host as a DNS seed list (`mongodb+srv://`, e.g. MongoDB Atlas). */
  srv?: boolean;
}

export type ConnectionEnvironment = 'development' | 'test' | 'staging' | 'production';

export type SslMode =
  | 'disable'
  | 'prefer'
  | 'require'
  | 'verify-ca'
  | 'verify-full';

export interface ConnectionProfile {
  id: string;
  name: string;
  type: DatabaseType;
  host: string | null;
  port: number | null;
  database: string;
  username: string | null;
  credential_key: string | null;
  ssl_mode: string;
  options_json: string;
  created_at: string;
  updated_at: string;
  last_connected_at: string | null;
  /** Parent collection; null if ungrouped. */
  collection_id: string | null;
  /** User-defined JDBC driver; null means the built-in driver. */
  driver_id: string | null;
}

/** Folder grouping connections. */
export interface ConnectionCollection {
  id: string;
  name: string;
  /** Folder icon color (#rrggbb); null for the default. */
  color: string | null;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

export interface CreateCollectionPayload {
  name: string;
  color?: string | null;
}

export type UpdateCollectionPayload = Partial<CreateCollectionPayload> & {
  sortOrder?: number;
};

/** What can be grouped besides database connections, which have collections of their own. */
export type CollectionScope = 'messaging' | 'servers' | 'projects';

/** A group in the sidebar of a module. */
export interface ItemCollection {
  id: string;
  name: string;
  /** #rrggbb; null for the default. */
  color: string | null;
  sortOrder: number;
}

/** Moves a server, a messaging connection or a project; null: out of every collection. */
export interface MoveToCollectionPayload {
  collectionId: string | null;
}

export interface CreateConnectionPayload {
  name: string;
  type: DatabaseType;
  database: string;
  /** Collection; null means ungrouped. */
  collectionId?: string | null;
  host?: string;
  port?: number;
  username?: string;
  sslMode?: SslMode;
  options?: ConnectionOptions;
  /** JDBC driver (defined in Drivers); null means the built-in driver. */
  driverId?: string | null;
}

/**
 * `POST /connections/test`: settings from the connection dialog, tested
 * without saving them. Empty secrets use those saved for `connectionId`.
 */
export interface TestConnectionPayload extends CreateConnectionPayload {
  password?: string;
  sshSecret?: string;
  /** The connection being edited. */
  connectionId?: string;
}

export interface SetCredentialPayload {
  /** Database password. */
  password?: string;
  /** SSH password or private key passphrase. */
  sshSecret?: string;
}

export type UpdateConnectionPayload = Partial<
  Omit<CreateConnectionPayload, 'type'>
>;

// ---------------------------------------------------------------------------
// JDBC drivers (Drivers)
// ---------------------------------------------------------------------------

/** A jar file in the driver folder. */
export interface JdbcDriverFile {
  name: string;
  size: number;
}

export interface JdbcDriver {
  id: string;
  name: string;
  /** Database type the driver is used for. */
  db_type: JdbcDatabaseType;
  /** java.sql.Driver class; detected from the jars if empty. */
  driver_class: string | null;
  /**
   * JDBC URL template; the {host}, {port} and {database} placeholders are
   * filled from the connection details.
   */
  url_template: string;
  /** "group:artifact:version" if downloaded from Maven Central. */
  maven_coordinates: string | null;
  description: string | null;
  created_at: string;
  updated_at: string;
  files: JdbcDriverFile[];
  /** Number of connections using the driver. */
  connection_count: number;
}

export interface MavenArtifact {
  group: string;
  artifact: string;
  /** E.g. the single-file "all" package for ClickHouse. */
  classifier?: string;
}

/** Recommended driver settings for a database type. */
export interface JdbcDriverPreset {
  dbType: JdbcDatabaseType;
  driverClass: string;
  urlTemplate: string;
  maven: MavenArtifact;
  /** Driver website / documentation. */
  homepage: string;
  notes?: string;
}

export interface CreateJdbcDriverPayload {
  name: string;
  dbType: JdbcDatabaseType;
  driverClass?: string | null;
  urlTemplate: string;
  description?: string | null;
}

export type UpdateJdbcDriverPayload = Partial<Omit<CreateJdbcDriverPayload, 'dbType'>>;

export interface MavenVersionsResponse {
  artifact: MavenArtifact;
  /** Newest version first. */
  versions: string[];
  latest: string | null;
}

export interface DownloadDriverPayload {
  version: string;
  /** If omitted, the recommended artifact for the database type is used. */
  group?: string;
  artifact?: string;
  classifier?: string;
  /** When true, existing jars in the folder are deleted. */
  replace?: boolean;
}

export interface DetectDriverClassResponse {
  classes: string[];
}

export interface ApiMessage {
  success: boolean;
  message: string;
}

export interface ConnectionTestResponse extends ApiMessage {
  connectionId: string;
}

/** GET /system/connections: connections with an open pool in the local service. */
export interface OpenConnectionsResponse {
  open: string[];
}

/** POST /connections/:id/disconnect */
export interface DisconnectResponse {
  success: true;
  /** Manual transaction sessions whose uncommitted changes were rolled back. */
  rolledBack: number;
}

// ---------------------------------------------------------------------------
// Query execution
// ---------------------------------------------------------------------------

export interface ExecuteQueryPayload {
  sql: string;
  parameters?: unknown[];
  /** Maximum rows to return (default 1000). */
  maxRows?: number;
  /** Timeout in ms (default 30000). Not applied to SQLite. */
  timeoutMs?: number;
  /** Client-generated id; used to cancel the query. */
  queryId?: string;
  /**
   * Default schema: unqualified table names are resolved in this schema
   * (e.g. PostgreSQL search_path, MySQL USE, Oracle CURRENT_SCHEMA).
   */
  schema?: string;
  /**
   * Manual transaction mode: the query runs in the session with this id
   * (auto-commit off); the session is opened if missing. Changes are not
   * persisted until committed.
   */
  sessionId?: string;
  /** Do not record in the query history (e.g. the row count in the confirmation dialog). */
  skipHistory?: boolean;
}

/**
 * Request to run a script statement by statement (`POST /connections/:id/script`).
 * The response is an NDJSON stream: each line is a `ScriptEvent`.
 */
export interface ExecuteScriptPayload {
  sql: string;
  /** Statement ranges within `sql` as a flat array: [from0, to0, from1, to1, …]. */
  statements: number[];
  /** Stop on error (default) or continue with the next statement. */
  onError?: 'stop' | 'continue';
  maxRows?: number;
  /** Timeout per statement, ms. */
  timeoutMs?: number;
  queryId?: string;
  schema?: string;
  /** Manual transaction session; without one, each statement is committed. */
  sessionId?: string;
}

/**
 * Script run events. `index`: the statement's position in `statements`.
 *
 * - start: with `mode: 'batch'` the script runs as a whole (it manages its own
 *   transaction); per-statement results arrive only if the driver reports them.
 * - result: consecutive write statements starting at `index` succeeded;
 *   `rowCounts[k]` is the affected row count (-1: unknown).
 * - rows: result of a read statement.
 * - error: the statement failed. If `index` is -1, the error belongs to the
 *   whole batch-run script and `errorPosition` is relative to the whole text;
 *   otherwise relative to the statement.
 * - rolledBack: changes of the successful statements in this range were lost
 *   (the database rolled back the transaction or the commit failed).
 * - batch: the batch-run script succeeded; `result` is the last statement's result.
 * - messages: server output of the statement at `index` (-1: the whole
 *   batch-run script), sent before its result or error event.
 * - done: the final event.
 */
export type ScriptEvent =
  | { type: 'start'; total: number; mode: 'statements' | 'batch'; reason?: string }
  | { type: 'result'; index: number; rowCounts: number[]; durationMs: number }
  | { type: 'rows'; index: number; set: ResultSet; durationMs: number }
  | { type: 'messages'; index: number; messages: ServerMessage[] }
  | {
      type: 'error';
      index: number;
      message: string;
      errorPosition?: ErrorPosition;
      durationMs: number;
    }
  | { type: 'rolledBack'; from: number; to: number; message: string }
  | { type: 'batch'; result: QueryResult }
  | {
      type: 'done';
      status: 'success' | 'error' | 'cancelled';
      /** Number of executed (successful + failed) statements. */
      executed: number;
      failed: number;
      /** Total rows affected by write statements. */
      rowCount: number;
      durationMs: number;
      transaction?: TransactionState;
      /** Unexpected error during the stream (connection lost, etc.). */
      message?: string;
    };

/** State of a manually managed transaction session. */
export interface TransactionState {
  sessionId: string;
  /** Whether the session is open (false if closed or never opened). */
  open: boolean;
  /** Whether there may be uncommitted data changes (a write statement ran). */
  pending: boolean;
  /** When the pending changes started (ISO); null if none. */
  pendingSince: string | null;
  /** Number of write statements run since the last commit/rollback. */
  writeCount: number;
}

export interface QueryResult {
  columns: string[];
  /** Data type of each column as reported by the driver (same order as `columns`), when available. */
  columnTypes?: Array<string | null>;
  rows: Record<string, unknown>[];
  /** Rows returned for reads, rows affected for writes. */
  rowCount: number;
  durationMs: number;
  /** true if the result was truncated because of `maxRows`. */
  truncated: boolean;
  /** Number of executed statements (null if unknown). */
  statementCount: number | null;
  /**
   * If the script ran multiple statements, the result of each, in order
   * (`columns` empty and `rowCount` the affected rows for write statements).
   * The top-level fields carry the last read result for backward compatibility.
   * On SQL Server only statements returning rows are listed.
   */
  resultSets?: ResultSet[];
  /**
   * MongoDB: per row, the BSON types that the JSON values hide (objectId, date,
   * long, decimal, uuid, binData, regex, timestamp…), keyed by field path with
   * segments joined by U+001F (array indexes as numbers). Other values have
   * their JSON type (string, bool, int/double, array, object, null).
   */
  valueTypes?: Array<Record<string, string>>;
  /** Server output of the run (notices, PRINT, DBMS_OUTPUT, warnings), in order. */
  messages?: ServerMessage[];
}

/**
 * Message the database sent while running a query, apart from its result:
 * PostgreSQL `RAISE NOTICE`, SQL Server `PRINT` / informational `RAISERROR`,
 * Oracle `DBMS_OUTPUT`, MySQL warnings. A failed query returns the messages
 * sent before the error as `messages` in the error body.
 */
export interface ServerMessage {
  /** `output`: DBMS_OUTPUT / PRINT text; the others are the server's own levels. */
  level: 'output' | 'info' | 'notice' | 'warning' | 'log' | 'debug';
  text: string;
  /** Server code (SQLSTATE, SQL Server message number, MySQL warning code). */
  code?: string;
  /** Line of the batch or routine the message came from, when known. */
  line?: number;
  /** Routine that sent the message, when known. */
  source?: string;
}

/** Result of a single statement in a script. */
export interface ResultSet {
  columns: string[];
  /** Data type of each column as reported by the driver (same order as `columns`), when available. */
  columnTypes?: Array<string | null>;
  rows: Record<string, unknown>[];
  /** Row count for reads, affected rows for writes. */
  rowCount: number;
  truncated: boolean;
  /** If the script ran statement by statement: this statement failed (rowCount is meaningless). */
  error?: string;
  /**
   * MongoDB: per row, the BSON types that the JSON values hide (objectId, date,
   * long, decimal, uuid, binData, regex, timestamp…), keyed by field path with
   * segments joined by U+001F (array indexes as numbers). Other values have
   * their JSON type (string, bool, int/double, array, object, null).
   */
  valueTypes?: Array<Record<string, string>>;
}

/**
 * Position of a database error in the SQL (`errorPosition` in the error body).
 * offset: 0-based character in the submitted text; line: 1-based line;
 * near: text near the error.
 */
export interface ErrorPosition {
  offset?: number;
  line?: number;
  near?: string;
}

export interface ExecuteQueryResponse extends QueryResult {
  success: boolean;
  connectionId: string;
  /** Session state if the query ran in a manual transaction session. */
  transaction?: TransactionState;
}

export interface CancelQueryResponse {
  success: boolean;
  /** true if the cancel request was sent to the database. */
  cancelled: boolean;
  message: string;
}

// ---------------------------------------------------------------------------
// Explorer
// ---------------------------------------------------------------------------

export interface DatabaseSchema {
  name: string;
}

export interface DatabaseTable {
  name: string;
  schema: string;
  type: 'table' | 'view';
}

export interface DatabaseColumn {
  name: string;
  dataType: string;
  nullable: boolean;
  defaultValue: string | null;
  isPrimaryKey: boolean;
  isForeignKey: boolean;
  position: number;
  /** Column comment / description, when the database has one. */
  comment?: string | null;
}

export interface SchemasResponse {
  success: boolean;
  connectionId: string;
  schemas: DatabaseSchema[];
}

export interface TablesResponse {
  success: boolean;
  connectionId: string;
  schema: string;
  tables: DatabaseTable[];
}

export interface ColumnsResponse {
  success: boolean;
  connectionId: string;
  schema: string;
  table: string;
  columns: DatabaseColumn[];
}

/**
 * Schema → table → column list for editor autocompletion.
 */
export interface CompletionMetadata {
  success: boolean;
  connectionId: string;
  /** Schema used to resolve unqualified table names (e.g. `public`, `main`). */
  defaultSchema: string | null;
  schemas: Record<string, Record<string, string[]>>;
  /** true if the column count limit was exceeded. */
  truncated: boolean;
}

// ---------------------------------------------------------------------------
// Table data (Data Viewer)
// ---------------------------------------------------------------------------

export type FilterOperator =
  | 'eq'
  | 'neq'
  | 'lt'
  | 'lte'
  | 'gt'
  | 'gte'
  | 'contains'
  | 'notContains'
  | 'startsWith'
  | 'endsWith'
  | 'isNull'
  | 'isNotNull';

export interface TableFilter {
  column: string;
  operator: FilterOperator;
  /** Not used for `isNull` / `isNotNull`. */
  value?: string;
}

export type SortDirection = 'asc' | 'desc';

export interface TableSort {
  column: string;
  direction: SortDirection;
}

export interface TableDataPayload {
  limit?: number;
  offset?: number;
  sort?: TableSort;
  filters?: TableFilter[];
  /** Also compute the total row count (COUNT(*)). Default true. */
  includeTotal?: boolean;
}

export interface TableDataResponse {
  success: boolean;
  connectionId: string;
  schema: string;
  table: string;
  columns: string[];
  rows: Record<string, unknown>[];
  limit: number;
  offset: number;
  /** Total rows matching the filter (null if not requested). */
  totalCount: number | null;
  /** Whether there are rows after this page. */
  hasMore: boolean;
  durationMs: number;
  /**
   * MongoDB: per row, the BSON types that the JSON values hide (objectId, date,
   * long, decimal, uuid, binData, regex, timestamp…), keyed by field path with
   * segments joined by U+001F (array indexes as numbers). Other values have
   * their JSON type (string, bool, int/double, array, object, null).
   */
  valueTypes?: Array<Record<string, string>>;
}

// ---------------------------------------------------------------------------
// Query history and saved queries
// ---------------------------------------------------------------------------

export interface QueryHistoryEntry {
  id: number;
  connectionId: string | null;
  connectionName: string | null;
  sql: string;
  status: 'success' | 'error';
  errorMessage: string | null;
  rowCount: number | null;
  durationMs: number | null;
  executedAt: string;
}

export interface QueryHistoryQuery {
  connectionId?: string;
  search?: string;
  limit?: number;
}

export interface SavedQuery {
  id: string;
  name: string;
  connectionId: string | null;
  sql: string;
  createdAt: string;
  updatedAt: string;
}

export interface CreateSavedQueryPayload {
  name: string;
  sql: string;
  connectionId?: string | null;
}

export type UpdateSavedQueryPayload = Partial<CreateSavedQueryPayload>;

// ---------------------------------------------------------------------------
// Table details, routines, DDL
// ---------------------------------------------------------------------------

export interface DatabaseIndex {
  name: string;
  columns: string[];
  unique: boolean;
  primary: boolean;
}

export interface DatabaseForeignKey {
  name: string;
  table: string;
  columns: string[];
  referencedSchema: string;
  referencedTable: string;
  referencedColumns: string[];
}

/** Foreign key relationships of the table (for navigation in the Data Viewer). */
export interface TableRelationsResponse {
  /** Keys linking this table to other tables. */
  outgoing: DatabaseForeignKey[];
  /** Keys linking to this table (from tables in the same schema); `table` is the referencing table. */
  incoming: Array<DatabaseForeignKey & { schema: string }>;
}

export interface TableDetailsResponse {
  success: boolean;
  connectionId: string;
  schema: string;
  table: string;
  indexes: DatabaseIndex[];
  foreignKeys: DatabaseForeignKey[];
  ddl: string | null;
}

export interface DatabaseRoutine {
  name: string;
  schema: string;
  type: 'function' | 'procedure';
  /** Id to distinguish overloaded functions (e.g. PG oid). */
  id: string;
  arguments: string | null;
  returnType: string | null;
}

export interface RoutinesResponse {
  success: boolean;
  connectionId: string;
  schema: string;
  routines: DatabaseRoutine[];
}

export interface RoutineDefinitionResponse {
  success: boolean;
  connectionId: string;
  definition: string;
}

/** Schema objects listed in the explorer besides tables, views and routines. */
export type SchemaObjectType = 'index' | 'sequence' | 'trigger' | 'synonym';

export interface DatabaseSchemaObject {
  name: string;
  schema: string;
  type: SchemaObjectType;
  /** Table the object belongs to (indexes, triggers) or points to (synonyms); null otherwise. */
  table: string | null;
}

export interface SchemaObjectsResponse {
  success: boolean;
  connectionId: string;
  schema: string;
  objects: DatabaseSchemaObject[];
}

export interface ObjectDefinitionResponse {
  success: boolean;
  connectionId: string;
  definition: string;
}

// ---------------------------------------------------------------------------
// Row editing
// ---------------------------------------------------------------------------

export type RowChange =
  | { type: 'insert'; values: Record<string, unknown> }
  | {
      type: 'update';
      /** Primary key columns and the row's original values. */
      key: Record<string, unknown>;
      values: Record<string, unknown>;
    }
  | { type: 'delete'; key: Record<string, unknown> };

export interface ApplyChangesPayload {
  changes: RowChange[];
  /** When true, the SQL is only generated, not executed (preview). */
  dryRun?: boolean;
}

export interface ApplyChangesResponse {
  success: boolean;
  /** SQL statements with parameters substituted, for the preview. */
  statements: string[];
  /** Affected row count per statement, if executed. */
  affectedRows: number[] | null;
}

// ---------------------------------------------------------------------------
// EXPLAIN and ER diagram
// ---------------------------------------------------------------------------

export interface ExplainPlanNode {
  id: string;
  label: string;
  detail: string | null;
  /** Estimated total cost (in the database's units). */
  cost: number | null;
  /** Estimated row count. */
  rows: number | null;
  children: ExplainPlanNode[];
}

export interface ExplainPayload {
  sql: string;
  /** Default schema (see ExecuteQueryPayload.schema). */
  schema?: string;
}

export interface ExplainResponse {
  success: boolean;
  connectionId: string;
  nodes: ExplainPlanNode[];
  /** Raw plan returned by the database (text or JSON). */
  raw: string;
}

export interface ErTable {
  name: string;
  type: 'table' | 'view';
  columns: Array<
    Pick<DatabaseColumn, 'name' | 'dataType' | 'isPrimaryKey' | 'isForeignKey' | 'nullable'>
  >;
}

/** Table structure for schema comparison. */
export interface SchemaSnapshotTable {
  name: string;
  type: 'table' | 'view';
  columns: Array<Pick<DatabaseColumn, 'name' | 'dataType' | 'nullable' | 'isPrimaryKey'>>;
  /** Indexes; null if they could not be fetched (too many tables, error). */
  indexes: DatabaseIndex[] | null;
}

export interface SchemaSnapshotResponse {
  success: boolean;
  connectionId: string;
  schema: string;
  databaseType: DatabaseType;
  tables: SchemaSnapshotTable[];
  foreignKeys: DatabaseForeignKey[];
  /** true if the table count limit was exceeded. */
  truncated: boolean;
  /** false if indexes were not fetched because there are too many tables. */
  indexesIncluded: boolean;
}

export interface ErDiagramResponse {
  success: boolean;
  connectionId: string;
  schema: string;
  tables: ErTable[];
  relationships: DatabaseForeignKey[];
  /** true if the table count limit was exceeded. */
  truncated: boolean;
}

/** GET /system/memory: memory usage of the local service and Java bridge (bytes). */
export interface ServiceMemory {
  service: { pid: number; rss: number; heapUsed: number };
  /** Running JDBC bridges (Java processes); `rss` is null if it cannot be read. */
  javaBridges: Array<{ pid: number; rss: number | null }>;
}

/** Activity Monitor: a session (connection) in the database. */
export interface ActivitySession {
  /** The database's session id (PostgreSQL pid, MySQL thread id, SQL Server spid, Oracle "sid,serial#", ClickHouse query_id). */
  id: string;
  user: string | null;
  database: string | null;
  /** Client address / host. */
  client: string | null;
  application: string | null;
  /** Common state: running, idle, idle with an open transaction, waiting for a lock. */
  status: 'active' | 'idle' | 'idleInTransaction' | 'waiting' | 'other';
  /** The database's own state text (e.g. "idle in transaction", "Sleep", "suspended"). */
  state: string | null;
  /** The running (or last run) SQL. */
  query: string | null;
  /** Duration of the current statement or state (ms). */
  durationMs: number | null;
  /** Duration of the open transaction (ms); null if none. */
  transactionMs: number | null;
  /** Wait reason (lock, I/O …). */
  wait: string | null;
  /** Ids of the sessions blocking this session. */
  blockedBy: string[];
  /** Connection opened by this app (Tiger Developer Platform); null if unknown. */
  ownApp: boolean | null;
}

export interface ActivitySnapshot {
  sessions: ActivitySession[];
  /** Supported operations. */
  canCancel: boolean;
  canTerminate: boolean;
  /** Whether lock wait relationships are shown. */
  showsLocks: boolean;
  /** Note shown to the user, such as a permission restriction. */
  notice: string | null;
}

export type ActivityAction = 'cancel' | 'terminate';

// ---------------------------------------------------------------------------
// IBM i program calls (PCML)
// ---------------------------------------------------------------------------

/** A parameter of a program, or a field inside one. */
export interface ProgramField {
  name: string;
  type: 'char' | 'int' | 'packed' | 'zoned' | 'float' | 'byte' | 'date' | 'time' | 'timestamp' | 'struct';
  /** Type with its length, such as "packed(19,4)". */
  label: string;
  input: boolean;
  output: boolean;
  /** Entries of an array; null when it is not one, or when `countFrom` holds their number. */
  count: number | null;
  /** The field with the number of entries. */
  countFrom: string | null;
  /** Start value in the PCML. */
  init: string | null;
  /** Fields of a structure. */
  children?: ProgramField[];
}

export interface ProgramDefinition {
  /** Name in the PCML. */
  name: string;
  library: string;
  program: string;
  parameters: ProgramField[];
}

export interface ParseProgramRequest {
  pcml: string;
}

export interface ParseProgramResponse {
  programs: ProgramDefinition[];
}

export interface ProgramCallRequest extends ParseProgramRequest {
  callId: string;
  /** Name of the program in the PCML. */
  name: string;
  /** Where the program is; may differ from the PCML. */
  library: string;
  program: string;
  /** User part of the library list; empty: as the user has it. */
  libraries: string[];
  /** Character set of text fields; null: the user's own. */
  ccsid: number | null;
  timeoutSeconds: number;
  /** Values by parameter name; structures are objects, arrays are lists. */
  values: Record<string, unknown>;
}

/** A message of the program or an entry of the job log. */
export interface ProgramMessage {
  id: string | null;
  type: 'completion' | 'diagnostic' | 'information' | 'inquiry' | 'command' | 'notify' | 'escape';
  severity: number;
  text: string | null;
  help: string | null;
  time: string | null;
  /** Program, procedure and statement that sent it, and those it was sent to (job log only). */
  from: string | null;
  to: string | null;
}

/** A value of the answer. One that does not fit its type comes with its bytes. */
export type ProgramValue = string | { hex: string; filler: 'blanks' | 'zeros' | null };

export type ProgramOutput = { name: string; label: string } & (
  | { kind: 'value'; value: ProgramValue }
  | { kind: 'struct'; children: ProgramOutput[] }
  | {
      kind: 'table';
      columns: Array<{ name: string; label: string }>;
      rows: Array<{ row: number; empty: boolean; cells: ProgramValue[] }>;
      /** Entries the program could return, and those with something in them. */
      count: number;
      filled: number;
      /** Values in filled rows that cannot be read. */
      badValues: number;
      /** Empty rows whose number fields were never written. */
      unwrittenRows: number;
    }
);

export interface ProgramCallResponse {
  /** `done`, or where the call stopped. */
  stage: 'done' | 'values' | 'connect' | 'libraries' | 'program' | 'timeout' | 'cancelled';
  error: string | null;
  /** `path`: "customer.lines[2].amount". */
  valueErrors: Array<{ path: string; message: string }>;
  messages: ProgramMessage[];
  /** Entries written during the call. */
  jobLog: ProgramMessage[];
  jobLogError: string | null;
  /** "123456/USER/NAME" */
  job: string | null;
  /** What the job waits for when the program did not finish, such as LCKW. */
  jobStatus: string | null;
  libraries: string[] | null;
  ccsid: number | null;
  durationMs: number;
  outputs: ProgramOutput[];
  badValues: number;
  unwrittenRows: number;
  /** The answer was too large to show whole. */
  cut: boolean;
}

// ---------------------------------------------------------------------------
// Importing data into tables (CSV / Excel) and large exports
// ---------------------------------------------------------------------------

export type ImportValue = string | number | boolean | null;

export interface ImportRowsRequest {
  /** Target table columns; each row carries values in this order. */
  columns: string[];
  rows: ImportValue[][];
  /**
   * If given, rows are inserted in this manual transaction session (all or
   * nothing); commit/rollback is up to the caller. Otherwise each request is
   * committed in its own transaction.
   */
  sessionId?: string;
}

export interface ImportRowsResponse {
  success: boolean;
  inserted: number;
  durationMs: number;
}

/** One page of an export: a table (ordered by key) or a single SELECT. */
export interface ExportPageRequest {
  schema?: string;
  table?: string;
  sql?: string;
  /** Table: primary key values of the last row read (keyset pagination). */
  after?: ImportValue[];
  /** Table without a primary key, or a query: number of rows to skip. */
  offset?: number;
  limit: number;
}

export interface ExportPageResponse {
  columns: string[];
  rows: Array<Record<string, unknown>>;
  /** For the next page; null when finished. */
  next: { after?: ImportValue[]; offset?: number } | null;
  /**
   * Whether rows are read by primary key. If false, paging uses OFFSET;
   * rows may be repeated or missed if the table changes during the read.
   */
  keyset: boolean;
}

// ---------------------------------------------------------------------------
// Password change
// ---------------------------------------------------------------------------

export interface ChangePasswordPayload {
  currentPassword: string;
  newPassword: string;
}

/**
 * Error body of a failed password change: `message` is the explanation,
 * `serverMessage` / `errorNumber` the database's own error.
 */
export interface PasswordChangeErrorBody {
  message: string;
  title: string;
  hint: string | null;
  serverMessage: string | null;
  errorNumber: number | null;
}

/**
 * Error body sent (HTTP 503) when a saved connection has no password in the OS
 * credential store, e.g. because the entry was removed there. The UI asks for
 * the password, saves it and retries the request.
 */
export interface PasswordRequiredErrorBody {
  statusCode: 503;
  error: 'Service Unavailable';
  code: 'PASSWORD_REQUIRED';
  message: string;
  connectionId: string;
  connectionName: string;
}

// ---------------------------------------------------------------------------
// HTTP client module
// ---------------------------------------------------------------------------

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD' | 'OPTIONS';

export interface HttpHeader {
  name: string;
  value: string;
}

/** TLS versions, as Postman names them. */
export type HttpTlsProtocol = 'TLSv1' | 'TLSv1.1' | 'TLSv1.2' | 'TLSv1.3';

/** A request the service sends on behalf of the UI (no browser CORS limits). */
export interface HttpSendRequest {
  method: HttpMethod;
  url: string;
  headers: HttpHeader[];
  /** Request body as text; not allowed for GET and HEAD. */
  body?: string | null;
  /** Gives up after this many milliseconds (default 30 s). */
  timeoutMs?: number;
  /** Follows redirects (default true); when false a 3xx response is returned as it is. */
  followRedirects?: boolean;
  /** Most redirects followed before giving up (default 10). */
  maxRedirects?: number;
  /** Keeps the method and body on 301, 302 and 303 redirects instead of switching to GET. */
  followOriginalMethod?: boolean;
  /** Keeps the Authorization header on redirects to another host (it is dropped by default). */
  followAuthorizationHeader?: boolean;
  /** Percent-encodes characters servers often reject (such as { } | ^ and `) in the path and query. */
  encodeUrl?: boolean;
  /** Offers HTTP/2 (through ALPN); HTTP/1.1 otherwise. */
  http2?: boolean;
  /** TLS versions not to use. Absent: TLS 1.2 and 1.3. */
  tlsDisabledProtocols?: HttpTlsProtocol[];
  /** OpenSSL cipher suite names, in order of preference. Absent: the defaults. */
  ciphers?: string[];
  /** multipart/form-data body (instead of `body`); the boundary is set by the service. */
  multipart?: HttpMultipartPart[] | null;
  /** Accepts any TLS certificate (self-signed, expired, wrong host). */
  insecure?: boolean;
  /**
   * OAuth 2.0: the service adds "Authorization: Bearer <token>" with the
   * owner's token (refreshed or fetched when needed), unless a header sets it.
   */
  oauth?: HttpOAuthRequest | null;
}

/** Opens a WebSocket connection through the service (proxy, certificates and OAuth as for requests). */
export interface HttpWebSocketConnect {
  /** ws:// or wss:// (http:// and https:// are accepted too). */
  url: string;
  headers: HttpHeader[];
  /** Subprotocols offered in Sec-WebSocket-Protocol. */
  protocols?: string[];
  insecure?: boolean;
  oauth?: HttpOAuthRequest | null;
}

/** One line of the NDJSON stream of a WebSocket connection; the stream ends after `close`. */
export type HttpWebSocketEvent =
  | { type: 'open'; id: string; protocol: string; at: number }
  | { type: 'message'; direction: 'in' | 'out'; data: string; binary: boolean; size: number; at: number }
  | { type: 'error'; message: string; at: number }
  | { type: 'close'; code: number; reason: string; at: number };

/** A message to send; binary data is base64. */
export interface HttpWebSocketMessage {
  data: string;
  binary?: boolean;
}

export type HttpOAuthGrant = 'authorization_code' | 'client_credentials' | 'password' | 'device_code';

/** OAuth 2.0 settings, with {{variables}} filled in. */
export interface HttpOAuthConfig {
  grantType: HttpOAuthGrant;
  /** Authorization endpoint (authorization code) or device authorization endpoint (device code). */
  authUrl?: string;
  tokenUrl: string;
  clientId: string;
  clientSecret?: string;
  scope?: string;
  /** Loopback address the service listens on for the authorization code, e.g. http://localhost:47689/callback. */
  redirectUri?: string;
  /** How the client id and secret are sent to the token endpoint (default basic). */
  clientAuth?: 'basic' | 'body';
  /** PKCE (S256) for the authorization code (default true). */
  usePkce?: boolean;
  username?: string;
  password?: string;
  /** Accepts any TLS certificate at the token endpoint. */
  insecure?: boolean;
}

/**
 * Whose token: "node-<id>" (saved request or folder), "col-<id>"
 * (collection) or "tab-<id>" (unsaved request; kept in memory only).
 */
export interface HttpOAuthRequest {
  owner: string;
  config: HttpOAuthConfig;
}

/** The owner's token for these settings (the token itself stays in the service). */
export interface HttpOAuthTokenStatus {
  hasToken: boolean;
  /** Ms since epoch; null when the server gave no lifetime. */
  expiresAt: number | null;
  scope: string | null;
  canRefresh: boolean;
  /** The first characters of the access token, for recognising it. */
  preview: string | null;
}

/**
 * A client certificate (mutual TLS), used for https requests to its host.
 * The key material stays in the service; this is what the UI sees.
 */
export interface HttpClientCertificate {
  id: string;
  /** "api.example.com", or "*.example.com" for its subdomains. */
  host: string;
  /** null: any port. */
  port: number | null;
  kind: 'pem' | 'pfx';
  /** File names as chosen (certificate and key, or the PFX/P12 file). */
  certFileName: string | null;
  keyFileName: string | null;
  pfxFileName: string | null;
  hasPassphrase: boolean;
  enabled: boolean;
  subject: string | null;
  issuer: string | null;
  /** When the certificate expires (ISO date), when known. */
  validTo: string | null;
}

/** Creates or replaces a certificate. On update, files and passphrase left out are kept. */
export interface SaveHttpClientCertificatePayload {
  host: string;
  port?: number | null;
  kind: 'pem' | 'pfx';
  /** PEM text (kind "pem"). */
  cert?: string;
  certFileName?: string;
  key?: string;
  keyFileName?: string;
  /** PFX/P12 file as base64 (kind "pfx"). */
  pfxBase64?: string;
  pfxFileName?: string;
  /** Empty string: no passphrase. */
  passphrase?: string;
  enabled?: boolean;
}

/** A CA certificate (or bundle) trusted for https requests, in addition to the built-in ones. */
export interface HttpCaCertificate {
  id: string;
  name: string;
  fileName: string | null;
  enabled: boolean;
  /** Certificates in the bundle. */
  count: number;
  /** Of the first certificate. */
  subject: string | null;
  issuer: string | null;
  /** The earliest expiry in the bundle (ISO date). */
  validTo: string | null;
}

/** Creates or replaces a CA certificate. On update, a file left out is kept. */
export interface SaveHttpCaCertificatePayload {
  name: string;
  /** PEM text (one or more certificates). */
  pem?: string;
  /** A DER file as base64. */
  derBase64?: string;
  fileName?: string;
  enabled?: boolean;
}

/**
 * The proxy HTTP client requests go through (also OAuth token calls). The
 * password stays in the service; the UI only learns whether one is saved.
 */
export interface HttpProxySettings {
  enabled: boolean;
  /** "http://proxy.example.com:3128" or "https://…". */
  url: string;
  /** For Basic proxy authentication; empty for none. */
  username: string;
  hasPassword: boolean;
  /** Hosts reached directly: "localhost", "api.internal" or "*.corp.example" (its subdomains). */
  bypass: string[];
}

export interface SaveHttpProxyPayload {
  enabled: boolean;
  url: string;
  username: string;
  /** New password; leave out to keep the saved one, "" to remove it. */
  password?: string;
  bypass: string[];
}

export interface HttpOAuthAuthorization {
  flowId: string;
  /**
   * Open this in the browser. The service waits for the redirect (authorization
   * code) or polls the token endpoint until the user approves (device code).
   */
  authorizationUrl: string;
  /** Device code: the code the user enters on the verification page. */
  userCode?: string;
  /** Device code: the verification page without the code filled in. */
  verificationUri?: string;
  /** Device code: when the code expires (ms since epoch). */
  expiresAt?: number;
}

/** A field of a multipart body: text, or a file. */
export interface HttpMultipartPart {
  name: string;
  value?: string;
  file?: HttpMultipartFile;
}

/** A file to upload: read by the service from `path` (desktop app), or sent as base64. */
export interface HttpMultipartFile {
  fileName: string;
  contentType?: string;
  path?: string;
  contentBase64?: string;
}

export interface HttpSendResponse {
  status: number;
  statusText: string;
  /** Address of the final response (after redirects). */
  url: string;
  /** Redirects followed to get here (0 or absent: none). */
  redirects?: number;
  headers: HttpHeader[];
  contentType: string | null;
  /** Body as text, or base64 for binary content (images, archives, …). */
  body: string;
  bodyEncoding: 'text' | 'base64';
  /** Body size in bytes as received (before the cut-off). */
  size: number;
  /** True when the body was larger than the limit and was cut off. */
  truncated: boolean;
  /** Milliseconds until the response headers arrived. */
  headersMs: number;
  /** Milliseconds until the whole body was read. */
  totalMs: number;
}

export interface HttpCollection {
  id: string;
  name: string;
  /** Variables of the collection (an active environment overrides them). */
  variables: HttpEnvironmentVariable[];
  /** Auth of requests set to inherit it (opaque to the service); null: none. */
  auth: Record<string, unknown> | null;
  /** JavaScript run before each of its requests is sent ('' for none). */
  script: string;
  position: number;
  createdAt: string;
  updatedAt: string;
}

/** A folder or a saved request in a collection. */
export interface HttpCollectionNode {
  id: string;
  collectionId: string;
  /** Folder the node is in; null at the top of the collection. */
  parentId: string | null;
  kind: 'folder' | 'request';
  name: string;
  /** The saved request as the UI edits it (opaque to the service); null for folders. */
  request: Record<string, unknown> | null;
  /** Folders: auth of the requests in it that inherit it; null: the collection's. */
  auth: Record<string, unknown> | null;
  /** Folders: JavaScript run before each request in it ('' for none; requests keep theirs in the request). */
  script: string;
  position: number;
  updatedAt: string;
}

/** Every collection with its folders and requests (flat; ordered by position). */
export interface HttpCollectionsTree {
  collections: HttpCollection[];
  nodes: HttpCollectionNode[];
}

export interface CreateHttpCollectionPayload {
  name: string;
}

export interface CreateHttpNodePayload {
  collectionId: string;
  parentId?: string | null;
  kind: 'folder' | 'request';
  name: string;
  request?: Record<string, unknown> | null;
}

/** A folder or request to import, with what is in it. */
export interface HttpImportItem {
  kind: 'folder' | 'request';
  name: string;
  request?: Record<string, unknown> | null;
  /** Folders only. */
  auth?: Record<string, unknown> | null;
  /** Folders only: pre-request script. */
  script?: string;
  children?: HttpImportItem[];
}

/** A whole collection to import (e.g. converted from Postman). */
export interface ImportHttpCollectionPayload {
  name: string;
  items: HttpImportItem[];
  variables?: HttpEnvironmentVariable[];
  auth?: Record<string, unknown> | null;
  script?: string;
}

export interface UpdateHttpCollectionSettingsPayload {
  variables: HttpEnvironmentVariable[];
  auth: Record<string, unknown> | null;
  /** Pre-request script; omitted: unchanged. */
  script?: string;
}

export interface UpdateHttpNodePayload {
  name?: string;
  request?: Record<string, unknown>;
  /** Folders only; null: inherit the collection's. */
  auth?: Record<string, unknown> | null;
  /** Folders only: pre-request script. */
  script?: string;
}

/** Moves a node to another folder or collection, at `index` among its new siblings (default: last). */
export interface MoveHttpNodePayload {
  collectionId: string;
  parentId: string | null;
  index?: number;
}

export interface HttpEnvironmentVariable {
  id: string;
  name: string;
  value: string;
  enabled: boolean;
  /** Secret values are kept in the OS credential store, not in the app database. */
  secret: boolean;
}

export interface HttpEnvironment {
  id: string;
  name: string;
  variables: HttpEnvironmentVariable[];
  position: number;
}

/**
 * A saved API test scenario: steps that send saved requests in order, with
 * their own checks. The definition is opaque to the service (the web app
 * reads and versions it).
 */
export interface HttpScenario {
  id: string;
  name: string;
  definition: Record<string, unknown>;
  position: number;
  createdAt: string;
  updatedAt: string;
  /** Outcome of the latest saved run (null: never run). */
  lastRun: HttpScenarioRunSummary | null;
}

export interface SaveHttpScenarioPayload {
  name: string;
  definition: Record<string, unknown>;
}

/** Totals of a scenario run. */
export interface HttpScenarioRunSummary {
  id: string;
  startedAt: string;
  /** Wall time of the run. */
  totalMs: number;
  steps: number;
  failedSteps: number;
  checks: number;
  failedChecks: number;
  /** Stopped by the user or by "stop on failure". */
  stopped: boolean;
  /** Name of the environment the run used (null: none). */
  environmentName: string | null;
}

/** A saved run: its totals and the step results (opaque to the service). */
export interface HttpScenarioRun extends HttpScenarioRunSummary {
  scenarioId: string;
  results: Array<Record<string, unknown>>;
}

export interface SaveHttpScenarioRunPayload {
  startedAt: string;
  totalMs: number;
  steps: number;
  failedSteps: number;
  checks: number;
  failedChecks: number;
  stopped: boolean;
  environmentName: string | null;
  results: Array<Record<string, unknown>>;
}

export interface SaveHttpEnvironmentPayload {
  name: string;
  variables: HttpEnvironmentVariable[];
}

// ---------------------------------------------------------------------------
// Load tests: a scenario run by many virtual users at once, in the service
// ---------------------------------------------------------------------------

/** One part of a ramping profile: reach `users` over `seconds`. */
export interface LoadStage {
  seconds: number;
  users: number;
}

/** How many virtual users run over time. */
export type LoadProfile =
  | { kind: 'constant'; users: number; seconds: number }
  | { kind: 'ramping'; startUsers: number; stages: LoadStage[] };

/** What a threshold measures: response times in ms, rates in %, throughput per second. */
export type LoadMetric = 'avg' | 'p50' | 'p90' | 'p95' | 'p99' | 'max' | 'errorRate' | 'failedChecks' | 'rps';

export interface LoadThreshold {
  id: string;
  enabled: boolean;
  metric: LoadMetric;
  /** A step of the scenario, or null for all of them. */
  stepId: string | null;
  operator: 'below' | 'above';
  value: number;
  /** Stops the run as soon as the threshold fails. */
  abort: boolean;
}

export interface LoadPlanConfig {
  profile: LoadProfile;
  /** Pause of each user between its requests and iterations, picked in this range (ms). */
  thinkTime: { minMs: number; maxMs: number };
  thresholds: LoadThreshold[];
  /** 'none' or the id of an HTTP environment. */
  environment: string;
}

/** A saved load test: a scenario and how to load it (the config is checked by the UI). */
export interface LoadPlan {
  id: string;
  name: string;
  scenarioId: string | null;
  config: Record<string, unknown>;
  position: number;
  createdAt: string;
  updatedAt: string;
  lastRun: LoadRunSummary | null;
}

export interface SaveLoadPlanPayload {
  name: string;
  scenarioId: string | null;
  config: Record<string, unknown>;
}

/** Response times (ms) and counts of a set of requests. */
export interface LoadStats {
  count: number;
  failed: number;
  avg: number;
  min: number;
  max: number;
  p50: number;
  p90: number;
  p95: number;
  p99: number;
}

export interface LoadStepStats extends LoadStats {
  stepId: string;
  name: string;
  /** "Collection / Folder" or the connection's name. */
  location: string;
  kind: 'request' | 'query';
  checks: number;
  failedChecks: number;
  /** Responses by status code (rows by count for queries are not kept). */
  statuses: Record<string, number>;
}

/** One second of a run. */
export interface LoadPoint {
  second: number;
  users: number;
  requests: number;
  failed: number;
  avg: number;
  p50: number;
  p95: number;
  p99: number;
}

export interface LoadThresholdResult {
  id: string;
  /** "p95 of all requests below 500 ms". */
  label: string;
  actual: number | null;
  passed: boolean;
}

/** A message seen during a run (errors and failed checks), with how often. */
export interface LoadIssue {
  stepName: string;
  message: string;
  count: number;
}

export type LoadRunStatus = 'running' | 'passed' | 'failed' | 'stopped' | 'aborted' | 'error';

export interface LoadRunSummary {
  id: string;
  planId: string;
  status: LoadRunStatus;
  startedAt: string;
  durationMs: number;
  scenarioName: string;
  environmentName: string | null;
  peakUsers: number;
  iterations: number;
  checks: number;
  failedChecks: number;
  /** Requests and database steps per second, over the run. */
  rps: number;
  totals: LoadStats;
  thresholds: LoadThresholdResult[];
  /** Why the run could not go on (status 'error'). */
  error: string | null;
}

export interface LoadRunDetail extends LoadRunSummary {
  config: LoadPlanConfig;
  steps: LoadStepStats[];
  points: LoadPoint[];
  issues: LoadIssue[];
}

/** One request or database step of a run (secrets masked). */
export interface LoadSample {
  /** Its place among the run's requests, by when they finished (from 1; gaps where some were not kept). */
  number: number;
  startedAt: string;
  /** Virtual user, from 1. */
  user: number;
  /** Iteration of the user, from 1. */
  iteration: number;
  stepId: string;
  name: string;
  kind: 'request' | 'query';
  method: HttpMethod | null;
  url: string | null;
  /** Response status, or the rows of a database step; null without an answer. */
  status: number | null;
  totalMs: number | null;
  failed: boolean;
}

export interface LoadSampleDetail extends LoadSample {
  /** The step's result with the request sent (the engine's SampleResult). */
  result: Record<string, unknown>;
}

export interface LoadSamplesPage {
  /** Requests kept of the run, whatever the filter. */
  kept: number;
  /** Requests that match the filter. */
  matched: number;
  items: LoadSample[];
}

/** A saved request of the scenario, with what it inherits from its collection and folders. */
export interface LoadBundleRequest {
  node: HttpCollectionNode;
  collectionId: string;
  /** "Collection / Folder". */
  location: string;
  /** "Folder / Sub-folder" ('' at the top). */
  folder: string;
  /** Auth of the nearest folder or the collection (for requests that inherit it). */
  inheritedAuth: Record<string, unknown> | null;
  /** Key of the inherited auth's OAuth tokens ("col-…" or "node-…"). */
  inheritedOwner: string | null;
  /** Pre-request scripts: the collection's, its folders', then the request's own. */
  scripts: Array<{ source: string; code: string }>;
}

/** Everything a run needs, gathered by the UI when it starts. */
export interface LoadBundle {
  definition: Record<string, unknown>;
  requests: LoadBundleRequest[];
  collectionVariables: Record<string, Record<string, string>>;
  environmentVariables: Record<string, string>;
  /** Values of secret variables, masked in the requests kept with the run. */
  secrets?: string[];
}

export interface StartLoadRunPayload {
  planId: string;
  config: Record<string, unknown>;
  scenarioName: string;
  environmentName: string | null;
  bundle: LoadBundle;
}

// ---------------------------------------------------------------------------
// Notes
// ---------------------------------------------------------------------------

export type NoteColor = 'blue' | 'teal' | 'green' | 'yellow' | 'orange' | 'red' | 'pink' | 'purple' | 'gray';

export interface Notebook {
  id: string;
  name: string;
  color: NoteColor;
  position: number;
}

export interface NoteSection {
  id: string;
  notebookId: string;
  name: string;
  color: NoteColor;
  position: number;
}

/** A page without its content. */
export interface NotePage {
  id: string;
  sectionId: string;
  /** The page it is a subpage of (null: at the top of the section). */
  parentId: string | null;
  title: string;
  favorite: boolean;
  openTasks: number;
  doneTasks: number;
  position: number;
  /** Counts the changes of the content; a save names the one it started from. */
  revision: number;
  createdAt: string;
  updatedAt: string;
}

export interface NotePageDetail extends NotePage {
  /** The editor's document (ProseMirror JSON). */
  content: Record<string, unknown>;
}

export interface NotesTree {
  notebooks: Notebook[];
  sections: NoteSection[];
  pages: NotePage[];
}

export interface SaveNotePagePayload {
  title?: string;
  favorite?: boolean;
  content?: Record<string, unknown>;
  /** Revision the content was edited from; a newer one in the service is a conflict (409). Left out: overwrite. */
  revision?: number;
}

export interface CreateNotePagePayload {
  /** Chosen by the UI, so a tab can name its page before it is saved. */
  id?: string;
  sectionId: string;
  parentId?: string | null;
  title?: string;
}

/** An earlier content of a page. */
export interface NoteVersion {
  id: number;
  title: string;
  createdAt: string;
}

export interface NoteVersionDetail extends NoteVersion {
  content: Record<string, unknown>;
}

export interface NoteSearchResult {
  pageId: string;
  title: string;
  /** Text around the first match ('' when only the title matches). */
  snippet: string;
  updatedAt: string;
}

/** An unchecked task of a page. */
export interface NoteTask {
  pageId: string;
  pageTitle: string;
  /** Position among all tasks of the page. */
  index: number;
  text: string;
}

export type NoteItemKind = 'notebook' | 'section' | 'page';

export interface NoteTrashItem {
  kind: NoteItemKind;
  id: string;
  name: string;
  /** "Notebook / Section" it was in. */
  location: string;
  deletedAt: string;
}

/** Where an imported section or page goes; whole notebooks are added next to the others. */
export interface NotesImportTarget {
  notebookId?: string;
  sectionId?: string;
}

export interface NotesImportResult {
  notebooks: number;
  sections: number;
  pages: number;
  /** Images the pages name that the file does not have. */
  missingImages: number;
  firstPageId: string | null;
}

export interface NoteAsset {
  id: string;
}

// ---------------------------------------------------------------------------
// AI assistance
// ---------------------------------------------------------------------------

export interface AiModel {
  id: string;
  label: string;
  hint: string;
}

/** "custom" is any server with an OpenAI-compatible API. */
export type AiProviderId = 'anthropic' | 'openai' | 'gemini' | 'mistral' | 'xai' | 'deepseek' | 'groq' | 'openrouter' | 'copilot' | 'ollama' | 'custom';

/** A provider with what is saved for it. The API key stays in the service; the UI only learns whether one is saved. */
export interface AiProvider {
  id: AiProviderId;
  label: string;
  /** Where the user creates a key (null: the server decides). */
  keyUrl: string | null;
  needsKey: boolean;
  /** Used with an account instead of a key (GitHub Copilot; see CopilotStatus). */
  needsSignIn: boolean;
  hasKey: boolean;
  /** API address; the user can change it when `editableUrl`. */
  baseUrl: string;
  editableUrl: boolean;
  /** Chosen model ("" when none is chosen yet). */
  model: string;
  /** The models to choose from; empty when they are read from the provider (POST /ai/models). */
  models: AiModel[];
}

export interface AiSettings {
  /** Off until the user turns it on: nothing is sent to the provider before that. */
  enabled: boolean;
  /** The provider in use. */
  provider: AiProviderId;
  providers: AiProvider[];
  /** Turned on, and the provider in use has all it needs. */
  ready: boolean;
  /** Send request and response bodies along (off: only their size and type). */
  sendBodies: boolean;
  /** Show what will be sent and wait for the user before each analysis. */
  confirmSend: boolean;
}

export interface SaveAiSettingsPayload {
  enabled: boolean;
  /** `model`, `baseUrl` and `apiKey` are saved for this provider; the others keep theirs. */
  provider: AiProviderId;
  model: string;
  /** Only for providers with an address the user can change. */
  baseUrl?: string;
  sendBodies: boolean;
  confirmSend: boolean;
  /** New API key; leave out to keep the saved one, "" to remove it. */
  apiKey?: string;
}

/** The provider and model are those the user was shown; the call is refused when the settings changed since. */
export interface AiFixRequestPayload {
  context: string;
  provider: AiProviderId;
  model: string;
}

/** What GitHub Copilot needs before it can be used: a component to download, and a GitHub account. */
export interface CopilotStatus {
  runtime: {
    state: 'unsupported' | 'missing' | 'downloading' | 'unpacking' | 'ready';
    /** While `missing`: an earlier version is there, but this version of the app needs a newer one. */
    outdated: boolean;
    /** Bytes received and expected while downloading. */
    received: number;
    total: number;
    /** Why the last download failed. */
    error: string | null;
  };
  /** The GitHub account in use. */
  account: { login: string; host: string } | null;
  /** A sign-in that waits for the user to enter the code on GitHub. */
  signIn: { userCode: string; verificationUri: string } | null;
  /** Why the last sign-in failed, or why the account could not be read. */
  error: string | null;
}

export interface CopilotDownloadPayload {
  /** npm registry to download from, such as a company mirror (default: registry.npmjs.org). */
  registry?: string;
}

export interface CopilotSignInPayload {
  /** Address of a GitHub Enterprise Cloud with data residency (company.ghe.com); leave out for github.com. */
  host?: string;
}

/** Something of the app a chat message is about; its text is sent to the provider. */
export interface AiChatImage {
  mime: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
  /** Base64. */
  data: string;
}

export interface AiChatAttachment {
  kind: 'query' | 'schema' | 'request' | 'load' | 'note' | 'file' | 'image';
  title: string;
  /** Empty for images. */
  text: string;
  /** Images only. */
  image?: AiChatImage;
  /** The query's tab, which can show the changes of an answer. Not sent. */
  tabId?: string;
  /** Where the SQL of an answer is opened. Not sent. */
  connectionId?: string;
  schema?: string;
  databaseType?: DatabaseType;
}

export interface AiChat {
  id: string;
  title: string;
  /** Provider and model of the last question. */
  provider: AiProviderId;
  model: string;
  createdAt: string;
  updatedAt: string;
}

export interface AiChatMessage {
  id: string;
  role: 'user' | 'assistant';
  /** Markdown in answers. */
  text: string;
  attachments: AiChatAttachment[];
  /** Answers: who answered. */
  provider: AiProviderId | null;
  model: string | null;
  inputTokens: number;
  outputTokens: number;
  /** Answers: "stopped" by the user, "cut" at the model's length limit, or "failed" (see `error`). */
  status: 'done' | 'stopped' | 'cut' | 'failed';
  error: string | null;
  /** Answers: the tools of MCP servers that were called, in order. */
  tools: AiChatToolCall[];
  createdAt: string;
}

/** A tool the model called while it answered: of an MCP server, or one that works on this computer. */
export interface AiChatToolCall {
  id: string;
  /** Name of the server. */
  server: string;
  tool: string;
  /** What the model passes, as indented JSON. */
  input: string;
  /** "asking" waits for the user (POST /ai/chats/:id/tools/:callId). */
  status: 'asking' | 'running' | 'done' | 'failed' | 'declined' | 'stopped';
  /** What the tool returned, as the model gets it. */
  result: string;
  /** Where the call was made: characters of the answer's text before it. */
  position: number;
  /** A command or a file on this computer, not an MCP server. */
  computer?: boolean;
  /** What the call does, in the app's words. */
  note?: string;
  /** What "always" stands for; absent: this tool in all chats. */
  always?: 'chat' | 'never';
  /** The MCP server says that this tool only reads. */
  reads?: boolean;
}

/**
 * "always" also lets this tool run without asking from now on; "stop" ends a call that runs.
 * "chat", for MCP servers: this tool may run in this chat, or all that only read when it is one of them.
 */
export type AiToolDecision = 'allow' | 'chat' | 'always' | 'decline' | 'stop';

export interface AiChatDetail extends AiChat {
  messages: AiChatMessage[];
}

/** POST /ai/chats/:id/messages: asks in the chat, which is created by its first message. */
export interface SendAiChatPayload {
  text: string;
  attachments: AiChatAttachment[];
  provider: AiProviderId;
  model: string;
  /** Asks again: this question and everything after it are replaced. */
  replaceFrom?: string;
  /** Ids of the MCP servers whose tools the model may use for this answer. */
  mcpServers?: string[];
  /** Lets the model run commands and use the files of this folder; the user is asked first. */
  computer?: { folder: string };
}

/** NDJSON events of an answer. Problems before the first one are normal error responses. */
export type AiChatEvent =
  | { type: 'start'; chat: AiChat; question: AiChatMessage }
  | { type: 'text'; text: string }
  /** A tool call that is new or changed (by its id). */
  | { type: 'tool'; call: AiChatToolCall }
  | { type: 'end'; chat: AiChat; answer: AiChatMessage };

/** "ask": the user confirms each call (default); "allow": runs without asking; "off": the model does not get it. */
export type McpToolPolicy = 'ask' | 'allow' | 'off';

export interface McpTool {
  name: string;
  title: string;
  description: string;
  /** The server says that it changes nothing. */
  readOnly: boolean;
}

/** A Model Context Protocol server the AI chat can use. */
export interface McpServer {
  id: string;
  name: string;
  /** "stdio" starts a program on this computer; "http" reaches a server at an address. */
  transport: 'stdio' | 'http';
  command: string;
  args: string[];
  url: string;
  /** Environment variables (stdio) or headers (http) that are saved; their values stay in the service. */
  valueNames: string[];
  enabled: boolean;
  /** Tools with another policy than "ask". */
  policies: Record<string, McpToolPolicy>;
  state: 'off' | 'connecting' | 'connected' | 'failed';
  error: string | null;
  /** As last read; empty until the first connection. */
  tools: McpTool[];
}

export interface SaveMcpServerPayload {
  name: string;
  transport: McpServer['transport'];
  command: string;
  args: string[];
  url: string;
  /** All environment variables or headers; without a value the saved one is kept. */
  values: Array<{ name: string; value?: string }>;
  enabled: boolean;
}

export type AiRequestChangeKind =
  | 'method'
  | 'url'
  | 'header'
  | 'param'
  | 'form'
  | 'bodyMode'
  | 'body'
  | 'graphqlQuery'
  | 'graphqlVariables'
  | 'auth'
  | 'option'
  | 'checkExpected'
  | 'checkPath'
  | 'checkOperator';

/** One change the model proposes to a request or its checks. */
export interface AiRequestChange {
  kind: AiRequestChangeKind;
  action: 'set' | 'remove';
  /** Header, parameter, field or setting name, or the check's id; empty when the kind needs none. */
  name: string;
  value: string;
  reason: string;
}

/** Where the model sees the problem. */
export type AiFaultLocation = 'request' | 'checks' | 'variables' | 'server' | 'unknown';

export interface AiRequestFix {
  fault: AiFaultLocation;
  summary: string;
  explanation: string;
  changes: AiRequestChange[];
  /** What the user has to do outside the request (empty: nothing). */
  nextSteps: string;
  /** Model that answered. */
  model: string;
  inputTokens: number;
  outputTokens: number;
}

// ---------------------------------------------------------------------------
// Backups
// ---------------------------------------------------------------------------

export interface CreateBackupPayload {
  /** '' for a backup without a password: it then holds no secrets. */
  password: string;
  /** Also the saved runs of tests and the query history. */
  includeHistory: boolean;
  /** Settings kept by the UI. */
  settings: Record<string, unknown>;
  appVersion: string;
}

export interface BackupContents {
  createdAt: string;
  appVersion: string;
  includesHistory: boolean;
  includesSecrets: boolean;
  /** "3 connections", "12 notes". */
  counts: string[];
}

export interface OpenedBackup {
  id: string;
  /** Null when the password of the backup is needed first. */
  contents: BackupContents | null;
}

export interface BackupStatus {
  /** A restore is prepared: it is made when the app starts again. */
  pending: boolean;
  /** The last restore, until the UI has taken it over. */
  result: {
    ok: boolean;
    message: string | null;
    at: string;
    /** UI settings to apply. */
    settings: Record<string, unknown> | null;
    /** File name of the copy of the data that was replaced. */
    previous: string | null;
  } | null;
  /** Data replaced by earlier restores, newest first. */
  previous: Array<{ stamp: string; at: string }>;
}

// ---------------------------------------------------------------------------
// Data migration between databases
// ---------------------------------------------------------------------------

export interface MigrationEndpoint {
  connectionId: string;
  schema: string;
}

export type MigrationOperator = 'eq' | 'ne' | 'gt' | 'gte' | 'lt' | 'lte' | 'between' | 'in' | 'notIn' | 'startsWith' | 'endsWith' | 'contains' | 'empty' | 'notEmpty';

export interface MigrationCondition {
  column: string;
  /** Type of the column in the source: decides how the value is written in SQL. */
  columnType: string;
  operator: MigrationOperator;
  /** `in`, `notIn`: values separated by commas. */
  value: string;
  /** Upper limit of `between`. */
  to: string;
}

export interface MigrationRuleValue {
  kind: 'value' | 'column' | 'null';
  /** The value, or the name of the source column. */
  value: string;
  columnType: string;
}

/** "If … then …, otherwise …": the first case whose conditions hold gives the value. */
export interface MigrationRule {
  cases: Array<{ match: 'all' | 'any'; conditions: MigrationCondition[]; value: MigrationRuleValue }>;
  otherwise: MigrationRuleValue;
}

/** Takes a value from a row of another table of the target, such as the new ID of the parent row. */
export interface MigrationLookup {
  /** Table in the schema of the target. */
  table: string;
  /** Its column that has the value of `column`. */
  match: string;
  /** Its column whose value is taken. */
  value: string;
  /** Column of the source with the value to look for. */
  column: string;
  columnType: string;
  /** A value that is not found: the row is rejected, or gets NULL. A row without a value always gets NULL. */
  missing: 'reject' | 'null';
}

/** A column of the target and where its value comes from: `sequence`, else `lookup`, else `fixed`, else `rule`, else `expression`, else `source`. */
export interface MigrationColumn {
  source: string | null;
  /** SQL expression of the source database; `source` may name the column it was made for. */
  expression: string | null;
  /** The same value for every row. */
  fixed?: string | null;
  rule?: MigrationRule | null;
  /** Sequence in the schema of the target: every row gets its next number. */
  sequence?: string | null;
  lookup?: MigrationLookup | null;
  sourceType: string;
  target: string;
  /** Type in the target, used when the table is created. */
  targetType: string;
  nullable: boolean;
  /** Part of the primary key: matches rows that are already in the target. */
  key: boolean;
  /** False: the column is not written (it gets its default), or not created. */
  include: boolean;
}

/** What happens to a target table that exists already. */
export type MigrationTargetAction = 'append' | 'empty' | 'recreate';

export interface MigrationTable {
  id: string;
  /** Source table or view; null when `query` is used. */
  source: string | null;
  query: string | null;
  /** Condition of the rows to copy, without WHERE. */
  where: string;
  target: string;
  action: MigrationTargetAction;
  columns: MigrationColumn[];
  /** CREATE TABLE edited by the user; null: made from the columns. */
  ddl: string | null;
  /** Statements run once the rows are in (CREATE INDEX), for a table that was created for the migration. */
  after: string[];
}

export interface MigrationOptions {
  /** Rows whose key is in the target already: an error, left as they are, or overwritten. */
  writeMode: 'insert' | 'skip' | 'update';
  /** Connections that read and write at the same time (1–8). */
  parallel: number;
  /** Rows written per commit. */
  batchRows: number;
  /** 0: as fast as possible. */
  rowsPerSecond: number;
  /** Rows a table may reject before it stops. */
  maxErrors: number;
  /** Removes the padding of CHAR columns. */
  trimChar: boolean;
  /** Counts the rows on both sides at the end. */
  verify: boolean;
  /** Reads without waiting for locks, uncommitted changes included (SQL Server, Db2). */
  readUncommitted: boolean;
}

export interface MigrationDefinition {
  name: string;
  source: MigrationEndpoint;
  target: MigrationEndpoint;
  tables: MigrationTable[];
  options: MigrationOptions;
}

export type MigrationNaming = 'target' | 'keep' | 'upper' | 'lower';

export interface PlanMigrationPayload {
  source: MigrationEndpoint;
  target: MigrationEndpoint;
  naming: MigrationNaming;
  /** Tables to plan; `target` when the user chose a name; `recreate`: made anew from the source, also when it exists. */
  tables: Array<{ source?: string; query?: string; target?: string; recreate?: boolean }>;
}

export interface MigrationTablePlan {
  table: MigrationTable;
  /** The target table exists: its columns are used and it is not created. */
  exists: boolean;
  /** CREATE TABLE made from the columns; also for a table that exists (for "drop and create"). */
  ddl: string;
  /**
   * `generated`: the database computes the value, it cannot be written.
   * `numbered`: rows without a value get the next number (identity, auto increment, or a sequence as the default).
   */
  targetColumns: Array<{ name: string; dataType: string; nullable: boolean; hasDefault: boolean; key: boolean; generated: boolean; numbered: boolean }>;
  sourceColumns: Array<{ name: string; dataType: string }>;
  /** From the database's statistics; null when it has none. */
  estimatedRows: number | null;
  /** `ranges`: read in parts, in parallel, and a stopped run goes on where it was. */
  method: 'ranges' | 'stream';
  warnings: string[];
  /** The table could not be planned. */
  error: string | null;
}

export interface MigrationPreview {
  sql: string;
  columns: string[];
  rows: Array<Array<string | null>>;
  /** Per column the source columns a rule or expression looks at; empty when the value is copied as it is. */
  inputs: string[][];
  /** Their values, per row and column. */
  before: Array<Array<Array<string | null>>>;
  /** Rows that match, when they were counted. */
  count: number | null;
}

/** What there is to say about a table's mapping before it is used. */
export interface MigrationCheck {
  warnings: string[];
  /** A value that does not fit its column; the migration would not start. */
  problem: string | null;
}

/** A mapping kept under a name, to use it again for other connections (test, then production). */
export interface MigrationMapping {
  id: string;
  name: string;
  sourceType: DatabaseType;
  targetType: DatabaseType;
  tables: number;
  updatedAt: string;
}

export interface MigrationMappingDetail extends MigrationMapping {
  definition: MigrationDefinition;
}

export type MigrationTableStatus = 'waiting' | 'preparing' | 'copying' | 'finishing' | 'done' | 'failed' | 'stopped';

export interface MigrationRowError {
  message: string;
  /** The row's key, or its first values. */
  row: string;
}

export interface MigrationTableProgress {
  id: string;
  source: string;
  target: string;
  status: MigrationTableStatus;
  method: 'ranges' | 'stream' | null;
  created: boolean;
  read: number;
  written: number;
  /** Left alone because the key was in the target already. */
  skipped: number;
  rejected: number;
  estimatedRows: number | null;
  /** 0–1; null while it cannot be told. */
  fraction: number | null;
  error: string | null;
  errors: MigrationRowError[];
  warnings: string[];
  sourceCount: number | null;
  targetCount: number | null;
  /** Whether going on after a stop continues where it was. */
  resumable: boolean;
  startedAt: string | null;
  finishedAt: string | null;
}

export type MigrationRunStatus = 'running' | 'stopping' | 'done' | 'failed' | 'stopped';

export interface MigrationRunSummary {
  id: string;
  name: string;
  status: MigrationRunStatus;
  sourceName: string;
  targetName: string;
  tables: number;
  rows: number;
  startedAt: string;
  finishedAt: string | null;
  /** Time spent copying, without the pauses between stops. */
  activeMs: number;
  /** Rows that were refused. */
  rejected: number;
  /** The first error. */
  problem: string | null;
  /** Came from a file: it can be looked at and used again, but not go on. */
  imported: boolean;
}

/** One connection a running migration has open. */
export interface MigrationConnection {
  id: number;
  side: 'source' | 'target';
  table: string;
  /** `waiting`: for the other side; `pausing`: for the speed limit. */
  state: 'connecting' | 'reading' | 'writing' | 'waiting' | 'pausing';
  /** Time in this state. */
  sinceMs: number;
  /** Rows read or handed to the database. */
  rows: number;
  /** Number of the session in the database, where it is known. */
  session: string | null;
}

export interface MigrationSide {
  open: number;
  /** Share of the last seconds its connections worked instead of waiting, 0–1; null when it cannot be told. */
  busy: number | null;
  /** Rows read or written per second over about the last ten seconds; null when it cannot be told. */
  rowsPerSecond: number | null;
  /** Sessions the database allows the user at once; null: no limit, or not known. */
  limit: number | null;
  /** Connections the rest of the app may open beside the migration. */
  others: number;
}

/** What a migration is doing right now. */
export interface MigrationActivity {
  /** Connections per side it may open: fewer than chosen where a connection's own limit asks for it. */
  parallel: number;
  source: MigrationSide;
  target: MigrationSide;
  /** What holds the copy up: a database, or the speed limit; null when neither stands out. */
  slower: 'source' | 'target' | 'limit' | null;
  /** Parts of the present table, when it is read in parts. */
  parts: { done: number; total: number } | null;
  /** Work beside the rows, such as creating an index. */
  step: string | null;
  connections: MigrationConnection[];
}

/** Figures of the whole run, also after its end. */
export interface MigrationStats {
  /** Most connections that were open at once. */
  peakSource: number;
  peakTarget: number;
  batches: number;
  rowsRead: number;
  /** Rows handed to the target, also those that were there already or refused. */
  rowsWritten: number;
  /** Approximate size of the rows that were read. */
  bytes: number;
  /** Time spent reading and writing, summed over the connections. */
  readMs: number;
  writeMs: number;
  /** Batches written again after a lock or deadlock. */
  retries: number;
}

export interface MigrationRun extends MigrationRunSummary {
  definition: MigrationDefinition;
  progress: MigrationTableProgress[];
  /** Rows written per second, one entry per `timelineStep` seconds. */
  timeline: number[];
  timelineStep: number;
  /** Null when the migration is not running. */
  activity: MigrationActivity | null;
  /** Null for runs of versions that did not keep them. */
  stats: MigrationStats | null;
}

/** Runs and saved mappings as a file, for another computer. Has no passwords, but names, conditions and refused rows. */
export interface MigrationFile {
  format: 'tiger-migrations';
  version: 1;
  /** The connections the definitions point to, to find them again by name. */
  connections: Array<{ id: string; name: string; type: DatabaseType }>;
  mappings: Array<Pick<MigrationMapping, 'name' | 'sourceType' | 'targetType'> & { definition: MigrationDefinition }>;
  runs: Array<Omit<MigrationRun, 'activity' | 'imported'>>;
}

export interface MigrationImportResult {
  mappings: number;
  runs: number;
  /** Runs that were there already. */
  skipped: number;
  /** Update migrations of versions 0.0.29 and 0.0.30, which are left out. */
  unsupported: number;
  /** Connections that were not found here. */
  missing: string[];
}

// Messaging: brokers such as Kafka. A new system adds its name and settings here,
// its driver in the service, and its form in the web app.

export type MessagingSystem = 'kafka';

/** What a system can do; the screens show only that. */
export interface MessagingCapabilities {
  /** Messages are in numbered partitions, and have an offset. */
  partitions: boolean;
  /** Applications read as groups, whose position and lag can be shown. */
  groups: boolean;
  /** Messages have a key. */
  keys: boolean;
  /** Where reading can start. */
  starts: MessagingStart['from'][];
  /** What looking at messages changes in the broker; null when it changes nothing. */
  readWarning: string | null;
  /** Topics or queues can be created. */
  create: boolean;
}

export type KafkaSignIn = 'none' | 'plain' | 'scram-sha-256' | 'scram-sha-512';

export interface KafkaSettings {
  /** host:port of one or more brokers. */
  brokers: string[];
  tls: boolean;
  /** Off accepts any certificate. */
  verifyCertificate: boolean;
  /** PEM of the CA that signed the brokers' certificates; empty: the ones this computer trusts. */
  ca: string;
  /** PEM of the client certificate, whose key is the secret "key"; empty: none. */
  certificate: string;
  signIn: KafkaSignIn;
  username: string;
}

/** Secrets of a connection by name. Kafka: password, key, keyPassphrase. */
export type MessagingSecrets = Record<string, string>;

export interface MessagingConnection {
  id: string;
  name: string;
  system: MessagingSystem;
  environment: ConnectionEnvironment | null;
  /** Messages cannot be sent. */
  readOnly: boolean;
  settings: KafkaSettings;
  /** Names of the saved secrets; their values never leave the service. */
  savedSecrets: string[];
  capabilities: MessagingCapabilities;
  /** Null: in none. */
  collectionId: string | null;
}

export interface SaveMessagingConnectionPayload {
  name: string;
  /** Left out: a saved connection stays where it is. */
  collectionId?: string | null;
  system: MessagingSystem;
  environment: ConnectionEnvironment | null;
  readOnly: boolean;
  settings: KafkaSettings;
  /** Only what changes: a name left out keeps its saved value, an empty one removes it. */
  secrets: MessagingSecrets;
}

export interface TestMessagingConnectionPayload extends SaveMessagingConnectionPayload {
  /** The saved connection whose secrets fill in those left out. */
  id?: string;
}

export interface MessagingServerInfo {
  /** Such as "3 brokers, cluster abc". */
  summary: string;
  destinations: number;
}

/** A topic or a queue. */
export interface MessagingDestination {
  name: string;
  kind: 'topic' | 'queue';
  /** Messages kept, or waiting in a queue; null when it could not be read. */
  messages: number | null;
  partitions: number | null;
  /** Holds messages that could not be processed (told by its name or its settings). */
  deadLetter: boolean;
}

export interface MessagingPartition {
  partition: number;
  /** Null while it has no leader. */
  leader: number | null;
  replicas: number;
  inSync: number;
  first: string | null;
  /** The offset the next message gets. */
  end: string | null;
}

export interface MessagingDestinationDetail extends MessagingDestination {
  partitionList: MessagingPartition[];
  /** Settings such as the retention, as the broker names them. */
  properties: Array<{ name: string; value: string }>;
}

/** A new topic or queue. What is null is as the broker is set up. */
export interface CreateMessagingDestinationPayload {
  name: string;
  partitions: number | null;
  /** Copies of each partition, each on a broker of its own. */
  replicas: number | null;
  /** Settings by the names of the broker, such as "retention.ms". */
  properties: Array<{ name: string; value: string }>;
}

export interface MessagingGroupPosition {
  destination: string;
  partition: number;
  /** Where the group goes on reading. */
  offset: string;
  end: string | null;
  lag: number | null;
  /** The member that reads the partition now. */
  member: string | null;
}

export interface MessagingGroup {
  id: string;
  state: string;
  /** Null when the broker did not tell. */
  members: number | null;
  /** Messages not read yet, summed over the positions; null when it could not be read. */
  lag: number | null;
  positions: MessagingGroupPosition[];
}

/** Bytes as text when they are readable text, otherwise as base64. */
export interface MessagingData {
  encoding: 'text' | 'base64';
  data: string;
}

export interface MessagingHeader {
  name: string;
  value: MessagingData | null;
}

/** Why a message is in an error queue, from the headers that the failing application added. */
export interface MessagingFailure {
  /** Where the message came from. */
  destination: string | null;
  partition: number | null;
  offset: string | null;
  /** Class or type of the error. */
  type: string | null;
  message: string | null;
  stack: string | null;
  /** Names of the headers that tell it; they are left out when the message is sent back. */
  headers: string[];
}

export interface MessagingMessage {
  /** Identifies the message in its destination; its form is the driver's. */
  id: string;
  partition: number | null;
  offset: string | null;
  /** Milliseconds since 1970. */
  timestamp: number | null;
  key: MessagingData | null;
  /** Null: a message without content (a tombstone in Kafka). */
  value: MessagingData | null;
  /** Bytes of the whole value. */
  size: number;
  /** The value is only its beginning; ask for the message to get all of it. */
  cut: boolean;
  headers: MessagingHeader[];
  failure: MessagingFailure | null;
}

export type MessagingStart =
  | { from: 'newest' }
  | { from: 'oldest' }
  /** ISO date and time. */
  | { from: 'time'; time: string }
  | { from: 'offset'; offset: string };

export interface MessagingFilter {
  text: string;
  /** Where the text has to be. */
  in: 'any' | 'key' | 'value' | 'headers';
}

export interface ReadMessagesPayload {
  destination: string;
  /** Null: all. */
  partition: number | null;
  start: MessagingStart;
  limit: number;
  filter: MessagingFilter | null;
  /** Goes on after an earlier answer to the same question. */
  cursor?: string;
}

export interface ReadMessagesResult {
  messages: MessagingMessage[];
  /** Messages looked at, with those that did not match. */
  scanned: number;
  /** For the next page; null when there are no more messages. */
  cursor: string | null;
  /** The search stopped before it found enough, because it took long. */
  unfinished: boolean;
  warnings: string[];
}

export type TailMessagesPayload = Pick<ReadMessagesPayload, 'destination' | 'partition' | 'filter'>;

/** Events of the live view (NDJSON). */
export type MessagingTailEvent =
  | { type: 'started' }
  /** `skipped`: messages left out because more arrived than can be shown. */
  | { type: 'messages'; messages: MessagingMessage[]; skipped: number }
  | { type: 'error'; message: string };

export interface MessageToSend {
  key: MessagingData | null;
  value: MessagingData | null;
  headers: MessagingHeader[];
  /** Null: the broker's usual choice. */
  partition: number | null;
}

export interface SendMessagesPayload {
  destination: string;
  messages: MessageToSend[];
}

export interface SendMessagesResult {
  sent: number;
  /** Where the messages went, when the broker tells. */
  positions: Array<{ partition: number; offset: string }>;
}

// Servers: programs such as Kafka that the app installs and runs on this computer.
// A new one is a recipe in the service; the screens are built from what it tells here.

/** One setting of a server; the form is made from these. */
export type ServerSettingField = {
  name: string;
  label: string;
  hint?: string;
  /** Used only when the server is set up; it cannot be changed later. */
  fixed?: boolean;
} & (
  | { kind: 'number'; default: number; min: number; max: number; unit?: string }
  | { kind: 'toggle'; default: boolean }
  | { kind: 'text'; default: string; maxLength: number; required?: boolean }
  /** Stored encrypted, and empty by default. */
  | { kind: 'secret'; maxLength: number }
);

export type ServerSettings = Record<string, string | number | boolean>;

/** A kind of server that can be installed. */
export interface ServerProduct {
  id: string;
  name: string;
  /** What it is, in a few words. */
  description: string;
  /** Where its files come from. */
  source: string;
  /** Archives that can be used in place of the download. */
  archives: string;
  /** Which folder to choose for one that is on this computer already. */
  installations: string;
  /** What to know before a server with data gets another version. */
  dataNote?: string;
  /** What to know about it on this system; null: nothing. */
  note: string | null;
  fields: ServerSettingField[];
  extra: { label: string; hint: string; placeholder: string };
  /** A port that is free now, at or after the usual one. */
  suggestedPort: number;
}

export interface ServerVersion {
  version: string;
  /** Its files are on this computer. */
  installed: boolean;
}

export interface ServerVersions {
  /** The newest first. */
  versions: ServerVersion[];
  /** Why the list could not be read; `versions` then has only the installed ones. */
  error: string | null;
}

export type ServerState = 'installing' | 'starting' | 'running' | 'stopping' | 'stopped' | 'failed';

export interface ServerProgress {
  step: 'download' | 'unpack' | 'prepare';
  /** Bytes of the download. */
  done: number;
  total: number | null;
}

/** How a program connects to the server. */
export interface ServerConnectionDetail {
  label: string;
  value: string;
}

export interface ManagedServer {
  id: string;
  name: string;
  product: string;
  /** Empty until the archive that was chosen has been read. */
  version: string;
  /** Folder of an installation the user has; null: the app's own files. */
  home: string | null;
  /** Null: in none. */
  collectionId: string | null;
  port: number;
  settings: ServerSettings;
  /** Names of the secret settings that have a value. */
  savedSecrets: string[];
  /** Lines added to the server's own configuration. */
  extra: string;
  state: ServerState;
  /** Why it failed. */
  problem: string | null;
  progress: ServerProgress | null;
  /** The settings were changed after the server was started. */
  restartNeeded: boolean;
  startedAt: string | null;
  pid: number | null;
  /** Bytes; null when it is not known. */
  memory: number | null;
  connection: ServerConnectionDetail[];
  /** Folder of its data, configuration and log. */
  directory: string;
}

export interface UpdateServerPayload {
  name: string;
  port: number;
  /** A secret that is not given keeps its value. */
  settings: ServerSettings;
  extra: string;
}

/** One of: the version to download, the path of an archive, the folder of an installation. */
export interface ServerProgramSource {
  version?: string;
  archive?: string;
  home?: string;
}

export interface CreateServerPayload extends UpdateServerPayload, ServerProgramSource {
  product: string;
  collectionId?: string | null;
}

export type ServerLogLevel = 'app' | 'debug' | 'info' | 'warning' | 'error';

export interface ServerLogLine {
  /** Counts up, without gaps, while the service runs. */
  seq: number;
  level: ServerLogLevel;
  text: string;
}

export interface ServerLogPage {
  lines: ServerLogLine[];
  /** To ask for what comes after these. */
  next: number;
}

// Terminal: shells that run in the panel at the bottom of the window.

/** A shell found on this computer. */
export interface TerminalShell {
  id: string;
  name: string;
  /** The program, shown as a hint. */
  path: string;
}

export interface TerminalShells {
  shells: TerminalShell[];
  /** The one opened when none is chosen; null without any. */
  defaultId: string | null;
}

export interface TerminalInfo {
  id: string;
  name: string;
  shellPath: string;
  cols: number;
  rows: number;
  /** Set when the shell has ended. */
  exit: { code: number; /** Soon after its start, so probably because of an error. */ early: boolean } | null;
  /** A program that was started for the user, in place of a shell. It stays when it has ended, until it is closed or run again. */
  task: boolean;
}

export interface OpenTerminalPayload {
  /** Id of the shell; the default one if it is left out or no longer there. */
  shell?: string;
  /** Start folder; the home folder if it is left out. */
  folder?: string;
  cols: number;
  rows: number;
}

/**
 * Events of all terminals in one stream (NDJSON), as a browser opens only a few
 * connections at a time. It begins with `start` and a `replay` for each terminal.
 */
export type TerminalEvent =
  | { type: 'start'; terminals: TerminalInfo[] }
  /** What a terminal has shown so far. */
  | { type: 'replay'; id: string; data: string }
  | { type: 'data'; id: string; data: string }
  /** Opened, renamed or ended. */
  | { type: 'terminal'; terminal: TerminalInfo }
  | { type: 'closed'; id: string };

/** A terminal where a program runs, besides the shell itself. */
export interface RunningTerminal {
  id: string;
  name: string;
  program: string;
}

// ---------------------------------------------------------------------------
// Projects: folders with source code. Paths in a project use "/" and begin at its folder ("" is the folder itself).
// ---------------------------------------------------------------------------

export type ProjectKind = 'nestjs' | 'nextjs' | 'angular' | 'react' | 'vue' | 'node' | 'java' | 'dotnet' | 'python' | 'go' | 'rust' | 'php';

export interface Project {
  id: string;
  name: string;
  /** Full path of the folder. */
  path: string;
  collectionId: string | null;
  /** Found by its files; null when it is not known. */
  kind: ProjectKind | null;
  /** The user lets language servers read its build, which can run programs of it. */
  trusted: boolean;
  /** The folder is not there now. */
  missing: boolean;
}

export interface AddProjectPayload {
  path: string;
  /** Default: the name of the folder. */
  name?: string;
  collectionId?: string | null;
}

export interface ProjectEntry {
  name: string;
  folder: boolean;
}

export interface ProjectFolder {
  path: string;
  /** Folders first; null when the folder cannot be read. */
  entries: ProjectEntry[] | null;
  /** Entries left out, as there are too many. */
  more: number;
}

export interface ProjectFile {
  /** The bytes of the file, in base64. */
  data: string;
  /** Changes with the contents. */
  version: string;
  /** Changes when the file is written; cheap to ask for. */
  stamp: string;
}

export interface SaveProjectFilePayload {
  path: string;
  data: string;
  /** The version it was read in; null for a file that must not exist yet. The file is not saved if it is another one now. */
  version: string | null;
  /** Saves it in any case. */
  overwrite?: boolean;
}

export type SavedProjectFile = Omit<ProjectFile, 'data'>;

export interface ProjectFileRef {
  projectId: string;
  path: string;
}

/** `stamp` is null when the file is gone. */
export interface ProjectFileStamp extends ProjectFileRef {
  stamp: string | null;
}

/** Files of a project for Quick Open. */
export interface ProjectFileList {
  files: string[];
  /** There are more files than are listed. */
  truncated: boolean;
}

// ---------------------------------------------------------------------------
// Run configurations: how to run the program of a project. Each language is a type, whose fields the service describes.
// ---------------------------------------------------------------------------

export interface RunField {
  name: string;
  label: string;
  hint?: string;
  placeholder?: string;
  required?: boolean;
  /**
   * `target`: what to run, chosen from what was found in the project.
   * `toolchain`: the folder of the program that runs it, such as a JDK; '' chooses one.
   */
  kind: 'target' | 'toolchain' | 'text' | 'lines' | 'folder';
}

/** A kind of program that can be run, such as Java. */
export interface RunType {
  id: string;
  name: string;
  /** Files that can be run, by the end of their name; for the menus. */
  extensions: string[];
  fields: RunField[];
}

/** By the names of the type's fields. */
export type RunSettings = Record<string, string>;

export interface RunVariable {
  name: string;
  value: string;
}

export interface RunConfigurationPayload {
  projectId: string;
  type: string;
  name: string;
  settings: RunSettings;
  /** Given to the program, as in a shell: separated by spaces, with quotes around those that have some. */
  args: string;
  /** In the project, or a full path; '' is the project's folder. */
  workingDirectory: string;
  env: RunVariable[];
  /** A file with lines NAME=value, in the project or a full path; the variables in `env` win. '' for none. */
  envFile: string;
}

export interface RunConfiguration extends RunConfigurationPayload {
  id: string;
}

/** Something in a project that can be run. */
export interface RunTarget {
  /** For the field of the kind `target`. */
  value: string;
  path: string;
  line: number;
}

/** A configuration that is running, or was and still shows its output. */
export interface ActiveRun {
  configurationId: string;
  /** The terminal with its output. */
  terminalId: string;
  state: 'building' | 'running' | 'stopping' | 'ended';
  /** Once it has ended. */
  exitCode: number | null;
}

/** What runs the programs of a type, such as a JDK. */
export interface Toolchain {
  /** Its folder. */
  home: string;
  version: string;
  name: string;
  /** It can also build programs (a JDK, not a JRE). */
  complete: boolean;
  /** Downloaded by the app. */
  managed: boolean;
}

export interface ToolchainDownload {
  release: string;
  progress: ServerProgress | null;
  /** Why it failed. */
  error: string | null;
  /** Set when it is there. */
  home: string | null;
}

export interface Toolchains {
  installed: Toolchain[];
  /** The one that is used when none is chosen. */
  defaultHome: string | null;
  downloads: ToolchainDownload[];
}

export interface ToolchainReleases {
  releases: Array<{ release: string; longTerm: boolean }>;
  /** Where they come from. */
  source: string;
}

/** A language server: a program that knows a language, for completion, errors and definitions. */
export interface LanguageServerType {
  id: string;
  name: string;
  /** Its files, by the end of their name, with what the server calls their language. */
  extensions: Record<string, string>;
  /** Why the user is asked before it reads a project; null when there is nothing to ask. */
  trust: string | null;
}

export interface LanguageServerRef {
  projectId: string;
  /** Id of the LanguageServerType. */
  type: string;
}

export interface LanguageServerState extends LanguageServerRef {
  /** stopped: no file of it was open for a while. */
  state: 'starting' | 'ready' | 'failed' | 'stopped';
  /** What it is busy with. */
  activity: string | null;
  error: string | null;
}

/** A message of the Language Server Protocol, from or for one document of a window. */
export interface LanguageMessage {
  document: string;
  message: unknown;
}

/** What one window gets from the language servers it uses; the first is always "connected". */
export type LanguageEvent =
  | { type: 'connected' }
  | ({ type: 'state' } & { server: LanguageServerState })
  | ({ type: 'message'; server: LanguageServerRef } & LanguageMessage);

/** Code outside of the project, such as a class of a library. */
export interface LanguageSource {
  name: string;
  text: string;
}
