# Architecture

Tiger Developer Platform is built as a **core** (the shell every tool shares) plus **modules** (one per tool). There are nine modules: `database`, `migration` (copies tables between databases), `http` (an API client), `load` (load tests of HTTP scenarios), `messaging` (message brokers, now Kafka), `servers` (installs and runs Kafka and PostgreSQL on this computer), `projects` (folders with source code and an editor), `notes` and `chat` (AI chat). New tools are added as new modules next to them, without changing the core.

## The rule

**Core never imports from modules.** Lint enforces this in both apps:

- web: `no-restricted-imports` for `src/core/**` in `apps/web/eslint.config.js`
- service: the `src/core/**` override in `apps/local-service/.oxlintrc.json`

Only the composition roots know which modules exist:

| App | Composition root | Module list |
|---|---|---|
| web | `src/App.tsx` | `src/modules/index.ts` (`MODULES`) |
| service | `src/app.module.ts` | `src/modules/index.ts` (`FEATURE_MODULES`) |

Modules may import from core. They should not import from each other. Anything two modules need belongs in core. The exceptions are modules of the service that build on others. `migration` imports `DatabaseFeatureModule` and uses its drivers and their bulk access. `load` imports `HttpFeatureModule` (exports `HttpClientService`) and `DatabaseFeatureModule` (exports the connections and drivers modules) to send requests and run queries the way they do. `servers` imports `HttpFeatureModule` to download through its proxy and trusted CAs. `run` imports it for the same reason, and `ProjectsFeatureModule` and `TerminalFeatureModule` to run the programs of a project in a terminal. `language` imports `ProjectsFeatureModule` for the folders, and `RunFeatureModule` for the JDKs of the computer.

## Local service (`apps/local-service/src`)

```
core/
  core.module.ts      CoreModule: StorageModule and BackupModule (global) + CredentialModule
  storage/            App SQLite database (StorageService) and its migrations
  credentials/        OS keychain access for saved secrets, and SecretVault (encrypts larger ones)
  item-collections/   Collections that group servers, messaging connections and projects (/item-collections)
  backup/             One-file backups and restoring them (/backup)
  auth/               Session token guard (every request from the desktop shell)
  lifecycle.ts        Shutdown handling, process-memory reporting
  software/           Downloads, checks and unpacks programs (SoftwareStore), and ends them with the app
  java-runtime.ts     Finds the bundled Java (JDBC bridge, Kafka servers)
cli/                  Command line tool: runs exported scenarios and load tests
modules/
  index.ts            FEATURE_MODULES
  database/
    database-feature.module.ts
    connections/ drivers/ jdbc-drivers/ queries/
  migration/
    migration-feature.module.ts   Data migrations, their history and files (/migrations)
  load/
    load-feature.module.ts   Load tests (/load/plans, /load/runs)
  messaging/
    messaging-feature.module.ts  Brokers and their messages (/messaging/connections), list of drivers
    messaging-driver.ts      What a messaging system must be able to do (MessagingDriver)
    kafka/                   The Kafka driver
  projects/
    projects-feature.module.ts  Folders with source code (/projects)
    projects.service.ts      The list of projects
    project-files.ts         Reading, saving, moving and deleting files in one project
    file-list.ts             Files for Quick Open, from Git where there is a repository
    project-kind.ts          What a project is made with
  run/
    run-feature.module.ts    Programs of the projects (/runs), list of recipes
    run-recipe.ts            What the app must know of a kind of program (RunRecipe)
    run.service.ts           Run configurations, and starting and stopping them
    java/                    Main classes, JDKs, and builds with Maven, Gradle or javac
  language/
    language-feature.module.ts  Language servers of the projects (/language), list of recipes
    language-recipe.ts       What the app must know of a language server (LanguageRecipe)
    language-session.ts      One server of one project, shared by all windows
    language.service.ts      Starts and ends the sessions
    typescript.recipe.ts, java.recipe.ts
  terminal/
    terminal-feature.module.ts  Shells of the panel at the bottom (/terminals)
    terminals.service.ts     Opens, feeds, resizes and ends them, and streams their output
    shells.ts                Finds the shells of the computer
    running-programs.ts      Which terminals run a program
  servers/
    servers-feature.module.ts  Servers on this computer (/servers), list of recipes
    server-recipe.ts         What the app must know of a kind of server (ServerRecipe)
    recipes/                 Kafka and PostgreSQL
    servers.service.ts       Settings of the servers, and starting and stopping them
    software.service.ts      The program files of the servers (core/software)
    server-log.ts            The log of a server: latest lines in memory, and its file
  ai/                 AI assistance: settings, API keys and calls to the providers
    chat/                    AI chats and their streamed answers (/ai/chats)
    computer/                Commands and files on this computer for the chat
    mcp/                     MCP servers whose tools the chat can use (/ai/mcp)
  notes/
    notes-feature.module.ts  Notebooks, sections, pages, versions, images and trash (/notes)
  http/
    http-feature.module.ts
    http-client.service.ts   Sends requests for the UI (POST /http/send), with undici:
                             multipart bodies, and an agent that accepts any certificate
    collections/             Saved requests in folders (/http/collections, /http/nodes),
                             and importing a whole collection in one transaction
    environments/            Environments and their variables (/http/environments)
```

Collections and environments are stored in the service database (migrations 9 and 10). A saved request is stored as opaque JSON: the web app owns its shape. Secret variables of environments and collections are stored encrypted (`variables/secret-variables.ts`). Collections also hold auth, and folders can override it; a request whose auth is "inherit" uses the nearest one. The web app resolves this when it sends a request.

HTTP client secrets are encrypted with AES-256-GCM by `SecretVault` (`core/credentials/secret-vault.ts`, set up in `variables/secret-vault.ts`); only its key is in the OS credential store (entry `http-vault-key`). The credential store limits an entry to 2560 bytes (1280 characters on Windows), which JWTs often exceed, so values are not stored there directly. Auth secrets (Bearer token, Basic and OAuth password, API key value, OAuth client secret) of saved requests, folders and collections are kept in an encrypted `secrets` field of the stored auth (`variables/auth-secrets.ts`); a value that is only a `{{variable}}` reference stays as typed. Because the secrets live in the row, duplicating and deleting rows need nothing more. Secrets that earlier versions saved in plain text, or as separate credential store entries, are read and re-encrypted (auth on the first load of the tree, variables when they are next saved).

