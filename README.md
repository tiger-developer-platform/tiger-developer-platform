<p align="center">
  <img src="apps/desktop/build-resources/icon.png" alt="Tiger Developer Platform" width="112" />
</p>

<h1 align="center">Tiger Developer Platform</h1>

<p align="center">
  A desktop toolkit for developers: a database client, data migration, an HTTP client, load testing, messaging, local servers, a project explorer, notes and AI chat in one fast, local-first app.
</p>

<p align="center">
  <a href="https://github.com/tiger-developer-platform/tiger-developer-platform/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/tiger-developer-platform/tiger-developer-platform?label=release" /></a>
  <a href="https://github.com/tiger-developer-platform/tiger-developer-platform/actions/workflows/release.yml"><img alt="Release build" src="https://img.shields.io/github/actions/workflow/status/tiger-developer-platform/tiger-developer-platform/release.yml?label=build" /></a>
  <img alt="Platforms" src="https://img.shields.io/badge/platforms-Windows%20%7C%20macOS%20%7C%20Linux-informational" />
</p>

<p align="center">
  <a href="#download">Download</a> ·
  <a href="#databases">Databases</a> ·
  <a href="#data-migration">Data migration</a> ·
  <a href="#http-client">HTTP client</a> ·
  <a href="#load-testing">Load testing</a> ·
  <a href="#messaging">Messaging</a> ·
  <a href="#servers">Servers</a> ·
  <a href="#projects">Projects</a> ·
  <a href="#terminal">Terminal</a> ·
  <a href="#notes">Notes</a> ·
  <a href="#ai-chat">AI chat</a> ·
  <a href="#security-and-privacy">Security</a> ·
  <a href="DEVELOPMENT.md">Development</a> ·
  <a href="ARCHITECTURE.md">Architecture</a>
</p>

---

## Overview

Tiger Developer Platform brings the tools developers reach for every day into one desktop app:

