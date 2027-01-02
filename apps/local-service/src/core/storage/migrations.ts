
/**
 * Schema migrations for the application database (studio.sqlite).
 *
 * Each migration runs once, in order, inside its own transaction. The last
 * applied version is stored in `PRAGMA user_version`. Add a new version to the
 * list for each change; never modify existing migrations.
 */
export interface Migration {
  version: number;
  description: string;
  up: string;
  /**
   * Keeps foreign key actions (ON DELETE SET NULL) from firing while a table is
   * rebuilt (the only way to change a CHECK constraint in SQLite).
   */
  disableForeignKeys?: boolean;
}

export const migrations: Migration[] = [
  {
    version: 1,
    description: 'Connection profiles and app metadata',
    // Early versions did not use user_version, so IF NOT EXISTS keeps this
    // safe on existing databases.
    up: `
      CREATE TABLE IF NOT EXISTS app_metadata (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS connection_profiles (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        type TEXT NOT NULL CHECK (
          type IN ('postgresql', 'mysql', 'sqlite')
        ),
        host TEXT,
        port INTEGER,
        database TEXT NOT NULL,
        username TEXT,
        credential_key TEXT,
        ssl_mode TEXT NOT NULL DEFAULT 'prefer',
        options_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        last_connected_at TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_connection_profiles_name
        ON connection_profiles(name);

      CREATE INDEX IF NOT EXISTS idx_connection_profiles_type
        ON connection_profiles(type);
    `,
  },
  {
    version: 2,
    description: 'Query history and saved queries',
    up: `
      CREATE TABLE IF NOT EXISTS query_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        connection_id TEXT
          REFERENCES connection_profiles(id) ON DELETE SET NULL,
        connection_name TEXT,
        sql TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('success', 'error')),
        error_message TEXT,
        row_count INTEGER,
        duration_ms INTEGER,
        executed_at TEXT NOT NULL
          DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      );

      CREATE INDEX IF NOT EXISTS idx_query_history_connection
        ON query_history(connection_id, id DESC);

      CREATE TABLE IF NOT EXISTS saved_queries (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        connection_id TEXT
          REFERENCES connection_profiles(id) ON DELETE SET NULL,
        sql TEXT NOT NULL,
        created_at TEXT NOT NULL
          DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        updated_at TEXT NOT NULL
          DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      );

      CREATE INDEX IF NOT EXISTS idx_saved_queries_name
        ON saved_queries(name COLLATE NOCASE);
    `,
  },
  {
    version: 3,
    description: 'Allow MariaDB, SQL Server and ClickHouse connections',
    disableForeignKeys: true,
    up: `
      CREATE TABLE connection_profiles_new (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        type TEXT NOT NULL CHECK (
          type IN ('postgresql', 'mysql', 'mariadb', 'sqlite', 'mssql', 'clickhouse')
        ),
        host TEXT,
        port INTEGER,
        database TEXT NOT NULL,
        username TEXT,
        credential_key TEXT,
        ssl_mode TEXT NOT NULL DEFAULT 'prefer',
        options_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        last_connected_at TEXT
      );

      INSERT INTO connection_profiles_new (
        id, name, type, host, port, database, username, credential_key,
        ssl_mode, options_json, created_at, updated_at, last_connected_at
      )
      SELECT
        id, name, type, host, port, database, username, credential_key,
        ssl_mode, options_json, created_at, updated_at, last_connected_at
      FROM connection_profiles;

      DROP TABLE connection_profiles;
      ALTER TABLE connection_profiles_new RENAME TO connection_profiles;

      CREATE INDEX IF NOT EXISTS idx_connection_profiles_name
        ON connection_profiles(name);

      CREATE INDEX IF NOT EXISTS idx_connection_profiles_type
        ON connection_profiles(type);
    `,
  },
  {
    version: 4,
    description: 'Known SSH host keys (trust on first use)',
    up: `
      CREATE TABLE IF NOT EXISTS ssh_known_hosts (
        host TEXT NOT NULL,
        port INTEGER NOT NULL,
        key_type TEXT NOT NULL,
        fingerprint TEXT NOT NULL,
        created_at TEXT NOT NULL
          DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        PRIMARY KEY (host, port)
      );
    `,
  },
  {
    version: 5,
    description: 'Allow Oracle connections',
    disableForeignKeys: true,
    up: `
      CREATE TABLE connection_profiles_new (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        type TEXT NOT NULL CHECK (
          type IN ('postgresql', 'mysql', 'mariadb', 'sqlite', 'mssql', 'clickhouse', 'oracle')
        ),
        host TEXT,
        port INTEGER,
        database TEXT NOT NULL,
        username TEXT,
        credential_key TEXT,
        ssl_mode TEXT NOT NULL DEFAULT 'prefer',
        options_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        last_connected_at TEXT
      );

      INSERT INTO connection_profiles_new (
        id, name, type, host, port, database, username, credential_key,
        ssl_mode, options_json, created_at, updated_at, last_connected_at
      )
      SELECT
        id, name, type, host, port, database, username, credential_key,
        ssl_mode, options_json, created_at, updated_at, last_connected_at
      FROM connection_profiles;

      DROP TABLE connection_profiles;
      ALTER TABLE connection_profiles_new RENAME TO connection_profiles;

      CREATE INDEX IF NOT EXISTS idx_connection_profiles_name
        ON connection_profiles(name);

      CREATE INDEX IF NOT EXISTS idx_connection_profiles_type
        ON connection_profiles(type);
    `,
  },
  {
    version: 6,
    description: 'Validate connection types in the application instead of a CHECK constraint',
    // The CHECK constraint is dropped so the table need not be rebuilt for every new
    // database type; types are validated in CreateConnectionDto.
    disableForeignKeys: true,
    up: `
      CREATE TABLE connection_profiles_new (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        type TEXT NOT NULL,
        host TEXT,
        port INTEGER,
        database TEXT NOT NULL,
        username TEXT,
        credential_key TEXT,
        ssl_mode TEXT NOT NULL DEFAULT 'prefer',
        options_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        last_connected_at TEXT
      );

      INSERT INTO connection_profiles_new (
        id, name, type, host, port, database, username, credential_key,
        ssl_mode, options_json, created_at, updated_at, last_connected_at
      )
      SELECT
        id, name, type, host, port, database, username, credential_key,
        ssl_mode, options_json, created_at, updated_at, last_connected_at
      FROM connection_profiles;

      DROP TABLE connection_profiles;
      ALTER TABLE connection_profiles_new RENAME TO connection_profiles;

      CREATE INDEX IF NOT EXISTS idx_connection_profiles_name
        ON connection_profiles(name);

      CREATE INDEX IF NOT EXISTS idx_connection_profiles_type
        ON connection_profiles(type);
    `,
  },
  {
    version: 7,
    description: 'Connection collections',
    up: `
      CREATE TABLE IF NOT EXISTS connection_collections (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        color TEXT,
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );

      ALTER TABLE connection_profiles
        ADD COLUMN collection_id TEXT
          REFERENCES connection_collections(id) ON DELETE SET NULL;

      CREATE INDEX IF NOT EXISTS idx_connection_profiles_collection
        ON connection_profiles(collection_id);
    `,
  },
  {
    version: 8,
    description: 'User-defined JDBC drivers',
    up: `
      CREATE TABLE IF NOT EXISTS jdbc_drivers (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        db_type TEXT NOT NULL,
        driver_class TEXT,
        url_template TEXT NOT NULL,
        maven_coordinates TEXT,
        description TEXT,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );

      CREATE INDEX IF NOT EXISTS idx_jdbc_drivers_type
        ON jdbc_drivers(db_type);

      ALTER TABLE connection_profiles
        ADD COLUMN driver_id TEXT
          REFERENCES jdbc_drivers(id) ON DELETE SET NULL;

      CREATE INDEX IF NOT EXISTS idx_connection_profiles_driver
        ON connection_profiles(driver_id);
    `,
  },
  {
    version: 9,
    description: 'HTTP client collections and environments',
    up: `
      CREATE TABLE IF NOT EXISTS http_collections (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        position INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS http_nodes (
        id TEXT PRIMARY KEY,
        collection_id TEXT NOT NULL
          REFERENCES http_collections(id) ON DELETE CASCADE,
        parent_id TEXT REFERENCES http_nodes(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK (kind IN ('folder', 'request')),
        name TEXT NOT NULL,
        request_json TEXT,
        position INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );

      CREATE INDEX IF NOT EXISTS idx_http_nodes_collection
        ON http_nodes(collection_id);

      CREATE INDEX IF NOT EXISTS idx_http_nodes_parent
        ON http_nodes(parent_id);

      CREATE TABLE IF NOT EXISTS http_environments (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        variables_json TEXT NOT NULL DEFAULT '[]',
        position INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
    `,
  },
  {
    version: 10,
    description: 'HTTP client collection variables and auth, folder auth',
    up: `
      ALTER TABLE http_collections ADD COLUMN variables_json TEXT NOT NULL DEFAULT '[]';
      ALTER TABLE http_collections ADD COLUMN auth_json TEXT;
      ALTER TABLE http_nodes ADD COLUMN auth_json TEXT;
    `,
  },
  {
    version: 11,
    description: 'HTTP client OAuth 2.0 tokens (encrypted, by auth owner)',
    up: `
      CREATE TABLE IF NOT EXISTS http_oauth_tokens (
        owner TEXT PRIMARY KEY,
        data TEXT NOT NULL,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
    `,
  },
  {
    version: 12,
    description: 'HTTP client certificates by host (key material encrypted)',
    up: `
      CREATE TABLE IF NOT EXISTS http_certificates (
        id TEXT PRIMARY KEY,
        host TEXT NOT NULL,
        port INTEGER,
        kind TEXT NOT NULL CHECK (kind IN ('pem', 'pfx')),
        meta_json TEXT NOT NULL,
        data TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
    `,
  },
  {
    version: 13,
    description: 'Trusted CA certificates for the HTTP client',
    up: `
      CREATE TABLE IF NOT EXISTS http_ca_certificates (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        pem TEXT NOT NULL,
        meta_json TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
    `,
  },
  {
    version: 14,
    description: 'HTTP client proxy (one row; the password encrypted)',
    up: `
      CREATE TABLE IF NOT EXISTS http_proxy (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        enabled INTEGER NOT NULL DEFAULT 0,
        url TEXT NOT NULL,
        username TEXT NOT NULL DEFAULT '',
        password TEXT,
        bypass_json TEXT NOT NULL DEFAULT '[]',
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
    `,
  },
  {
    version: 15,
    description: 'HTTP client pre-request scripts of collections and folders',
    up: `
      ALTER TABLE http_collections ADD COLUMN script TEXT NOT NULL DEFAULT '';
      ALTER TABLE http_nodes ADD COLUMN script TEXT NOT NULL DEFAULT '';
    `,
  },
  {
    version: 16,
    description: 'HTTP client test scenarios and their saved runs',
    up: `
      CREATE TABLE IF NOT EXISTS http_scenarios (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        definition_json TEXT NOT NULL DEFAULT '{}',
        position INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS http_scenario_runs (
        id TEXT PRIMARY KEY,
        scenario_id TEXT NOT NULL REFERENCES http_scenarios(id) ON DELETE CASCADE,
        started_at TEXT NOT NULL,
        summary_json TEXT NOT NULL,
        results_json TEXT NOT NULL DEFAULT '[]'
      );

      CREATE INDEX IF NOT EXISTS idx_http_scenario_runs_scenario
        ON http_scenario_runs(scenario_id, started_at);
    `,
  },
  {
    version: 17,
    description: 'Load test plans and their saved runs',
    up: `
      CREATE TABLE IF NOT EXISTS load_plans (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        scenario_id TEXT,
        config_json TEXT NOT NULL DEFAULT '{}',
        position INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS load_runs (
        id TEXT PRIMARY KEY,
        plan_id TEXT NOT NULL REFERENCES load_plans(id) ON DELETE CASCADE,
        started_at TEXT NOT NULL,
        summary_json TEXT NOT NULL,
        detail_json TEXT NOT NULL DEFAULT '{}'
      );

      CREATE INDEX IF NOT EXISTS idx_load_runs_plan
        ON load_runs(plan_id, started_at);
    `,
  },
  {
    version: 18,
    description: 'Requests and responses of load test runs',
    up: `
      CREATE TABLE IF NOT EXISTS load_run_samples (
        run_id TEXT NOT NULL REFERENCES load_runs(id) ON DELETE CASCADE,
        number INTEGER NOT NULL,
        step_id TEXT NOT NULL,
        failed INTEGER NOT NULL DEFAULT 0,
        summary_json TEXT NOT NULL,
        detail BLOB NOT NULL,
        PRIMARY KEY (run_id, number)
      );
    `,
  },
  {
    version: 19,
    description: 'Notes: notebooks, sections, pages, page versions and images',
    up: `
      CREATE TABLE IF NOT EXISTS notebooks (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        color TEXT NOT NULL,
        position INTEGER NOT NULL DEFAULT 0,
        deleted_at TEXT
      );

      CREATE TABLE IF NOT EXISTS note_sections (
        id TEXT PRIMARY KEY,
        notebook_id TEXT NOT NULL REFERENCES notebooks(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        color TEXT NOT NULL,
        position INTEGER NOT NULL DEFAULT 0,
        deleted_at TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_note_sections_notebook ON note_sections(notebook_id);

      CREATE TABLE IF NOT EXISTS note_pages (
        id TEXT PRIMARY KEY,
        section_id TEXT NOT NULL REFERENCES note_sections(id) ON DELETE CASCADE,
        parent_id TEXT REFERENCES note_pages(id) ON DELETE CASCADE,
        title TEXT NOT NULL DEFAULT '',
        content_json TEXT NOT NULL,
        body_text TEXT NOT NULL DEFAULT '',
        search_text TEXT NOT NULL DEFAULT '',
        favorite INTEGER NOT NULL DEFAULT 0,
        open_tasks INTEGER NOT NULL DEFAULT 0,
        done_tasks INTEGER NOT NULL DEFAULT 0,
        position INTEGER NOT NULL DEFAULT 0,
        revision INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        deleted_at TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_note_pages_section ON note_pages(section_id);
      CREATE INDEX IF NOT EXISTS idx_note_pages_parent ON note_pages(parent_id);

      CREATE TABLE IF NOT EXISTS note_page_versions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        page_id TEXT NOT NULL REFERENCES note_pages(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        content_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        saved_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_note_page_versions_page ON note_page_versions(page_id, id);

      CREATE TABLE IF NOT EXISTS note_assets (
        id TEXT PRIMARY KEY,
        mime TEXT NOT NULL,
        data BLOB NOT NULL,
        created_at TEXT NOT NULL
      );
    `,
  },
  {
    version: 20,
    description: 'AI assistance settings (one row; the API key is in the OS credential store)',
    up: `
      CREATE TABLE IF NOT EXISTS ai_settings (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        enabled INTEGER NOT NULL DEFAULT 0,
        model TEXT NOT NULL,
        send_bodies INTEGER NOT NULL DEFAULT 1,
        confirm_send INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
    `,
  },
  {
    version: 21,
    description: 'AI providers: the one in use, and the model and address chosen for each',
    up: `
      CREATE TABLE IF NOT EXISTS ai_providers (
        provider TEXT PRIMARY KEY,
        model TEXT NOT NULL,
        base_url TEXT
      );
      INSERT INTO ai_providers (provider, model) SELECT 'anthropic', model FROM ai_settings;
      ALTER TABLE ai_settings ADD COLUMN provider TEXT NOT NULL DEFAULT 'anthropic';
      ALTER TABLE ai_settings DROP COLUMN model;
    `,
  },
  {
    version: 22,
    description: 'AI chats with their messages',
    up: `
      CREATE TABLE IF NOT EXISTS ai_chats (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        provider TEXT NOT NULL,
        model TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS ai_chat_messages (
        position INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        chat_id TEXT NOT NULL REFERENCES ai_chats(id) ON DELETE CASCADE,
        role TEXT NOT NULL,
        text TEXT NOT NULL,
        search_text TEXT NOT NULL,
        attachments_json TEXT NOT NULL DEFAULT '[]',
        provider TEXT,
        model TEXT,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'done',
        error TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_ai_chat_messages_chat ON ai_chat_messages(chat_id, position);
    `,
  },
  {
    version: 23,
    description: 'MCP servers for the AI chat, and the tools an answer used',
    up: `
      CREATE TABLE IF NOT EXISTS ai_mcp_servers (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        transport TEXT NOT NULL,
        command TEXT NOT NULL DEFAULT '',
        args_json TEXT NOT NULL DEFAULT '[]',
        url TEXT NOT NULL DEFAULT '',
        values_encrypted TEXT NOT NULL DEFAULT '',
        policies_json TEXT NOT NULL DEFAULT '{}',
        enabled INTEGER NOT NULL DEFAULT 1
      );
      ALTER TABLE ai_chat_messages ADD COLUMN tools_json TEXT NOT NULL DEFAULT '[]';
    `,
  },
  {
    version: 24,
    description: 'Data migrations between databases',
    up: `
      CREATE TABLE IF NOT EXISTS migration_runs (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        status TEXT NOT NULL,
        source_name TEXT NOT NULL,
        target_name TEXT NOT NULL,
        table_count INTEGER NOT NULL,
        row_count INTEGER NOT NULL DEFAULT 0,
        definition_json TEXT NOT NULL,
        state_json TEXT NOT NULL,
        started_at TEXT NOT NULL,
        finished_at TEXT,
        active_ms INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS idx_migration_runs_started ON migration_runs(started_at);
    `,
  },
  {
    version: 25,
    description: 'Saved mappings of data migrations',
    up: `
      CREATE TABLE IF NOT EXISTS migration_mappings (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL COLLATE NOCASE UNIQUE,
        source_type TEXT NOT NULL,
        target_type TEXT NOT NULL,
        table_count INTEGER NOT NULL,
        definition_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `,
  },
  {
    version: 26,
    description: 'Update migrations, and more about each run',
    up: `
      ALTER TABLE migration_mappings ADD COLUMN kind TEXT NOT NULL DEFAULT 'insert';
      ALTER TABLE migration_runs ADD COLUMN kind TEXT NOT NULL DEFAULT 'insert';
      ALTER TABLE migration_runs ADD COLUMN rejected INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE migration_runs ADD COLUMN problem TEXT;
      ALTER TABLE migration_runs ADD COLUMN imported INTEGER NOT NULL DEFAULT 0;
      UPDATE migration_runs SET
        rejected = COALESCE((SELECT SUM(json_extract(value, '$.progress.rejected')) FROM json_each(state_json, '$.tables')), 0),
        problem = (SELECT json_extract(value, '$.progress.error') FROM json_each(state_json, '$.tables') WHERE json_extract(value, '$.progress.error') IS NOT NULL LIMIT 1);
    `,
  },
  {
    version: 27,
    description: 'Connections to message brokers',
    up: `
      CREATE TABLE IF NOT EXISTS messaging_connections (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        system TEXT NOT NULL,
        environment TEXT,
        read_only INTEGER NOT NULL DEFAULT 0,
        settings_json TEXT NOT NULL,
        secrets_encrypted TEXT NOT NULL DEFAULT ''
      );
    `,
  },
  {
    version: 28,
    description: 'Servers that run on this computer',
    up: `
      CREATE TABLE IF NOT EXISTS managed_servers (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        product TEXT NOT NULL,
        version TEXT NOT NULL,
        port INTEGER NOT NULL,
        settings_json TEXT NOT NULL,
        secrets_encrypted TEXT NOT NULL DEFAULT '',
        extra TEXT NOT NULL DEFAULT '',
        archive TEXT
      );
    `,
  },
  {
    version: 29,
    description: 'Collections of servers and messaging connections, and servers from an installation of the user',
    up: `
      CREATE TABLE IF NOT EXISTS item_collections (
        id TEXT PRIMARY KEY,
        scope TEXT NOT NULL,
        name TEXT NOT NULL,
        color TEXT,
        sort_order INTEGER NOT NULL DEFAULT 0
      );
      ALTER TABLE messaging_connections ADD COLUMN collection_id TEXT REFERENCES item_collections(id) ON DELETE SET NULL;
      ALTER TABLE managed_servers ADD COLUMN collection_id TEXT REFERENCES item_collections(id) ON DELETE SET NULL;
      ALTER TABLE managed_servers ADD COLUMN home TEXT;
    `,
  },
  {
    version: 30,
    description: 'Folders with source code',
    up: `
      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        path TEXT NOT NULL,
        collection_id TEXT REFERENCES item_collections(id) ON DELETE SET NULL
      );
    `,
  },
  {
    version: 31,
    description: 'How to run the programs of projects',
    up: `
      CREATE TABLE IF NOT EXISTS run_configurations (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        type TEXT NOT NULL,
        name TEXT NOT NULL,
        settings_json TEXT NOT NULL,
        secrets_encrypted TEXT NOT NULL DEFAULT ''
      );
    `,
  },
  {
    version: 32,
    description: 'Projects whose build may be read',
    up: `ALTER TABLE projects ADD COLUMN trusted INTEGER NOT NULL DEFAULT 0;`,
  },
];