OAuth 2.0 (`oauth/`): the web app sends the settings (variables filled in) and an owner: `node-<id>`, `col-<id>` or `tab-<id>` for an unsaved tab. The service gets tokens (client credentials, password, or authorization code with PKCE: it listens on the loopback redirect address, default `http://localhost:47689/callback`, for up to 5 minutes while the user signs in in the browser; or device code: it asks the device authorization endpoint for a user code, which the UI shows, and polls the token endpoint at the given interval until the user approves, declines or the code expires), keeps them encrypted in `http_oauth_tokens` (migration 11; unsaved tabs in memory only), and adds `Authorization: Bearer` when a request with `oauth` is sent, refreshing or fetching the token when it is expiring. A token is used only with the settings it was issued for (fingerprint of grant, URLs, client id, scope and username). The UI only sees a token's status and first characters; copied cURL commands get a placeholder. Request history in the web app keeps no auth secrets. Unsaved drafts in open tabs are still persisted with the rest of the workspace in local storage.

Client certificates (`certificates/`): PEM certificate and key, or a PFX/P12 file, with an optional passphrase, set up for a host (`*.example.com` covers subdomains) and optionally a port. Files are checked when saved (passphrase, key matching the certificate) and stored encrypted in `http_certificates` (migration 12); the UI sees file names and the certificate's subject, issuer and expiry. When any are enabled, requests and OAuth token calls go through an undici agent whose connector picks the most specific certificate for each https connection, so redirects to other hosts never present it. A request's Settings show which certificate its URL would use.

Trusted CA certificates (same module): PEM bundles or DER files, stored as PEM in `http_ca_certificates` (migration 13; public data, not encrypted). When any are enabled, the agent trusts them on top of the default roots (`tls.getCACertificates('default')`), with certificate checks kept; "Accept any certificate" still skips the checks. Certificate errors point to both options. At startup the service adds the operating system's CAs to the default roots (`core/system-certificates.ts`), for all its TLS connections, so networks that inspect https traffic with a company CA work without setup; a CA installed while the app runs is seen after a restart.

Proxy (`proxy/`): one setting (migration 14, `http_proxy`; the password encrypted with the vault) with an http:// or https:// proxy address, optional Basic credentials and hosts reached directly (local addresses by default; `*.example.com` covers a domain and its subdomains). `HttpProxyService.dispatcher` is what requests and OAuth token calls use: without a proxy it is the certificate agent (or one that accepts any certificate); with one, a routing dispatcher sends bypassed hosts directly, http targets as plain proxy requests (undici `ProxyAgent` without tunnelling, since many proxies allow CONNECT only to port 443) and https targets through a CONNECT tunnel on which the certificate connector starts TLS, so client certificates and trusted CAs still apply. Proxy refusals (407) and unreachable proxies get readable errors. NTLM and Kerberos proxy sign-in are not supported. The UI has it as the Proxy view of the Certificates dialog.

Collections of servers and messaging connections (`core/item-collections`, migration 29) are in one table with a `scope`; deleting one leaves its items in none. The sidebars show them with `CollectionSections` and change them through `useItemCollections`. The database module has a table and an API of its own (`/collections`) from before, and shares `CollectionSections` and the dialog.

A feature module is a NestJS module that imports what it needs from core, for example `StorageService`. Register it in `FEATURE_MODULES`.

## Web app (`apps/web/src`)

```
core/
  workbench/
    Workbench.tsx     The window: header, sidebar, tab groups, status bar, dialogs
    useTabStore.ts    Tabs of every module: groups, persistence, detach/adopt
    types.ts          The module contract (WorkbenchModule, ModuleWorkbench, ShellApi)
  components/         Shared UI: TabsBar, Modal, CodeEditor, menus, Settings and About dialogs
                      CollectionSections groups the items of a sidebar
  hooks/ lib/ api/ icons/
modules/
  index.ts            MODULES
  database/
    index.ts          databaseModule (the WorkbenchModule)
    useDatabaseWorkbench.tsx
    tabs.ts           Tab types and how they are stored
    tabPresentation.tsx
    settings/         Settings pages of the module
    components/ hooks/ lib/ api/
  migration/
    index.ts          migrationModule
    useMigrationWorkbench.tsx  Tabs, new and saved migrations, export and import
    useMigrationCatalog.ts Connections, mappings and runs (polled while one is going on)
    tabs.ts           The "migration" and "migration:history" tab kinds
    lib/              Checks and texts of mappings, updates, runs and the history
    components/       Insert and update screens, column mapping, rules, run view, history, side panel
  http/
    index.ts          httpModule
    useHttpWorkbench.tsx
    tabs.ts           The "http:request" tab kind
    lib/              Request building (params, auth, body, {{variables}}, cURL), history,
                      the app's own export file, cURL and Postman import and export (in the browser)
    hooks/            Collections and environments from the service
    components/       Request and response views, collections tree, history,
                      save and environments dialogs
  load/
    index.ts          loadModule
    useLoadWorkbench.tsx  Plans, runs (started and polled in the service), JMeter import
    useLoadCatalog.ts The HTTP client's scenarios, collections and environments (read through the API)
    tabs.ts           The "load:plan" tab kind
    components/       Plan view, profile and threshold editors, live dashboard and charts, saved runs
  messaging/
    index.ts          messagingModule
    useMessagingWorkbench.tsx  Tabs, sending and sending back with their confirmations
    useMessagingCatalog.ts Connections, and topics and queues once they were asked for
    useMessages.ts    The messages of a tab: pages of them, or the live stream
    tabs.ts           The "messaging:destination", "messaging:groups" and "messaging:compose" tab kinds
    lib/              Formatting of values, drafts of messages
    components/       Tree, connection dialog, messages, one message, consumer groups, composer
  projects/
    index.ts          projectsModule
    useProjectsWorkbench.tsx  Tabs, and everything done with files and projects
    useProjects.ts    The projects and the open folders of the tree (polled while it is shown)
    lib/documents.ts  The open files: CodeMirror views, drafts, saving, changes on disk
    lib/format.ts     Prettier, and the options of the project for it
    useRuns.ts        The run configurations, and which of them run
    lib/languageServers.ts  The connection to the language servers
    lib/languageFeatures.ts Completion, errors and hints in the editor
    useLanguage.tsx   Definition, references and rename
    components/RunDialog.tsx  The run configurations, drawn from the fields of their type
    tabs.ts           The "projects:file" tab kind
  terminal/
    index.ts          terminalPanel (a WorkbenchPanel, not a module with tabs)
    lib/terminalStore.ts The xterm terminals of the page and the stream that feeds them
  servers/
    index.ts          serversModule
    useServersWorkbench.tsx  Tabs, and creating, starting, stopping and deleting servers
    useServersCatalog.ts The servers and their states (polled while they are looked at)
    tabs.ts           The "servers:server" and "servers:overview" tab kinds
    components/       Side panel, overview, new server dialog, fields of a recipe, server and its log
  notes/
    index.ts          notesModule
    useNotesWorkbench.tsx  The notes tree, and what can be done with its items
    tabs.ts           The "notes:page" tab kind (only the page's id and title are stored)
    lib/              Autosave, open pages and drafts, drag and drop rules, editor extensions, export
    components/       Page editor (loaded on first use) and toolbar, tree, tasks, trash, versions
  chat/
    index.ts          chatModule
    useChatWorkbench.tsx  The list of chats, and attachments that arrive from other modules
    tabs.ts           The "chat:chat" tab kind (the chat's id, the draft and the chosen model)
    lib/              Open chats and their answers (outside React), models, code block actions
    components/       Chat view and Markdown (loaded on first use), composer, model picker, list
```