- **Projects**: the folders of your source code in collections, with a file tree, an editor with code completion for JavaScript, TypeScript, React and Java, a formatter, and your Java programs run with one click.
- **Databases**: a SQL and MongoDB client for PostgreSQL, MySQL, MariaDB, SQLite, SQL Server, Oracle, IBM i (AS400), Db2 for LUW, ClickHouse and MongoDB, with an editor, a data viewer, schema tools and safe editing.
- **Data migration**: copies tables between any two SQL databases, with preview, stop and go on, and history.
- **HTTP client**: requests, collections, environments, OAuth 2.0, pre-request scripts, response checks, GraphQL, WebSocket, a collection runner and API test scenarios.
- **Load testing**: HTTP test scenarios run by many virtual users at once, with live response times, throughput and errors, thresholds, run history and comparison, and JMeter test plan import. Scenarios and load tests also run [from the command line](#command-line).
- **Messaging**: Apache Kafka topics, messages and consumer groups: look at messages without consuming them, follow new ones live, send, and return failed messages to where they came from.
- **Servers**: installs Apache Kafka and PostgreSQL in the version you choose, or uses the ones you already have, starts and stops them with one click, and shows their logs live. Without Docker.
- **Terminal**: the shells of your computer, such as PowerShell, CMD, Git Bash, WSL, zsh or bash, in tabs at the bottom of the window.
- **Notes**: notebooks with sections of rich-text pages, with task lists, tables, code and images.
- **AI chat** (optional): ask the model of your choice about your queries, schemas, requests, load tests, notes and files, with your own account or a model on your computer.

What you open from any tool sits side by side in one row of tabs. If you prefer to see only the tabs of the tool you are in, turn on **Settings → Appearance → Show only the tabs of the selected module**; the other tabs stay open and come back when you switch to their tool.

Everything runs on your machine. Connections, requests and history are stored locally, secrets are kept encrypted or in the OS credential store, and requests are sent by a local service, so browser CORS rules do not apply.

## Download

Get the latest version from [GitHub Releases](https://github.com/tiger-developer-platform/tiger-developer-platform/releases/latest).

| Platform | Package | Updates |
|---|---|---|
| Windows x64 | `Tiger-Developer-Platform-Setup-<version>-x64.exe` (installer) | Automatic, installed on restart |
| Windows x64 | `Tiger-Developer-Platform-Portable-<version>-x64.exe`, `…-x64-win.zip` | Notified, with a download link |
| macOS (Apple silicon) | `Tiger-Developer-Platform-<version>-arm64.dmg` | Notified, with a download link |
| macOS (Intel) | `Tiger-Developer-Platform-<version>-x64.dmg` | Notified, with a download link |
| Linux x64 | `Tiger-Developer-Platform-<version>-x86_64.AppImage` | Automatic, installed on restart |

The release also has `tiger-cli.cjs`, which runs exported tests [from the command line](#command-line).

The app checks for updates at startup, every six hours and from **Help → Check for Updates…**. Java is bundled: you do not need to install it.

> [!NOTE]
> The macOS build is not notarized yet, so macOS asks for confirmation on first launch: allow it under **System Settings → Privacy & Security → Open Anyway**. The Windows portable build keeps its data in a `Tiger Developer Platform Data` folder next to the executable.

## Databases

### Supported databases

| Feature | PostgreSQL | MySQL / MariaDB | SQLite | SQL Server | Oracle | IBM i | Db2 for LUW | ClickHouse |
|---|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|
| Row editing | ✓ | ✓ | ✓ | ✓ | ✓ | ✓¹ | ✓ | — |
| Query cancel / timeout | ✓ | ✓ | — | ✓ | ✓ | ✓ | ✓ | ✓ |
| Functions / procedures | ✓ | ✓ | — | ✓ | ✓ | ✓ | ✓ | — |
| EXPLAIN | ✓ | ✓ | ✓ | ✓ | ✓ | — | — | ✓ |
| SSL | ✓ | ✓ | — | ✓ | ✓ (TCPS) | ✓ | ✓ | ✓ (HTTPS) |
| SSH tunnel | ✓ | ✓ | — | ✓ | ✓ | ✓ | ✓ | ✓ |
| Default port | 5432 | 3306 | — | 1433 | 1521 | 8471 | 50000 | 8123 |

¹ Uses commitment control; tables must be journaled.

MongoDB is supported with mongosh syntax; see [Database notes](#database-notes). Other databases can be reached through your own JDBC drivers.

### Features

- **Connections**: a connection test before saving, SSL, SSH tunnels (password or private key), environment labels (Development, Test, Staging, Production) and read-only connections enforced by the service.
- **SQL editor**: context-aware completion, formatting, snippets, parameterized queries (`:name`, `?`), statement-by-statement script runs, error locations, a default schema per tab, configurable shortcuts, and opening and saving `.sql` files.
- **Safety**: confirmation of risky statements and a row-count preview before `UPDATE` and `DELETE` (always on production connections), and an optional manual transaction mode with Commit and Rollback.
- **Results**: range selection with summary statistics, search, a viewer for JSON, XML and binary values, copying in several formats, multiple result sets, configurable formats for dates and numbers, and export to CSV, Excel, JSON, SQL and Markdown.
- **Editing results**: when a `SELECT` reads one table and includes its primary key, rows can be edited in place (F2) or in a side panel; changes are saved in one transaction. **Delete row** below the result deletes the selected rows after showing them.
- **Selecting and copying**: a click on a row number selects the whole row; drag or Shift selects several, and Ctrl (⌘ on macOS) adds single ones. Ctrl+C copies them so that they can be pasted into Excel and other programs, Ctrl+Shift+C with the column names.
- **Running time**: a running statement shows how long it has been running.
- **Data viewer**: paging, sorting, filtering, inserting, updating and deleting rows, foreign-key navigation, CSV and Excel import, and streaming export of whole tables.
- **Schema tools**: structure, DDL, a table designer, ER diagrams, EXPLAIN plan trees, schema comparison with sync scripts, and an activity monitor for sessions and locks.
- **IBM i programs**: call RPG, COBOL and CL programs from their PCML and see why a call fails; see [Calling IBM i programs](#calling-ibm-i-programs).
- **JDBC drivers**: add drivers from Maven Central (checksums verified) or from local `.jar` files; each driver loads in its own class loader.

### Calling IBM i programs

Right-click an IBM i connection and choose **Call Program (PCML)…**. Paste the PCML of the program or open its file: the library, the program and a field for each input parameter are filled in from it. Enter the values and press **Call** (Ctrl+Enter).

- **Response** shows the output values, and arrays as a table without their empty rows. A value that does not fit its type does not stop the rest: it is red, shows its bytes, and the place (array, row and field) is named above. Empty rows whose number fields were never filled are reported too, because a Java program reading them gets a `NumberFormatException` although the call succeeded.
- **Messages** and **Job log** show what the system said during the call, with the help text and the program, procedure and statement an error came from. The likely cause is shown on top.
- Values that do not fit their parameter (too long, too many digits, a character the CCSID does not have) are marked before the program is called.
- **Library list** replaces the user's library list for the call, and **CCSID** the character set of text (1026 for Turkish). When a program does not finish within the **time limit**, its job is looked up to see what it waits for, such as a lock.

The program really runs and may change data: production connections ask first, and read-only connections cannot call programs. Each call uses a new connection to the sign-on and remote command servers (ports 449, 8476 and 8475; with TLS 9476 and 9475), which a firewall may have to allow; SSH tunnels are not supported. Service programs and the PCML attributes `offset`, `boundary`, `minvrm` and `maxvrm` are not supported yet.

### Database notes

<details>
<summary><strong>Oracle</strong></summary>

Uses the `oracledb` Thin driver, so Oracle Instant Client is not required (Oracle 12.1 or later). PL/SQL blocks end with a line containing only `/`.
</details>

<details>
<summary><strong>IBM i (AS400)</strong></summary>

Uses JTOpen (jt400). SQL PL blocks end with a line containing only `/`. EXPLAIN is not supported.
</details>

<details>
<summary><strong>Db2 for LUW</strong></summary>

Uses the IBM Data Server Driver for JDBC (`com.ibm.db2:jcc`), which IBM licenses and which is not bundled. Add it under **Drivers** (from Maven Central or as `db2jcc4.jar`); a Db2 connection without a selected driver uses the most recently changed Db2 driver. The explorer reads the SYSCAT catalog views and table DDL is built from the catalog. SQL PL blocks end with a line containing only `/`. EXPLAIN is not supported yet.
</details>

<details>
<summary><strong>DDL formatting</strong></summary>

DDL from database generators (Oracle `DBMS_METADATA`, IBM i `GENERATE_SQL`, ClickHouse, SQLite) is re-indented with one column or constraint per line. Views, triggers and routines keep their source text.
</details>

<details>
<summary><strong>MongoDB</strong></summary>

- **Queries** use mongosh syntax, for example `db.users.find({ age: { $gt: 30 } }).sort({ name: 1 }).limit(20)`, `db.orders.aggregate([...])`, `db.runCommand({ dbStats: 1 })` and `show collections`. Commands are parsed, not evaluated, so variables and JavaScript expressions are not supported. Arguments may use BSON helpers such as `ObjectId()`, `ISODate()` and `NumberLong()`.
- **Explorer**: databases appear as schemas and collections as tables; the structure view infers fields from sample documents.
- **Editing**: the data viewer pages, sorts and filters documents and edits them by `_id`. Edited values keep the type the field already has (ObjectId, date, number…), a literal such as `NumberLong(5)` is taken as written, and changes run in one transaction on replica sets. The result of a single `find()` or `findOne()` can be edited in place when it returns `_id` and uses no projection beyond plain inclusion or exclusion.
- **Editor**: completion of collections, methods, field names (from sample documents), `$` operators and `$field` paths; formatting with Prettier-style line breaks.
- **Explain** shows the winning plan for find, aggregate, count, distinct, update and delete without running them. Running queries can be cancelled, and the activity monitor lists running operations and stops them with `killOp` (users without the `inprog` privilege see only their own).
- **Views**: documents can be shown as a table or as a read-only tree (key, value, BSON type).
- Read-only connections allow only read commands. Atlas clusters connect through the DNS seed list (`mongodb+srv`) option. Import, full-table export, ER diagrams and schema comparison are not available for MongoDB yet.
</details>

## Data migration

A tool of its own in the left bar. It copies tables from one database to another, for example from IBM i to Oracle, and creates the missing ones. The panel lists recent runs and saved mappings; **New** at its bottom left starts a migration. So do **Migration** below the database explorer and **Copy to Another Database…** on a table or schema.

### Copying tables

1. Choose where the data comes from and where it goes, and select the tables. A query can be a source too.
2. The rows go to the table of the same name. To choose another one, click the name after the arrow (`CUSTPF → …`): it lists the tables of the target schema, and a name that is not there makes a new table.
   A table that is missing in the target gets a `CREATE TABLE` with fitting types. Edit it if you like and press **Create table**, or **Create … missing tables** for all of them. Tables left as they are get created when the migration starts. A table that exists can be added to, emptied first, or dropped and created again.
3. Under **Mapping**, every column of the target shows where its value comes from. Columns of the same name are matched; change any of them to:
   - another **source column**; one column can fill several. The sparkle button has the usual conversions, such as a date kept as the number `20240131`.
   - a **rule**: "if STATUS is A then true, otherwise false", with as many cases and conditions as needed, on any column. A row without a value counts as "is not A".
   - a **fixed value** for every row, or an **SQL expression** of the source database (the table is called `T`).
   - the next number of a **sequence** in the target schema (PostgreSQL, Oracle, SQL Server, Db2, IBM i), listed for number and key columns.
   - a **lookup in target**: a value from a row of another target table, such as the new ID of the parent row. Choose the table, its column to compare, the source column it must be equal to, and the column to take: `APP_POLICY_ENTRY.ID where TEMP_DATA_REFERENCE_NUMBER is O100KRFN`. Numbers are compared by value, texts exactly but without blanks at the end. A row whose value is not found is rejected, or gets NULL if you choose so; one whose value fits several rows with different results is always rejected.

   Parent tables must be copied before the rows that look them up. Within one migration this happens by itself.

   For an ID, copy the source's column when other tables point to it. For new numbers, choose a sequence, or leave the column as **Numbered by the database** where the target has an identity, auto-increment or sequence default. Copied again, the same rows then get new numbers and are there twice. After copying the source's own IDs, move the target's counter past the highest one yourself.

   Columns left empty get their default. Those that need a value are red. In rules and fixed values, `true` and `false` are written the way the column holds them: 1 and 0 in a number, `Y` and `N` in a one-letter text.
4. Write a condition under **Condition & Preview** to copy only some rows, and look at the result: for rules and expressions the old value is shown beside the new one.
5. Start. The run goes on in the background, also when its tab is closed. A stopped or failed run is found under **History** and goes on where it was, also after the app was closed.

**Mappings** keeps a mapping under a name. Used again, it takes the connections chosen on the screen, so that what was tried in a test database can be run in production; there it never empties or drops a table by itself.

### Good to know

**Speed.** Tables under about 50,000 rows are read by one connection. A larger table with a single-column number key (or, on IBM i, any table with one member) is read in parts by several connections at once; others are read in one go. Rows are written the way each database loads fastest: `COPY` on PostgreSQL, multi-row `INSERT` on MySQL, array binding on Oracle, JSON rowsets on SQL Server, JDBC batches on IBM i and Db2. Indexes are created after the rows. Foreign keys, triggers, defaults and identity settings are not copied.

**Locks.** The source is only read, over connections of its own and in a way that takes no row locks where the database allows it: without commitment control on IBM i, from row versions on Oracle, PostgreSQL and MySQL, and on SQL Server when snapshot isolation is on. Otherwise SQL Server and Db2 take short shared locks, unless **Read uncommitted rows** is on. The target gets short transactions (**Rows per commit**), so no lock is held for long; emptying or dropping a table locks it for a moment. A **speed limit** spares a system people are working on.

**Details**, below the tables of a run, shows what it is doing: the connections open on each side with their session numbers, whether each one reads, writes or waits, which side is the slower one, the speed of reading and of writing (now, over the whole run, and what each side could do without waiting for the other), the amount of data, the time a batch takes, and batches written again after a lock. If the target is the slower side, reading faster does not help; more **parallel connections** help only while the target can take them.

**Connections.** A run opens up to **parallel connections** on each side, and the explorer and query tabs up to 5 more. Databases may limit the sessions of a user (`ORA-02391` on Oracle, `SESSIONS_PER_USER`): the details show the limit where the user may see it. When some connections cannot be opened, the copy goes on with those that could and says so under the table. If you reach the limit, set a **Connection limit** in the settings of the connection, below what the database allows and leaving room for other programs of the same user. The app then never keeps more open there: up to half (at most 5) are for the explorer and query tabs, one is for the Activity Monitor, and data migrations share the rest, running with fewer parallel connections when needed. With a limit of 10, a migration gets 4 per side, or 2 when it copies within one connection. Cancelling a query can open one more for a moment. The limit is per saved connection: two that sign in as the same user add up.

**What to expect.** Parts of a table are read at different moments, so rows changed during a long copy may be copied in their old or new state. Copy while the source is quiet, or run again with **Update** for rows whose key is there already. Rows the target refuses stop the table, or are listed and left out up to the number you allow. For Oracle, an empty text in a `NOT NULL` column becomes a single space, because Oracle treats empty text as `NULL`. MongoDB is not supported.

### History, export and import

**History** lists the last 500 runs with their result, rows, refused rows, speed, time and error, and can be searched and filtered. Open a run to see its details or go on with it, or use its settings for a new one. **Export** saves the selected runs, or from the panel the saved mappings, to a file for a colleague or another computer. **Import** adds them there and finds the connections by name and type; a run from a file can be used again, but not continued. The file has no passwords or addresses, but it does have the names of connections, tables and columns, conditions, and rows the target refused.

## HTTP client

- **Requests**: query parameters, headers, and JSON, text, form or multipart bodies (with file uploads, on GET requests too).
- **Request settings**: timeout, HTTP/2, redirects (maximum number, keeping the original method, keeping the Authorization header on other hosts), automatic URL encoding, certificate checks, TLS versions and cipher suites. They carry over to and from Postman and cURL.
- **Auth**: Bearer, Basic, API key and OAuth 2.0 (authorization code with PKCE, device code, client credentials and password grants, with automatic token refresh). Collections and folders can set auth that their requests inherit.
- **Pre-request scripts**: JavaScript on a request, a folder or a collection, run in that order before each send. Scripts can fetch a token with `tdp.sendRequest` and keep it until it expires, set variables, headers, query parameters or the body, and sign requests with `tdp.crypto` (SHA and HMAC). The API is also available under its Postman name `pm`, so Postman scripts run unchanged. Output appears in a Console tab.
- **Responses**: status, timing, size, formatted JSON, headers and images, with saving to a file.
- **Checks and variables**: checks on every response (status, time, a header, a JSON path such as `data.items[0].id`, or the body, compared with equals, contains, exists, less or greater than, or a regular expression), and saving response values into environment or collection variables.
- **Collections and environments**: requests saved in collections and folders (drag to reorder or move), `{{variables}}` in URLs, headers, bodies and auth (the active environment wins), and a history of sent requests. Built-in variables make a new value on each use: `{{$guid}}`, `{{$timestamp}}` (Unix seconds), `{{$isoTimestamp}}`, `{{$randomInt}}` (0 to 1000) and Postman's other `{{$random…}}` names, such as `{{$randomEmail}}`. Values can use other variables (`{{host}}/v1`). As the value of a scenario variable they are made once per run, so its steps share the value.
- **Collection runner**: runs a collection or folder in order, any number of times, with an optional delay and a stop on the first failure; values one request saves are used by the ones after it.
- **Test scenarios**: ordered steps that send saved requests from any collection, with delays between them. Each step can add its own checks and pass values (such as a token) to the next steps; the variables of the requests' collections are used, and scenario variables add test data that wins over them. Runs are isolated (environments and collections are not changed), each step's checks and response are shown in a report, and the last 20 runs are kept. A CSV or JSON data file runs the steps once per row, with the columns as variables (`tdp.iterationData` in scripts). Database steps run a query on a saved connection (values written in as escaped literals) and check the row count or values in the rows, for example that an API call really wrote the order. A step can run only when a variable meets a test, and can be retried until its checks pass (to wait for work done in the background). A run can be saved as a JUnit XML report for CI tools or as a self-contained HTML report. Requests, folders and collections can be added to a scenario from their menu in the collections tree.
- **Saved values**: a request or scenario step can save a part of its response into a variable: a JSON path, a header, the body or the status. A regular expression picks a part of it, such as `name="csrf" value="([^"]+)"` in an HTML page: its first group is saved, or the whole match. With the header name left empty it searches all headers.
- **GraphQL**: query and variables editors and a schema explorer that reads the server's schema by introspection and inserts a starting query for a field.
- **WebSocket**: connections with headers, auth and subprotocols; text, JSON and binary (hex or base64) messages, and a searchable log with times and sizes.
- **Network**: client certificates for mutual TLS (PEM or PFX/P12, by host and port), the operating system's trusted CAs and your own, accepting self-signed certificates per request, and an http(s) proxy with sign-in and bypassed hosts.
- **Fix with AI** (optional, off by default): when a request fails or a check does not pass, an AI model explains the cause and proposes changes to the request. You see each change before and after, choose the ones to apply, and can undo them. It works with your own account at OpenAI, Google Gemini, Anthropic (Claude), Mistral, xAI, DeepSeek, Groq or OpenRouter, with GitHub Copilot and your GitHub sign-in (needs a component of about 100 MB, downloaded only if you ask for it), with a local model in Ollama, or with any other OpenAI-compatible server (**Settings → AI assistance**).
- **Import and export**: the app's own format (`.tdp-http.json`, every setting kept), Postman collections, environments and globals (v2.0 and v2.1, with variables, pre-request scripts and the response values that test scripts save; choose a collection and its environment together, and the requests are ready to send) and cURL commands (paste one into the address bar). Any request can be copied as a cURL command. Secrets are left out of exports unless you ask for them.

### Where to keep variables

| Place | Use it for | Who sees it |
|---|---|---|
| **Collection** | Values that are the same everywhere: a channel type, fixed parameters, defaults | Requests of that collection |
| **Environment** | Values that change between environments: addresses, users, passwords, tokens | Every collection, while it is selected |
| **Scenario** | Test data of one scenario | Steps of that scenario |

When a name is in several places, the later one wins: collection → environment → scenario → values saved by earlier steps → data file row. Mark passwords and tokens as **Secret** to keep them in the OS credential store.

Scenarios and load tests have their own environment choice. JMeter imports start with "No environment" and keep their variables in the collection.

## Load testing

- **Load tests**: a test scenario of the HTTP client run by up to 2,000 virtual users. The load profile is a constant number of users for a time, or ramping stages (for example up to 50 users in a minute, hold for ten minutes, then down). Each user runs the scenario again and again with fresh values, taking the next row of its data file, and pauses for a random think time between requests. The **Steps** tab shows what a load test runs before you start it: each request with the address it goes to in the chosen environment, the values the steps save and use, their checks, and variables that nothing defines. A click opens the request or the scenario in the HTTP client. The sidebar lists the steps too. Requests are sent by the local service, with the same environments, auth (OAuth tokens included), pre-request scripts, certificates and proxy as in the HTTP client; database steps run on their saved connections.
- **Live results**: requests, throughput, failed requests and response times (average, median, p90, p95, p99 and the slowest, each explained on hover) for the whole run and each step, updated every second, with charts of throughput, response times and users over time, the responses' status codes and the most frequent errors. A 4xx or 5xx response counts as failed unless the step checks the status itself.
- **Thresholds**: limits a run must meet, such as "p95 time below 500 ms" or "failed requests below 1%", for all requests or one step. A threshold can stop the run as soon as it fails. A run without thresholds is shown as completed, neither passed nor failed.
- **Runs**: the latest 30 runs of each load test are kept; two of them can be compared side by side. Each run lists its requests one by one with the headers and body sent, the response and the checks, by step or only the failed ones. A run keeps its first 4,000 requests (fewer when they are large), then up to 1,000 more failed ones; the start of each body is kept, and secrets are masked. A run can be saved as a JUnit XML report (one test case per threshold) or a self-contained HTML report with its charts.
- **JMeter import**: choose the thread groups of a JMeter test plan (`.jmx`) to import; each becomes a collection with its HTTP requests (with defaults, headers and bodies) and the user defined variables, a scenario that sends them (response assertions and duration assertions become checks, JSON, regular expression and boundary extractors value saves, timers pauses; those of a thread group or controller apply to every request in it) and a load test (users, ramp-up, duration and think time). `${__UUID()}`, `${__time(/1000)}` and `${__Random(0,1000)}` become built-in variables. JSR223 and BeanShell pre-processors become pre-request scripts: the Groovy and Java that such scripts commonly use (`vars`, `log`, the request body and headers, UUIDs, random values, dates, JSON, functions and loops) is rewritten as JavaScript, on the collection, on a folder for a controller, or on the request. A script that uses anything else is kept there as comments with the reason. CSV data sets become the scenario's data file: the plan only names the files, so choose them in the import window, or drop them there together with the plan. They are read with the column names, delimiter and quotes set in JMeter; up to 1,000 rows are used, and several data sets are joined row by row. Elements that cannot be converted, such as XPath extractors, extractors that save every match, or post-processor scripts, are listed before anything is created.

## Messaging

Topics, messages and consumer groups of Apache Kafka, in a tool of its own in the left bar. **Connection** at its bottom left adds a cluster: one broker address is enough. Other systems, such as RabbitMQ and IBM MQ, are not supported yet.

- **Connections**: with or without TLS (your own CA, client certificates), and sign-in with SASL PLAIN, SCRAM-SHA-256 or SCRAM-SHA-512. Give a connection its environment: every send to production is confirmed first. Messages cannot be sent over a **read-only** connection. **Collections** group them, as in Databases.
- **Looking at messages** never consumes them: the app joins no consumer group and moves no application's position. Start with the newest or the oldest, at a time or at an offset, in all partitions or one. Messages of all partitions are merged by their time. A text can be searched in values, keys and headers; the search goes through the messages from the chosen start on, and can be continued when a topic is large.
- **Live** shows new messages as they arrive, and keeps the latest 1,000. When they arrive faster than they can be shown, some are left out and counted.
- **A message** shows its value (JSON and XML formatted, binary as hex), headers, key, partition, offset and time. **Edit and send** opens it as a new one.
- **Sending**: key, headers and value as text, base64 or none at all (a tombstone). The key chooses the same partition as Kafka's Java client, unless you choose one yourself.
- **New topics**: **New Topic…** in the menu of a connection, or the **+** next to it. Choose the number of partitions and copies and what happens to old messages, or leave them to the broker; any other topic setting can be added as `name=value`. Not over a read-only connection.
- **Error queues**: topics named like `orders.DLQ` or `orders-dlt` are marked. When the headers tell why a message failed (Spring Kafka, Kafka Connect and common header names), the list shows the error. **Send back** returns one or many messages to the topic they came from, without the headers about the error. They also stay in the error queue: Kafka cannot remove single messages.
- **Consumer groups**: state, members, and how far each group is behind (lag), by partition. Of share groups only the name and state are shown.

Topics cannot be changed or deleted. Internal topics are not listed. Avro and Protobuf values are shown as bytes, as there is no Schema Registry support yet; sign-in with OAuth or Kerberos is not supported either.

## Servers

Runs servers for development on your own computer, in a tool of its own in the left bar: **Apache Kafka** (2.4 and later, from your own installation 2.0 and later) and **PostgreSQL** (14 and later). Docker is not needed, and neither is Java: Kafka runs with the one that comes with the app.

1. Choose **New server**, the server and its version. A name and a free port are filled in; **More settings** has the rest.
2. **Create and Start** downloads the files, compares them with the published checksum, sets the server up and starts it. A download that breaks off goes on where it stopped.
3. The page of the server shows its address and sign-in to copy, its memory, and its log.

- **Several at once**: servers of different versions, or more than one of the same, each with its own port and data. Those of one version share the program files.
- **Log**: live, with a text filter and a choice of warnings or errors only. The latest 5,000 lines are shown; the file of the server keeps more. When a server does not start, the reason is shown above the log.
- **Settings** can be changed while a server runs, and are used after a restart, which the page offers. What has no field, such as `message.max.bytes` or `log_statement`, goes in **More configuration**. The user and password of PostgreSQL are set when the server is created.
- **Without access to the download addresses**, as in some company networks, choose **On this computer** and give the folder of a Kafka or PostgreSQL that is already there, or **Archive file** for an archive you downloaded yourself. Of an installation the folder is enough. It is only run: its files are not changed, also not when the server is deleted, and the data is kept in a folder of the app. After an update of the installation the server runs the new version. A server that is there already, for example because its download was refused, gets its folder with **Change Program…** in its menu, on its page or under **Settings**. Downloads use the proxy and certificates of the HTTP client.
- **Older Kafka**: versions before 3.3 need ZooKeeper. The app starts the one that comes with Kafka together with the server, and stops it too. Kafka before 2.4 does not run with the Java of the app: give the folder of an older one, such as Java 8 or 11, in **More settings**.
- **Collections** group servers, such as those of one project: **Collection** at the bottom left, then drag servers into it. The rest is under **Ungrouped**.
- **Only for this computer**: servers listen on `127.0.0.1`. They stop when the app closes, also when it crashes, and their data stays. They do not start by themselves with the app.
- **Deleting** a server deletes its data too, and the program files when no other server uses them.

A server is not added to the connections of Databases or Messaging; add it there with the address on its page. Topics for a new Kafka can be created in Messaging. Kafka is a single broker without TLS or sign-in, and PostgreSQL comes without extra extensions such as PostGIS. Another version can be given to a server with **Change Program…**; its data stays, but an older version may not read it, and PostgreSQL reads only data of the same major version.

The Kafka project does not support running brokers on Windows, where Kafka can stop when it deletes old messages. So there, messages are kept for ever unless you change it, and compacted topics are not cleaned up; deleting a topic can still stop the broker.

## Projects

The folders you program in, in a tool of their own in the left bar: their files as a tree, and an editor for them. Together with the [terminal](#terminal), small and medium changes need no other program.

- **Add project** chooses a folder, or drop one on the panel. Add as many as you like, and group them in collections such as Node.js or NestJS: **Collection** at the bottom, then drag projects into it. Removing a project from the list leaves its folder as it is.
- **The tree** follows what other programs do in the open folders. Right-click for a new file or folder (`routes/users.ts` creates the folder too), rename, delete (to the trash), copy the path, show it in the file manager or **Open in Terminal**. Drag to move. Arrow keys, F2 and Delete work too.
- **Files** open with one click in a preview tab, which the next file replaces; a double-click or a change keeps the tab. About 40 languages are colored. Ctrl+F finds and replaces, Ctrl+G goes to a line, and **View → Word Wrap in Files** breaks long lines. Images are shown; files over 10 MB are not opened.
- **Right-click in the text** for what other editors have: cut, copy and paste, comments, moving, duplicating and sorting lines, upper and lower case or `camelCase` and `snake_case`, folding, find and replace, and the path of the file.
- **Format Document** (Shift+Alt+F) for Java, JavaScript, TypeScript, JSON, CSS, HTML, Vue, Markdown, YAML, GraphQL and SQL. It keeps the indentation the file has, or follows the `.prettierrc` of the project (JSON or YAML; configurations that are programs are not run). In other files it corrects the indentation.
- **Go to file**: Ctrl+P (⌘P) while the Projects panel is selected finds a file in all projects by a part of its name; `main.ts:20` also goes to the line. Files that Git ignores are left out.
- **Saving** with Ctrl+S (⌘S) keeps the encoding (UTF-8, UTF-16 and Windows-1254) and line endings of the file; both can be changed at the bottom right. Changes that are not saved are still there after a restart, except very large ones, about which you are asked.
- **Changed elsewhere**, such as by `git pull`: the file is loaded again. If you have changes of your own, nothing is overwritten: compare the two, then choose one.

There is no debugger and no Git view.

### Completion and errors

For **JavaScript, TypeScript, React (JSX and TSX) and Java**. Nothing needs to be installed: what is needed comes with the app.

- **Completion** while you type, or with Ctrl+Space: what an object has, the props of a component, and classes and functions of other files and libraries, whose import is added for you. The parameters of a function are shown while you write its call.
- **Errors** are underlined as you type, also before the file is saved. Their number is at the bottom.
- **Point at a name** for its type and documentation.
- **Go to Definition** (F12, or Ctrl+click, ⌘+click on macOS), **Find References** (Shift+F12) and **Rename Symbol** (F2), in all files of the project. A Java class takes its file with it. Before other files are changed, you see which. Classes of Java libraries open to read, decompiled if they come without sources.
- **Java** asks once whether you trust the project, because reading a Maven or Gradle build can run programs and download libraries. Until then there is only the completion of words. The first time takes longest: the state is at the bottom right. The project is checked with its own Java version if that is installed.
- **Memory**: a language server starts with the first file of its language, and ends five minutes after the last one is closed. At most three projects are served at once. One for Java takes about 1 GB. **View → Completion and Errors in Files** turns them all off.

Other languages have the words of the file and of the language.

### Running programs

The green button beside a `main` method, or **Run** in the menu of a file, runs a Java class. Its output is in a tab of the [terminal](#terminal), where you can also answer the program. The bar above the tree runs, stops and chooses what was run before (Shift+F10 and Ctrl+F2).

- **Run configurations**: the main class, chosen from those of the project, program arguments, VM options, environment variables (several can be pasted at once), a file with variables such as `.env`, and the working directory. Make as many as you need for one class.
- **Java**: one that is installed on your computer, one in a folder you choose, or a version the app downloads from [Eclipse Adoptium](https://adoptium.net). Each configuration can have another.
- **Building**: a project with Maven or Gradle is built with its wrapper, or with the Maven or Gradle of your computer; only the modules the class needs are. Without them, the sources are compiled as they are, with the jars in `lib`. Files that are not saved are saved first.
- **Stop** asks the program to end, so that it can clean up; a second time ends it at once. Programs end with the app.

Only Java can be run now.

## Terminal

A panel at the bottom of the window, next to the tabs of every tool. The button at the top right opens and hides it, and so does **Ctrl+`** (also on a Mac; on keyboards without this character it is the key at its place on a US keyboard, and can be changed under **Settings → Shortcuts**). When the panel is open but the focus is elsewhere, the shortcut goes to it.

- **Several terminals** in tabs: **+** opens the default shell, the arrow beside it lists those found on your computer: PowerShell 7, Windows PowerShell, Command Prompt, Git Bash and the Linux distributions of WSL on Windows; zsh, bash, fish, PowerShell and Nushell on macOS and Linux. Double-click a tab to rename it.
- **Everything a terminal does**: colors, programs that use the whole screen such as `vim`, and the mouse in them. Ctrl+click (⌘+click on a Mac) opens a link. **Ctrl+F** (⌘F) searches the output.
- **Copy and paste** on Windows and Linux: Ctrl+C copies when text is selected and stops the program otherwise; Ctrl+V pastes. Or right-click.
- **Hidden is not closed**: programs go on while the panel is hidden or the page loads again. They end with the app. Before you close a terminal or the app while a program runs in one, you are asked; a program inside WSL is not recognized.
- **Settings → Terminal** has the default shell, the start folder, the font size, the scrollback and the cursor; the font is under **Settings → Fonts**.

## Command line

Scenarios and load tests can run without the app, for example in a CI pipeline.

1. Right-click a scenario or a load test and choose **Export for Command Line…**. The file holds the requests, checks, scripts, data and variables of its environment. Commit it with your code, and export it again after you change the test.
2. Download `tiger-cli.cjs` from the [release page](https://github.com/tiger-developer-platform/tiger-developer-platform/releases/latest). It needs Node.js 22 or newer, and nothing else.
3. Run it:

```bash
node tiger-cli.cjs run smoke.tiger-run.json --junit report.xml
```

The exit code is 0 when everything passed, 1 when a check or a threshold failed, and 2 when the run could not be made. A load test without thresholds always passes, so give it some.

Secrets are not written to the file. The app and the tool list the names that need a value: secret variables, and tokens or passwords typed into auth settings, which become variables such as `log_in_password`. Give them as environment variables (`TIGER_VAR_` and the name in capitals, such as `TIGER_VAR_LOG_IN_PASSWORD`), with `--var name=value`, or in a file with `--env-file`. They are masked in the output and the reports. A secret typed straight into an address, a header, a body or a script, or in a row of the data file, is exported with it: use a secret variable there, or give the rows with `--data`.

| Option | Description |
|---|---|
| `--var name=value` | Value of any variable, for example another `host`; wins over the values in the file |
| `--env-file file` | Values from a `.env` file |
| `--data file` | A CSV or JSON data file instead of the scenario's |
| `--junit file`, `--html file` | Reports |
| `--insecure` | Accepts any TLS certificate |
| `--quiet` | Prints only failures and the summary |

For example in GitHub Actions:

```yaml
- run: node tiger-cli.cjs run tests/smoke.tiger-run.json --junit report.xml
  env:
    TIGER_VAR_API_KEY: ${{ secrets.API_KEY }}
```

What depends on your computer is not available there: database steps, client certificates and trusted CAs set up in the app (Node.js reads `NODE_EXTRA_CA_CERTS`), and OAuth sign-ins in the browser (client credentials and password grants work). `HTTP_PROXY`, `HTTPS_PROXY` and `NO_PROXY` are used. Files to upload are read from their path, or from the folder of the exported file.

## Notes

- **Notebooks**: colored notebooks and sections with pages and subpages, reordered and moved by drag and drop. Pages open in tabs, so a note can stay beside a query or a request in a split view. Pages used often can be added to the favorites.
- **Editor**: headings, lists, task lists, tables, quotes, links, text colors and highlights, code blocks with syntax highlighting, and images (pasted, dropped or chosen, up to 15 MB each). Markdown shortcuts work while typing: `# ` for a heading, `- ` for a list, `[ ] ` for a task and three backticks for a code block.
- **Saving**: pages save themselves. Changes that could not be saved when the app closed are brought back the next time the page is opened, and a page edited in two windows is never overwritten without asking. Earlier contents are kept every ten minutes while a page is edited (the latest 50) and can be restored.
- **Finding**: search in titles and text, ignoring case and accents, and a list of the open tasks of every page, where tasks can be added (to a page named "Tasks") and checked off.
- **Trash**: deleted pages, sections and notebooks can be restored for 30 days.
- **Import and export**: everything, a notebook, a section or a page with its subpages as a `.tdpnotes` file, to back notes up or move them to another computer with nothing lost in formatting or images. An import only adds notes and never changes the ones already there. The trash and earlier versions are not in the file, and the file is not encrypted.
- **Sharing**: a page as Markdown or a self-contained HTML file, with its images.

## AI chat

Off until you set up a provider in **Settings → AI assistance**: Anthropic (Claude), OpenAI, Google Gemini, Mistral, xAI, DeepSeek, Groq, OpenRouter, GitHub Copilot, Ollama on your computer, or any OpenAI-compatible server.

- **Conversations**: answers appear while they are written and can be stopped, asked again, or replaced by editing an earlier question. Each chat keeps its own provider and model, which can be changed at any time, and shows the tokens it used.
- **Attachments**: add a query (with its last error and plan), the structure of a table or schema, an HTTP request with its response, the results of a load test or a note, from the **+** button or from the menus of tabs and the explorer. Text files (long ones are shortened) and images can be chosen, dropped or pasted; reading images needs a model that can. A click on an attachment shows exactly what is sent. Rows and query results are never attached on their own.
- **Prompts**: ready-made questions such as "Make Faster" or "Generate Test Data", offered for what is attached and in the query editor's AI menu. They can be changed, and your own can be added.
- **Errors and load tests**: **Ask AI** beside a query's error, and **Interpret with AI** on the results of a load test, put it into a chat with a question. You send it when you are ready.
- **From answer to work**: **Show Changes** compares the suggested SQL with the attached query in its editor, where changes are accepted or rejected one by one or together. SQL also opens in a new query on the attached database, and a cURL command in the HTTP client. Nothing runs until you run it. An answer can be saved as a note.
- **Tools (MCP)**: connect servers of the [Model Context Protocol](https://modelcontextprotocol.io) in **Settings → MCP servers**, and the model can work with other systems: read issues, look into files, query an internal service. A server is a program on your computer (such as `npx …`) or an address; the JSON from a server's instructions can be pasted. The chat shows each call with its input and waits: **Allow Once**, **Allow Reading from … in This Chat** (every tool of that server that, as the server says, only reads; for other tools only the one asked for), **Always Allow This Tool** or **Decline**. One answer also covers the calls that already wait, so a question that needs many searches is asked for once. Three or more finished calls are folded into one line; open it to see each. Tools can also be turned off one by one, and servers for a single chat with the button below the message. It works with every provider, but not every model can use tools. Servers that only offer a sign-in in the browser (OAuth) are not supported yet; use a token in a header.
- **Work on this computer**: with the terminal button below the message you choose a folder, and the model in that chat can run commands ("install Python", "create a project here") and list, read, write and change files in it. Off until you turn it on for a chat. You see each command and change before it happens and allow or decline it; only reading ordinary files can be allowed for the rest of the chat. The output appears while a command runs, and a command can be stopped without ending the answer. Commands that need an administrator password (`sudo`) are given to you to run in a terminal.
- **History**: chats are kept on your computer only, and can be searched, renamed and deleted.

## Security and privacy

- **Local first**: no account and no telemetry. Data is stored in a SQLite database in your user data folder ([locations](#data-locations)). The app goes online only for your own connections and requests, update checks on GitHub Releases, driver, component and server downloads you start, and AI assistance if you turn it on.
- **AI assistance**: off until you choose a provider and turn it on. API keys are kept in the OS credential store, and so is the GitHub sign-in for Copilot. An analysis sends that provider, and no one else, the failed request, its response and its checks; a chat sends its messages and attachments. In HTTP requests, tokens, passwords, API keys, cookies and secret variables are replaced with placeholders first; a secret in a field with an ordinary name is not recognized. By default you see the exact text of an analysis before it is sent, and bodies can be left out. What you type in a chat, and the SQL, table structures, notes, files and images you attach, are sent as they are. Chats, with their attachments, are stored as plain text in the app's database.
- **MCP servers**: none are connected until you add one. A server that is a program runs with your rights on your computer, so only add ones you trust; it does not get the app's own environment variables. The model gets the tools of the servers that are on, and what a tool returns goes to the provider of the chat and is stored with it. Each call waits for your approval unless you allowed that tool always, or for the chat, which lasts until the app closes. Whether a tool only reads is what its server says; the app cannot check it. Changing a server's command or address takes that back. Environment variables and headers are stored encrypted and are not shown again.
- **Commands and files**: the model can only propose them, and only in a chat where you turned this on. Files outside of the chosen folder cannot be reached with the file tools, also not through links. A command is not limited to the folder: it runs with your rights and can change anything you can, so your approval is the protection. Read a command before you allow it, above all when the model has read files or pages written by others, which can try to mislead it. Output and file contents go to the provider of the chat and are stored with it.
- **Secrets**: database passwords are kept in the OS credential store (Keychain, Windows Credential Manager, Secret Service). Secret HTTP variables, tokens, passwords, API keys and client secrets are stored encrypted with a key held in the credential store. Passwords and private keys of messaging connections and passwords of servers are stored the same way. OAuth access tokens never leave the local service, and history keeps no secrets. Notes are stored as plain text in the app's database, so keep passwords out of them.
- **Local service**: the UI talks to the service over `127.0.0.1` with a per-session token.
- **Servers on this computer**: downloads are checked against the checksum their publisher gives; for a file or an installation you choose yourself there is no such check. PostgreSQL itself publishes no plain archives, so they come from the [postgresql-binaries](https://github.com/theseus-rs/postgresql-binaries) project, which builds them from the official source. The servers run with your rights and can be reached only from this computer, but by every program on it: Kafka has no sign-in, and PostgreSQL only when you give it a password, which is stored like the other secrets.
- **Projects**: files are read and written only in the folders you added, and where links in them lead, and only for the app's own window. AI chat does not get them. A backup has the list of projects and their run configurations, not their files. Completion runs on your computer; your code is not sent anywhere.
- **Running programs**: a program, and the build of its project, run with your rights, so only run projects you trust. Arguments, options and environment variables are stored encrypted. A downloaded Java is checked against the checksum its publisher gives.
- **Terminal**: shells run with your rights and get your environment, but not the app's own variables. The service opens one only for the app's own window, which has the session token. AI chat cannot see the terminals or write to them.
- **Script sandbox**: pre-request scripts run in a QuickJS interpreter compiled to WebAssembly, with memory and time limits and no access to the app, its storage or the network other than `tdp.sendRequest`. Imports that contain scripts are flagged so you can review them first.
- **Safe database work**: read-only connections are enforced by the service, for databases and messaging, and risky statements are confirmed before they run.

## Backup and moving to another computer

**Settings → Backup** saves everything in one file: connections, saved queries, HTTP collections, environments and certificates, scenarios, load tests, messaging connections, local servers, the list of projects with their run configurations, notes, AI chats, MCP servers, JDBC drivers, snippets and settings, with or without run results and query history. Open tabs, added font files and the GitHub Copilot sign-in are not included. Of local servers only the settings are: on another computer they are downloaded again and start empty. One that runs your own installation needs it in the same folder there.

- **With a password** the whole file is encrypted (AES-256-GCM, with a key derived from the password by scrypt) and also holds database passwords, API keys and secret variables. The password cannot be recovered.
- **Without a password** secrets are left out, and you enter them again on another computer. The rest, such as notes, queries and chats, can be read by anyone who has the file.

To restore, choose the file on the same page. You see what is in it before you confirm. A restore replaces everything in the app and restarts it; the data it replaced is kept in the data folder, and **Bring Back…** on the same page returns to it. A backup works across Windows, macOS and Linux, and in the same or a newer version of the app. Only restore files you made: a backup can hold programs that the app starts, such as MCP servers.

## Data locations

| Platform | Folder |
|---|---|
| Windows | `%APPDATA%\Tiger Developer Platform\` |
| macOS | `~/Library/Application Support/Tiger Developer Platform/` |
| Linux | `~/.local/share/tiger-developer-platform/` |

The app was previously called Tiger Database Studio. On the first start under the new name, its data is copied from the old folders (which stay in place), and files exported under the old name can still be imported.

## Development

Requirements: Node.js, pnpm, and JDK 11 or later (only to build the Java bridge).

```bash
pnpm install
pnpm --filter local-service build:java   # Java bridge and bundled JRE
pnpm dev:desktop
```

| Path | Contents |
|---|---|
| `apps/web` | User interface (React, Vite, Tailwind CSS, CodeMirror) |
| `apps/local-service` | Local API service (NestJS): connections, queries, HTTP requests, messaging, local servers |
| `apps/local-service/java` | Java bridge for IBM i and custom JDBC drivers |
| `apps/desktop` | Electron shell, updater and packaging scripts |
| `packages/contracts` | Types shared by the UI and the service |
| `packages/http-engine` | Requests, checks, scripts, test scenarios, load tests and JMeter import as plain TypeScript, used by the UI and the service |
| `vendor/` | Bundled Java runtime, Java language server, jt400 and vendored native npm packages |

See [DEVELOPMENT.md](DEVELOPMENT.md) for tests, packaging, releases, environment variables and vendored dependencies, and [ARCHITECTURE.md](ARCHITECTURE.md) for how the modules fit together.

## Acknowledgements

Icons from [Lucide](https://lucide.dev) (ISC license). The bundled Java runtime is [Eclipse Temurin](https://adoptium.net). The notes editor is built on [Tiptap](https://tiptap.dev) (MIT license), and chat answers are read with [Marked](https://marked.js.org) (MIT license). Pre-request scripts run on [QuickJS](https://bellard.org/quickjs/) through [quickjs-emscripten](https://github.com/justjake/quickjs-emscripten). Kafka is reached with [@platformatic/kafka](https://github.com/platformatic/kafka) (Apache License 2.0). Completion comes from [TypeScript](https://www.typescriptlang.org) with [typescript-language-server](https://github.com/typescript-language-server/typescript-language-server) (both Apache License 2.0) and, for Java, from [Eclipse JDT Language Server](https://github.com/eclipse-jdtls/eclipse.jdt.ls) (Eclipse Public License 2.0). The PostgreSQL builds for local servers are those of [postgresql-binaries](https://github.com/theseus-rs/postgresql-binaries).