The web `load` module reads the HTTP client's data through the service API, not by importing the `http` module. When it creates HTTP collections and scenarios (JMeter import), it tells the `http` module to reload them through `core/lib/dataChanges.ts`; the `http` module tells it about its own changes the same way. Requests and scenarios are opened from load tests through `core/lib/openItem.ts`: the owner registers how it opens an item. The `database` and `migration` modules use both the same way: a table's menu opens a new migration, a run opens its table, and the migration screens reload the connections when they change. What both show (`SchemaPicker`, `databasesApi`) is in core.

### The module contract

A module is a `WorkbenchModule` (static description) plus a hook, `useWorkbench(shell)`, that returns the module's contributions to the window (`ModuleWorkbench`).

**Static (`WorkbenchModule`)**

- `tabKinds`: one `TabKindDefinition` per tab kind (`serialize`, `revive`, `dispose`, `detachBlocker`, `isBlank`).
- `createDefaultTab`: the tab shown when the window would otherwise be empty.
- `settingsSections`: pages in the Settings dialog.
- `About`: a section in the About dialog.

**Per render (`ModuleWorkbench`)**

- `owns(tab)`, `presentTab`, `renderTab`: what the module shows for its tabs.
- `tabMenu`, `canCloseTab`, `renameTab`, `newTab`.
- `menus` (File, View; the menu bar's File menu shows only the module whose sidebar panel is selected, while shortcuts and the command palette keep every module's entries; drawn in the title bar on Windows and Linux, and sent to the system menu bar on macOS by `useSystemMenuBar` and `apps/desktop/src/app-menu.cjs`), `sidebar` (label, icon, content), `statusBar`, `overlays` (the module's dialogs).
- `renderQuickOpen` and `searchPlaceholder` (Ctrl+P).
- `onTabsAdopted`: runs after tabs come back from a closed extra window.

**From the shell (`ShellApi`)**

The module receives the settings, the shared tab store, which tabs are visible, the shell's keyboard shortcuts, and the shared UI state: sidebar (`revealSidebar(moduleId)` shows the module's panel), Settings dialog and Quick Open.

### Sidebar and activity bar

With more than one sidebar panel the shell shows an activity bar at the left edge, with one icon per module. Clicking an icon shows that module's panel, and clicking the icon of the panel already shown hides the sidebar. The chosen panel is remembered. The panels are also listed in the View menu.

The "+" button of a tab group opens a new tab of the module that owns the group's active tab.

With the setting `tabsPerModule` (off by default) the tab bar shows only the tabs of the module whose panel is chosen. The store then works with a `scope`: each module has groups and an active tab of its own (`Layouts` in `lib/editorGroups.ts`, stored as `scopedGroups`), and opening or selecting a tab of another module switches to that module. The other tabs stay mounted, so queries, load tests and answers go on. `activeTabId` is null while the module has no tab. Extra windows always show all of their tabs. Open tabs with `addTab`, which tells the store the kind of the new tab.

### Tabs

All tabs live in one store, so groups, split view, pinning, ordering and "move to new window" work the same for every module. The stored workspace is `{ tabs, activeTabId, groups }`, with `scopedGroups` when it is used. Each tab kind writes and reads its own entry through `serialize` and `revive`. Entries of an unknown kind are dropped when the workspace is loaded.

Give tab kinds of new modules a namespaced name, such as `http:request`. A module must only act on its own tabs: filter the store's tabs with its `owns` check before treating them as its own type. The database kinds (`query`, `table`, `er`, `compare`, `activity`) keep their old names so existing workspaces still load.

## Shared packages

`packages/http-engine` holds what makes up an HTTP request and a test scenario, with no UI and no I/O: the request draft and its conversion to a send request, checks and saved values, pre-request scripts (QuickJS), the collection runner, the scenario engine (with database steps, conditions and retries), scenario reports and SQL parameter literals. Everything it needs from outside (sending, queries, scripts' requests, the saved requests) is passed in. The web app imports it from its TypeScript sources through the `source` export condition (set in `vite.config.ts`, `tsconfig.app.json` and the test script); the service imports the compiled `dist`, so build the package before the service.

## Data migration

`modules/migration` copies tables between two connections. Nothing in it depends on a pair of databases: each driver gives a `bulk` access (`modules/database/drivers/bulk`) with a reader and a writer, and types and values go through one neutral form.

- **Types** (`column-types.ts`): `parseType` reads a database's type name into a `ColumnType`, `renderType` writes it for another; `target-ddl.ts` makes the `CREATE TABLE` and indexes. A new database needs a case in both functions and a `BulkAccess`.
- **Mapping** (`selection.ts`, `rules.ts`): a `MigrationColumn` is a column of the target and where its value comes from. `selectionOf` turns the columns into the expressions to read, each once, and an `Origin` per column. Of a rule only the number of the case that holds is computed in the source (`CASE … THEN 0 … ELSE n END`); its value is put in by the service, so the cases need no common SQL type and fixed values are never part of an SQL text. What a user typed in a condition is checked against the column's type and written as a literal of the source (`literal`). `mappingProblem` refuses a mapping before anything is changed. Numbers of a target sequence (`sequences.ts`) are fetched per batch and put into the rows, so the bulk writers do not know about them; such a column never counts as a key for finding rows that are there. Saved mappings are in `migration_mappings` (migration 25); `withChoices` in the UI puts one on a table that was looked at again, by target column.
- **Values** (`values.ts`): numbers with many digits and all dates travel as text, so neither JavaScript's precision nor the computer's time zone changes them. `BulkAccess.select` wraps columns whose client library would return something else.
- **Readers and writers** have connections outside the browsing pools. A reader uses a server cursor or a stream; a writer saves each batch in one transaction and saves none of it when it throws (`PartialWriteError` when the table has no transactions). SQL Server batches stay under the 5,000 locks at which it locks the table, and Oracle does not use direct-path inserts, which lock it too. JDBC databases use a second Java process (`Bulk.java`, more memory, UTC so that no hour is skipped by daylight saving time), which ends with the last migration.
- **Copying** (`table-copy.ts`): a table with a unique whole-number key is split into ranges (`rangeKeyOf`; `RRN` on IBM i) that several lanes read in key order, each with one batch being read while another is written. The last key saved is kept per range, so a run goes on after a stop. After a crash the target may be a batch ahead of the saved state: ranges that had begun go on by skipping keys that are there. Tables read in one go start again when the run created or emptied them, else skip by the target's key, else cannot go on. A refused batch is halved until the refused rows are found.
- **Sequences**: Oracle takes the numbers in the `INSERT` itself (`BulkAccess.nextValue`, `BulkColumn.value`), as asking for them first costs round trips. The other databases, and `MERGE`, get them before each batch (`nextValues`).
- **Lookups** (`lookups.ts`): a value of another target table is found by a value of the source. A table of up to 2 million rows is read into memory before the copy opens its connections, which keeps the run within its limit; a larger one is asked for the values of each batch through the driver's pool. `lookupKey` is the form both sides are compared in, whatever their types. `copyOrder` puts a run's tables after those they look up, and a table is not copied while such a table is incomplete.
- **Fewer connections**: a lane that cannot open its reader or writer (`NotOpenedError`) gives its part back and ends, and the others go on. When no lane gets both, half as many are tried; a single one that fails ends the copy.
- **Connection limit**: `connectionShares` (`drivers/connection-limits.ts`) splits a profile's `maxConnections` into fixed shares for the pool, the Activity Monitor and migrations, so nothing waits for a connection that another part holds. A run gets its readers and writers in pairs when it starts (`parallelFor`), and is refused when not one pair is free: a reader without a writer would wait forever.
- **Live details** (`monitor.ts`): a `RunMonitor` per run keeps the open connections and what each is doing; `table-copy.ts` reports to it and never waits for it. Time spent reading and writing against waiting, weighted to about the last ten seconds, tells the slower side. Totals and peaks (`MigrationStats`) are saved with the run; the rest (`MigrationActivity`) exists only while it runs.
- **Runs** (`runs.service.ts`, `migration_runs`, migration 24): the definition and the state as JSON, saved every second and at each range; at most two at once. The UI polls `GET /migrations/runs/:id`. The last 500 are kept. Versions 0.0.29 and 0.0.30 also had update migrations: their runs and mappings (`kind` 'update', migration 26) stay in the database, but the service neither shows nor runs them.
- **Files** (`files.service.ts`): exported runs and mappings name their connections; an import maps them by id, else by name and type, and checks every definition with the DTO of the API.

## Load testing

A load test plan (`load_plans`, migration 17) names a scenario and holds its config: the profile (constant users for a time, or ramping stages), think time and thresholds. To run it the UI posts the plan's config with a bundle (`LoadBundle`): the scenario definition, its saved requests with what they inherit (auth and its OAuth token owner, pre-request scripts) and the collection and environment variables. The service runs it in-process with the engine's `LoadRunner` (`packages/http-engine/src/load-runner.ts`), one run at a time: each virtual user runs the scenario again and again, one iteration at a time with fresh run values and the next data row; requests go through `HttpClientService` (its agents, certificates, proxy and OAuth tokens) and database steps through `ConnectionQueryService` (without history). `LoadMetrics` keeps response times in log-scale buckets (about 2% precision, fixed memory), per step, overall and per second. A request counts as failed on an error, a failed check, or a 4xx/5xx status when the step does not check the status itself. Thresholds with "abort" stop the run as soon as they fail. `GET /load/runs/:id?after=<second>` serves a running run's state for polling; finished runs are saved with their timeline (the latest 30 per plan). `LoadSamples` (`load-samples.ts`) keeps the requests one by one within fixed limits (the first ones, then only failed ones) and masks secrets before keeping them: secret variables and auth values (sent as `secrets` in the bundle or read from its auth), sensitive headers and fields. They are saved with the run in `load_run_samples` (migration 18, compressed) and served by `GET /load/runs/:id/requests`. The status `passed` of a run without thresholds is shown as "Completed" (`runOutcome`).

### Command line

A run file (`packages/http-engine/src/run-file.ts`) is a load bundle with a name, the load config and the names of the secrets that were left out. `createRunFile` takes secret variables out of the bundle and turns literal secrets of auth settings into variables; a secret that a step saves itself is not asked for. `apps/local-service/src/cli` runs it with the engine and `HttpClientService`, without Nest's container, the database or the credential store: OAuth tokens stay in memory (owners named `tab-…`). `apps/desktop/scripts/build-cli.mjs` bundles it into one file, with the native modules left out. Everything it prints or writes goes through `secretReplacer`.

## Backup

`core/backup` copies the whole database (`Database.backup`), so a new table is included without further work. What a module keeps elsewhere it registers with `BackupRegistry`: entries of the credential store and folders in the data folder. **A module that adds one of these has to register it.** Tables with run results are listed in `HISTORY_TABLES`. The UI adds its settings (`apps/web/src/core/backup/settings.ts` lists the storage keys).

- **File** (`backup-file.ts`): a header, then gzipped information as JSON followed by the files, encrypted when there is a password. Credential store entries are only written with one.
- **Restore** (`pending-restore.ts`): the running service has the database open and caches keys, so a restore is only prepared (`restore.sqlite`, `restore.json` written last, secrets under `restore-pending-…` in the credential store) and made by `StorageService` at the next start. It first copies the current data to `before-restore-<time>.sqlite` and the secrets it replaces to `before-restore-<time>-…`. A failure leaves the data as it was; an interrupted restore is taken up again. The UI reads the outcome once and applies the settings. Migrations then bring an older backup up to date; a newer one is refused.
- The credential store is shared by every copy of the app on a computer (installed, portable, development), so restoring a backup with secrets in one of them replaces the key of the HTTP client's encrypted values for the others too.

## Notes

Notebooks hold sections, sections hold pages, and a page can have subpages (`notebooks`, `note_sections`, `note_pages`, migration 19). A page's content is the editor's document (Tiptap, ProseMirror JSON). On each save the service reads its plain text and tasks from it (`note-content.ts`) for search, task counts and the task list. Search compares text folded to lower case without accents (`foldText`; "İ", "I" and "ı" are the same letter).

- **Saving.** `PageSaver` (web, `lib/pageSaver.ts`) saves a moment after the last change, one save at a time, and tries again after an error. A save of the content names the `revision` it started from; when the service has a newer one it answers 409 and the user chooses which to keep. A save without a revision overwrites, and always keeps the replaced content as a version; other saves keep one at most every ten minutes (`note_page_versions`, the latest 50).
- **Windows.** `lib/openPages.ts` knows the pages open in the window. Unsaved changes are written to local storage when the window closes and restored when the page is next opened. Windows tell each other about changes over a `BroadcastChannel`; a page without unsaved changes loads again.
- **Task list.** A task is named by its position among the page's tasks and its text; checking it is refused when the text there is another one by then. The UI changes a page this way through `changePage`, which saves the page's open editor first and loads it again after.
- **New pages.** The UI chooses a page's id, so its tab opens at once while the page is created.
- **Images** are kept in `note_assets` and named by id in the document (`noteImage`); the UI fetches them with its session token. `<img>` tags of pasted HTML are dropped, so a page never loads anything from the web.
- **Trash.** Deleting sets `deleted_at` on the item only; what is in it is hidden with it. At start the service removes items deleted over 30 days ago, and images older than 7 days that no page or version uses.
- **Notes file** (`.tdpnotes`, `notes-file.ts`): gzipped JSON with `format: "tiger-developer-platform.notes"` and a `version`. It holds notebooks, sections or pages (a subpage names its page by index) with the editor's documents, and their images as base64. The service writes and reads it (`notes-transfer.service.ts`), up to 400 MB of JSON. An import checks everything in the file, runs in one transaction, and gives every item and image a new id, so it cannot change existing notes or refer to their images.

## AI assistance

"Fix with AI" explains a failed HTTP request and proposes changes. It is off until the user chooses a provider and turns it on.

- **Report** (web, `modules/http/lib/ai-report.ts`): the request, what was sent, the response or error, and the checks as plain text. `SecretHider` replaces secrets with numbered placeholders (`[[secret:1]]`): known values (auth fields, secret variables) wherever they appear, then fields, headers and patterns that look secret (`packages/http-engine/src/secrets.ts`, shared with the load test samples). The values stay in the web app. The text shown in the preview is exactly what is sent.
- **Call** (service, `modules/ai/`): `POST /ai/fix-request` adds the system prompt and the answer's JSON schema and asks the chosen provider, through the HTTP client's proxy and trusted CAs (the module imports `HttpFeatureModule` for that). The UI sends the provider and model it showed to the user, and the call is refused when the settings changed since. `TIGER_AI_BASE_URL` points the calls at another server for tests.
- **Providers** (`ai-providers.ts`): Anthropic is called with its SDK (`anthropic-client.ts`), GitHub Copilot with its SDK (see below), all others through the OpenAI-compatible chat completions API (`openai-client.ts`); all implement `AiClient`. To add a provider with such an API, add an entry to `AI_PROVIDERS` and its id to `AiProviderId`. Models of these providers are read from the provider, not listed in the code. When a model refuses the JSON schema, it is asked again with plain JSON, then with the prompt alone.
- **GitHub Copilot** (`modules/ai/copilot/`): `@microsoft/copilot-sdk` talks to a runtime process of about 240 MB, which is not part of the app. `pnpm-workspace.yaml` drops its platform packages; `CopilotRuntimeService` downloads the one for this system from npm (or a company registry) when the user asks, checks it against the SHA-512 pinned in the code, and unpacks it to `copilot/` in the data folder. The user signs in with a device code; the runtime keeps the token in the OS credential store, shared with the Copilot CLI. It is an agent, so each session turns off its tools, skills, plugins, memory and GitHub's MCP server (`ISOLATED`), every permission is refused, and each conversation is deleted. The SDK's `empty` mode would do the same, but it also disables the OS credential store, so sign-ins could not be saved. It gets the HTTP client's proxy, the system's CAs and the added ones, but no tokens from the environment, and stops after 5 minutes without use. After an update of the app that needs another version, the settings page asks the user to download it. To update the SDK, change its version in `package.json` and `RUNTIME_VERSION`, and the hashes in `RUNTIME_PACKAGES` (`npm view @microsoft/copilot-sdk-<platform>@<version> dist.integrity`).
- **Settings**: `ai_settings` holds the switches and the provider in use, `ai_providers` the model and address of each (migrations 20 and 21). Keys are in the OS credential store (`ai-<provider>-key`). A key saved for a server address is not used for another one. Credentials in the environment are not used.
- **Changes** (web, `modules/http/lib/ai-changes.ts`): the answer is a list of typed changes, not a new request. Each is checked against the request, and placeholders are filled in again when it is applied. The response is untrusted text that reaches the model, so nothing is applied without the user: a change that sends the request to another host is flagged and not selected, changes to checks are kept apart and not selected, and TLS settings cannot be changed at all.

The settings page is in `core/ai`, since the `http` and `chat` modules share the settings.

### AI chat

- **Storage**: `ai_chats` and `ai_chat_messages` (migration 22). The first message creates the chat under the id the web app chose. Attachments are stored with their message as they were sent: a text, or an image in base64 (`AiChatTurn.images`, which each client turns into its provider's format).
- **Asking**: `POST /ai/chats/:id/messages` saves the question, sends the whole conversation (`AiClient.chat`) and streams NDJSON events: `start`, `text`…, `end` with the saved answer. An answer that was stopped, cut or failed is saved with its status. It stops on `POST /ai/chats/:id/stop`, when the caller goes away, and when the chat is deleted. `replaceFrom` asks an earlier question again and removes what followed. The provider and model come with each question; its key is read from the credential store as for the settings.
- **Copilot** sessions are deleted after each answer, so the earlier conversation goes along in the prompt.
- **MCP servers**: `mcp/mcp.service.ts` is the client, on the official SDK. `ai_mcp_servers` (migration 23) holds the servers, with environment variables or headers encrypted by `SecretVault`; the API returns only their names, and a saved value is not reused for another command or origin. Programs start over stdio with the SDK's small default environment plus the `PATH` of the login shell (`login-path.ts`), as apps started from the Finder have a short one. Addresses are reached over Streamable HTTP, then SSE, with the HTTP client's dispatcher. A connection opens with the first use, closes after 30 idle minutes, and opens again when it was lost. Models often make several calls at once, which all wait: after "chat" or "always", `ChatService.release` answers those that are now allowed. What is allowed for a chat is kept in memory, per chat, server and its command or address: all tools with `readOnlyHint`, or a single other one.
- **Tool calls**: a question names its servers (`mcpServers`). `ChatService.toolsFor` offers their tools as `AiChatQuestion.tools`, under names every provider takes (`mcp-tools.ts`), and each client runs its provider's loop of calls and results, up to `MAX_TOOL_ROUNDS`; Copilot's runtime runs it on its own, with these tools only. Every call goes through `tools.run`, the one place that checks the policy: it streams a `tool` event with `asking`, waits for `POST /ai/chats/:id/tools/:callId`, and then calls the server. Stopping the answer ends a wait or a call. The calls are saved with the answer (`tools_json`) and shown at their `position` in its text. The next question carries the last answer's results, shortened; older ones are left out.
- **Work on this computer**: a question with `computer.folder` also offers the tools of `computer/computer-tools.ts`, through the same `toolsFor`. They run one after the other, as a command can need what the one before it did. `prepare` checks a call and says what it does before the user is asked. Commands and changes ask each time, and the service enforces it whatever decision arrives; reading files that are not hidden can be allowed for a chat and folder, in memory only. `work-folder.ts` resolves links before it compares a path with the folder. `run-command.ts` starts a shell in a session of its own, without a terminal or input and without the app's variables, streams the end of its output, and ends the whole process group on a stop or a timeout. The decision `stop` ends one call; the answer goes on.
- **Web**: `lib/openChats.ts` keeps messages and running answers outside React, so an answer goes on when its tab is hidden or closed. Answers are untrusted text: `Markdown.tsx` turns Marked's tokens into React elements, shows HTML as text, and never loads images (they become links).
- **Other modules**: `core/ai/chatLink.ts` connects them without imports. A module registers what can be attached (`sources`) and what it can do with an answer (`openSql`, `showChanges`, `openCurl`, `saveNote`); `attachToChat` adds an attachment to the chat on screen or a new one, with a prompt if one is given, and never sends it. The `database` module attaches structure only (`lib/chatAttachments.ts`), the `http` module the same report as "Fix with AI", with secrets hidden, the `load` module a run's figures and messages (`lib/aiReport.ts`), and the `notes` module a page as Markdown.
- **Changes to a query**: an attached query carries the id of its tab (`tabId`, kept with the message but not sent to the provider). "Show Changes" puts the suggested SQL into that tab: `withSuggestion` (`database/lib/sqlSuggestion.ts`) replaces the statements it stands for and keeps the rest, and `SqlReview` shows the difference with `@codemirror/merge`. A review is not stored; the query changes only when it is applied, as one step that can be undone.
- **Prompts**: `core/ai/prompts.ts` holds the built-in prompts and the user's list in local storage, each with a topic that decides where it is offered.
- **Files** (`chat/lib/attachFile.ts`) are read in the browser: text through `core/lib/textFile.ts`, shortened in the middle, and images scaled to 2000 pixels. An image that is not sent yet is not stored with its tab.
- **Notes**: `notes/lib/fromMarkdown.ts` turns an answer into a page's document, the reverse of `lib/markdown.ts`.

## Messaging

The API, the contracts and the screens speak of *destinations* (a topic or a queue), messages and groups, not of Kafka. Everything about one system is in its driver (`MessagingDriver`), and `capabilities` tells the screens what it has: partitions, groups, keys, places to start from, whether topics or queues can be created (the driver's `create`), and a warning when looking at messages changes something in the broker (`readWarning`; the messages are then not read before the user asks for it).

To add a system: write its driver, add it to `MESSAGING_DRIVERS`, extend `MessagingSystem` and the settings type in the contracts, and give the connection dialog the fields of its settings (like `KafkaFields`). `NewTopicDialog` has the fields of Kafka; a system that creates something else needs its own.

- **Connections** (`messaging_connections`, migration 27): settings as JSON, checked by the driver; secrets encrypted with a vault of their own (`messaging-vault-key`). The API only returns their names. When saving, a secret that is not sent stays, and an empty one is removed. Read-only connections are refused in the controller, before any driver.
- **Looking without consuming** (`kafka/`): records are fetched by partition and offset, without a group and without commits. Each request opens its own client and closes it again. `log-reader.ts` merges the partitions by time; as Kafka only reads forward, the newest messages are read in windows that go back from the end. What was read but not shown is read again for the next page, whose cursor holds the open offset ranges. A search stops after 8 seconds and can go on from there.
- **Live view**: `POST …/tail` answers with NDJSON until the UI closes the connection.
- **Values** (`message-data.ts`): text when the bytes are readable UTF-8, otherwise base64, so sending a message again gives the same bytes. Lists carry the first 64 KB of a value; `GET …/message` gives all of it, which is used before a long message is edited or sent back.
- **Failures** (`failure.ts`): reads why a message failed from the headers of Spring Kafka, Kafka Connect and common names, and which headers to leave out when it is sent back.
- **The client**: `@platformatic/kafka`, loaded with the first use. `pnpm-workspace.yaml` leaves out its optional native and Protobuf packages, and the packaging script bundles its WebAssembly (`@platformatic/wasm-utils/bundled`). Messages are sent with its `compatibilityPartitioner`, as its default one does not choose the partitions Java clients do.

## Servers

Everything about one kind of server is in its recipe (`ServerRecipe`): which versions there are, where their files and checksums are, what is prepared before a start, the command, when it is ready, how to stop it, the level of a log line, and the values to connect with. The recipe also declares its settings (`product.fields`). The API, the process handling and the screens, forms included, are built from that and name no server.

To add a server: write its recipe and add it to `SERVER_RECIPES` in `servers-feature.module.ts`. In the web app only its icon and color are chosen (`components/ui.tsx`); without them it gets the general ones.

- **Files** are in `servers/` of the data folder. `software/<product>-<version>` holds the program, shared by all servers of that version and never written to; it is unpacked in `work/` and moved there when it is complete and checked. `data/<id>` belongs to one server: its configuration, its log and its data (in `data`).
- **Installations of the user** (`managed_servers.home`, migration 29): `SoftwareService.findInstallation` accepts the folder, one inside it such as `bin`, or one around it, and the recipe checks it and reads its version. It is looked at again at every start, as it may have been updated, and is never written to or deleted. `changeProgram` gives a server another source (a version, an archive or an installation) and keeps its data; files of the app that no server uses any more are deleted with the next server of that product.
- **Companions**: `prepare` of a recipe may return a second program (`ServerCompanion`) that has to run first, as ZooKeeper does for Kafka before 3.3. It starts before the server and stops after it; after a crash of the app it stays a few seconds longer, so that the server can sign off.
- **Settings** (`managed_servers`, migration 28) are JSON, checked against the fields of the recipe; secrets are encrypted with a vault of their own (`servers-vault-key`). Configuration files are written anew at every start. Lines of the user come after those of the app and win, except for the names in `reserved`.
- **No server outlives the app.** When the service closes, it stops them all. For a crash, each program runs next to a small shell that holds a pipe from the service and stops the program when the pipe closes. On Windows, Node.js puts child processes in a job that ends with it.
- **Starting** answers at once; the state (`installing`, `starting`, `running`, `stopping`, `stopped`, `failed`) tells how it goes. A server is running when its port is open and the recipe's `ready` agrees. The running program is compared with the saved settings to tell that a restart is needed.
- **Log**: every line has a number, and the UI asks for those after the last one it has.
- **Kafka** runs as a single KRaft process, and before 3.3 as a broker with its own ZooKeeper, started with the bundled Java directly, without its scripts. **PostgreSQL** gets UTF-8 and a locale that does not depend on the system.

## Projects

`projects` (migration 30) holds name, folder and collection. Paths in the API are relative to the project, with "/"; `ProjectFiles.resolve` refuses any part that could lead out of it. Links in a project are followed, but deleting one deletes only the link. Like the terminal, the API needs a session token.

- **Files** travel as base64, so the service knows nothing of encodings: `lib/encoding.ts` decodes and encodes. `version` is a hash of the contents, `stamp` the time and size. A save names the version it began with; if the file is another one by then the answer is 409 with `FILE_CHANGED`, and the editor shows the choice. Files are written in place, which keeps permissions and links.
- **Open files** live in `lib/documents.ts`, outside of React, by tab id. Tabs hold a `draft` of unsaved text (up to 300,000 characters), written with the workspace; `serialize` takes the current one. Every two seconds the stamps of the open files are compared.
- **Languages** are loaded when the first file of them opens. To add one: `lib/languages.ts`.
- **Quick Open**: a module can have its own palette (`renderQuickOpen`); the one of the selected sidebar panel is shown. Commands (">") are always in that of the module with the default tab (`database`).
- **Trash**: moving to it needs Electron (`tiger:trash` in `main.cjs`). Where it fails, the user is asked before the service deletes for good.
- **Open in Terminal** goes through the shell (`ShellApi.openTerminal`), as modules do not know the panel.
- **Formatting** runs in the page, with Prettier loaded when it is first used. Its Java parser is WebAssembly in files of its own, which is why the content security policy has `connect-src 'self'`.

## Running programs

`run_configurations` (migration 31) holds the project, the type and the settings of a run; arguments, variables and options are encrypted (`run-vault-key`). A `RunRecipe` is one kind of program: the fields of its settings (`RunType.fields`), what can be run (`targets`), `run`, and optionally the `toolchains` it runs with.

- **To add a language**, such as Python or Node.js: write a recipe and add it to `RUN_RECIPES` in `run-feature.module.ts`. Configurations, arguments, environment, the dialog and the API are the same for all. For the button beside a line, add a pattern to `lib/runLines.ts` of the web module; the service decides what really can be run.
- **A run is a task of the terminal** (`TerminalsService.startTask`): a terminal without a shell, in which the steps of the recipe run one after the other. Run again puts a new terminal in the place of the old one. The page shows it with `ShellApi.showTerminal`; extra windows have no panel, so nothing can be run there.
- **Java**: the build gives a class path, and `java` is then started directly, so arguments, signals and input reach the program itself. Maven and Gradle are asked for the class path of the module; `javac` is used where there is neither.
- **JDKs** are downloaded to `toolchains/` of the data folder by `SoftwareStore` (`core/software`), which the servers use too.

## Language servers

Completion and errors come from programs that speak the Language Server Protocol. The service starts them and passes their messages on; the editor speaks the protocol itself, with `@codemirror/lsp-client`.

- **To add a language**: write a `LanguageRecipe` (its file endings, how the server is started, its settings) and add it to `LANGUAGE_RECIPES`.
- **A session** is one server for one project and language. Every open document of every window is a client of its own; the server sees one. Where two clients have different texts of one file, the one that asked last is the owner of the text, and errors go only to those whose text is the one that was checked.
- **Trust**: a recipe with `type.trust` starts only for projects with `projects.trusted` (migration 32); the service checks it, not only the page.
- **Ending**: five minutes after the last document, with the service, or after three crashes in five minutes (state `failed`, which can be tried again).
- **Files**: changes on disk are watched by the service and told to the server. Sources of libraries are read only from places the server itself has named.
- **Where they come from**: `TIGER_LANGUAGE_DIR`, set by `main.cjs`; `scripts/language.mjs` puts TypeScript and the Java server there. The Java server runs on the bundled Java 21. Its version is fixed in `vendor/language/language.lock.json`: **1.61.0 is the last one that runs on Java 21**, later ones need 25. Its data is in `language/java` of the data folder; nothing is written into projects, except the `.gradle` folder of Gradle itself.

## Terminal

The terminal is a `WorkbenchPanel`, given to the workbench in `src/App.tsx`. The workbench draws the panel, its handle, button and shortcut (`usePanel.ts`); what is in it comes from `modules/terminal`. Extra windows do not have it.

- **Shells** run in the service with `node-pty`, which is vendored and used with its prebuilt binaries. It is the 1.2 beta, as 1.1 has none for Linux. The package is kept outside of the asar archive: macOS starts its `spawn-helper`, and on Windows it starts a thread from a file of its own.
- **Output** of all terminals goes through one NDJSON stream (`GET /terminals/events`), as a browser opens only six connections to an address. It starts with what each terminal has shown so far (the last million characters), so a page that loads again goes on where it was. While that is drawn, what xterm answers is not sent to the shell.
- **Back pressure**: the page reads on when it has drawn enough, the service then pauses the shell, and the program waits.
- **Input** is sent by one request at a time (`inputQueue.ts`), which keeps its order.
- **Ending**: the page (`GET /terminals/running`) and, before the app quits or an update is installed, the main process (`askAboutTerminals`) ask about running programs. On macOS and Linux that is the foreground group of the terminal, on Windows a process below the shell.
- **Access**: without a session token, as in a service started alone in development, no terminal opens.

## Adding a module

1. Service: create `src/modules/<name>/<name>-feature.module.ts` and add it to `FEATURE_MODULES`.
2. Shared types: add them to `packages/contracts`. Logic the UI and the service both run goes in a package of its own, like `packages/http-engine`.
3. Web: create `src/modules/<name>/index.ts` that exports a `WorkbenchModule`. Add it to `MODULES` and call its `useWorkbench` in `useModules` (`src/App.tsx`).

## Next steps

These are known limits of the current split:

- **Quick Open.** One module renders Quick Open. Split it into providers that each module contributes, so results from all modules appear together.
- **Settings and shortcuts.** `AppSettings` and the shortcut list still hold database-specific fields (row limits, formatting, snippets). Give each module its own settings slice and shortcut definitions.
- **Storage migrations.** The service has a single `user_version` migration chain, shared by all modules (the HTTP tables are migrations 9 and 10). Give each module its own migrations, tracked per module.
- **Contracts.** `packages/contracts` is one file. Split it by module.
- **HTTP client.** Multipart files chosen in the desktop app are stored by path and read by the service when the request is sent; in the browser there is no path, so the file is kept in memory and sent as base64 (it must be chosen again after a reload).

The app's own export file (`lib/transfer.ts`, `.tdp-http.json`) has `format: "tiger-developer-platform.http"` and a `version`, like the database module's connections file. It holds collections (variables, auth, folders and requests as the normalized request draft, so nothing is lost) and environments; a folder is exported as a collection with the auth its requests inherit. Secret variable values and auth secrets are left empty unless the user asks for them, and the file records which. Import refuses a newer `version`, normalizes every request with `createRequest`, and creates environments before collections through the same endpoints as Postman imports. Postman export (`lib/postman-export.ts`) writes Collection v2.1 and environment files from the loaded tree, in the shape the importer reads back (redirect and TLS settings go to `protocolProfileBehavior`; timeouts have no Postman field). Secret values and auth secrets are exported empty unless the user asks for them; `{{variable}}` references are kept.

Cancelling: the web app aborts its call to `POST /http/send`; the controller sees the connection close before the response is written and aborts the outgoing request (also while its body is read), which then ends with 499 instead of running until its timeout.

GET requests may have a body (HEAD may not). fetch refuses one, so the service sends those through undici's `request` with the same dispatcher (certificates, CAs), its redirect interceptor and the same timeout and cancel signal; copied cURL commands get `-X GET` so curl does not turn them into POST.

Checks and variable saves (`lib/tests.ts`) are part of a request (`tests`, `extracts`) and run in the web app on each response. They are declarative rather than scripts, so an imported collection cannot run code in the app (which holds the service session token). A check reads the status, time, a header, a JSON path (`data.items[0].id`, `items[-1]`, `items.length`) or the body text and compares it; expected values take `{{variables}}` and are read as JSON when they are JSON. A save writes the value into the active environment or the request's collection, keeping the variable's place and secret flag. The response panel lists the results. GraphQL (`lib/graphql.ts`, `GraphqlEditor`) is a body mode: the draft keeps `graphql: {query, variables}` and the body is built as JSON when sending, so variables, auth, proxy, certificates, checks and the runner work as for any request. Variables that are not a JSON object stop the request before it is sent. The schema explorer sends the standard introspection query to the request's address with its headers and auth and keeps the parsed schema on the tab in memory. cURL bodies made of only `query`, `variables` and `operationName` are imported as GraphQL, and Postman's `graphql` body mode maps both ways.

WebSocket connections run in the service (`websocket/http-websocket.service.ts`, undici's WebSocket) so headers, OAuth, client certificates, trusted CAs and the proxy apply as for requests; through a proxy, upgrades always use a CONNECT tunnel. `POST /http/websocket` opens one and answers with an NDJSON stream of its events (`open` with the connection id, `message` in both directions, `error`, `close`) that ends when it closes; the connection closes when the app stops reading. Messages are sent with `POST /http/websocket/:id/send` and the connection closed with `/close`. In the web app a WebSocket tab (`useWebSockets`, `WebSocketView`, `lib/websocket.ts`) is a second tab kind of the HTTP module; it keeps its settings with the workspace but is not saved in collections, and its log (the last 2000 lines) stays in memory.

The collection runner (`lib/runner.ts`, `RunnerDialog`) sends the requests under a collection or folder depth first in their saved order, through the same service endpoint and with the same inherited auth as single requests. It starts from the collection and active environment variables and adds each saved value to them, so later requests see it; the saved values are also written back unless the user turns that off. Stopping cancels the request in flight. Postman export writes them as a test script (`pm.test`, `pm.environment.set`) whose first line keeps the rows, so an import back restores them; other Postman scripts are still left out.

Next steps for the module: OAuth 2.0 ID token details.
