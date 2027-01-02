# Development

How to build, test, package and release Tiger Developer Platform. For how the code is organized, see [ARCHITECTURE.md](ARCHITECTURE.md).

## Getting started

Requirements: Node.js, pnpm, and JDK 11 or later (needed only to build the Java bridge).

```bash
pnpm install
pnpm --filter local-service build:java   # build the Java bridge and unpack the bundled JRE (offline)
pnpm --filter local-service build:language   # optional: unpack the Java language server (downloaded once, 50 MB)
pnpm dev:desktop
```

The service listens on `http://127.0.0.1:4317` and the UI on `http://127.0.0.1:5173`. Without a JDK, everything except IBM i and custom JDBC drivers still works.

## Repository layout

| Path | Contents |
|---|---|
| `apps/web` | User interface (React, Vite, Tailwind CSS, CodeMirror) |
| `apps/local-service` | Local API service (NestJS): connections, queries, history, HTTP requests |
| `apps/local-service/java` | Java bridge for IBM i and custom JDBC drivers |
| `apps/desktop` | Electron shell, updater and packaging scripts |
| `packages/contracts` | Types shared by the UI and the service |
| `packages/http-engine` | Requests, checks, scripts and test scenarios as plain TypeScript, used by the UI and the service |
| `vendor/` | Bundled Java 21 runtime (`vendor/jre`), version and checksum of the Java language server (`vendor/language`), jt400 (`vendor/java`) and native npm packages (`vendor/npm`) |

The apps are split into a shared core and one module per tool.

## Tests and checks

```bash
pnpm --filter local-service test
pnpm --filter local-service test:e2e
pnpm --filter local-service lint
pnpm --filter web test
pnpm --filter web lint
```

PostgreSQL, MySQL and SQLite are tested against real servers. The SQL Server, Oracle, IBM i, Db2 for LUW and ClickHouse drivers are covered by unit tests only.

## Application data

Connections, history, saved queries and HTTP collections are stored in `studio.sqlite` in the platform's application data folder (see the [README](README.md#data-locations)). Passwords are stored in the OS credential store, not in this file. Schema migrations run on startup (`apps/local-service/src/core/storage/migrations.ts`).

When the app starts under its current name for the first time, data of the former Tiger Database Studio is copied from the old folders: `studio.sqlite` and drivers by the local service, the UI settings and custom fonts by the desktop app, and saved passwords from the old credential store entries when they are first read (the old entries are then deleted).

## Environment variables

| Variable | Description |
|---|---|
| `TIGER_USER_DATA_DIR` | Data folder of the desktop app |
| `TIGER_DATA_DIR` | Folder containing the service's `studio.sqlite` |
| `TIGER_SESSION_TOKEN` | Service auth token. Electron generates it; without it, auth is disabled in development only |
| `TIGER_ALLOWED_ORIGINS` | Extra CORS origins, comma-separated |
| `LOCAL_SERVICE_PORT` | Service port (`0` picks a free port) |
| `TIGER_JAVA_HOME` | Java used by the JDBC bridge. Falls back to `<TIGER_JAVA_DIR>/jre`, then `JAVA_HOME` and `PATH` |
| `TIGER_LANGUAGE_DIR` | Folder with the language servers (default: the packages of the service, and `apps/local-service/language` for Java) |
| `TIGER_JAVA_DIR` | Folder containing the bridge and driver jars (default: `apps/local-service/java`) |

## Packaging

```bash
pnpm package:all          # macOS dmg/zip and Windows installer, portable exe and zip
pnpm package:mac
pnpm package:win
pnpm package:desktop:dir  # unpacked app, for quick testing
pnpm package:cli          # tiger-cli.cjs, the command line tool
```

Output goes to `apps/desktop/release/`. The version comes from the root `package.json`. Further options of `apps/desktop/scripts/package.mjs` are `--mac`, `--win`, `--linux`, `--x64`, `--arm64`, `--dir`, `--skip-build`, `--clean`, `--offline` and `--no-jre`.

## Releases and updates

Installed apps check GitHub Releases for new versions (`apps/desktop/src/updater.cjs`): at startup, every six hours and from **Help → Check for Updates…** or the About dialog. The Windows installer and the Linux AppImage download the update in the background and install it on restart; macOS (unsigned), the Windows portable exe and the zip builds show the new version and open its download page. macOS only reports releases that already have its files.

To release a version:

1. Set `version` in the root `package.json` (and in `apps/desktop`, `packages/contracts` and `packages/http-engine`), and commit it.
2. Push a matching tag: `git tag v0.2.0` and `git push origin v0.2.0`.

The Release workflow (`.github/workflows/release.yml`) checks that the tag matches the version, builds the Windows and Linux packages, uploads them with the `latest*.yml` update files to a draft release, adds the command line tool (`tiger-cli.cjs`), and publishes it once both have succeeded. The macOS packages (arm64 and x64) are built at the same time and added when they are ready, so a shortage of macOS runners does not hold up the release. If a macOS build fails, **Re-run failed jobs** adds its files later. A local build can be uploaded with `pnpm package:desktop -- --publish` and a `GH_TOKEN` environment variable.

## Code signing

The macOS build is signed ad hoc, so Gatekeeper warns on first launch. Distribution requires an Apple Developer ID with notarization on macOS and a code signing certificate on Windows (`CSC_LINK` / `CSC_KEY_PASSWORD`).

## Bundled Java runtime

JRE archives for Windows x64 and macOS arm64 are stored in `vendor/jre/` and pinned with SHA-256 checksums in `vendor/jre/jre.lock.json`. Use `pnpm vendor:jre -- --platform <platform>` to add another platform and `pnpm vendor:jre -- --update` to move to a newer Java 21 release.

When packaging, the JDK tools in `bin/` (keytool, jwebserver, etc.) are removed; only the `java` launcher used by the JDBC bridge is kept.

### Java language server

Eclipse JDT LS is pinned in `vendor/language/language.lock.json`. The archive is not in Git: packaging downloads it beside that file and checks it. With `--offline` it has to be there already. Stay with 1.61.0 as long as the bundled Java is 21, as later versions need Java 25.

## Vendored npm packages

`better-sqlite3`, `@napi-rs/keyring` (with its binaries for Windows, macOS and Linux on x64/arm64), `node-pty` and `node-addon-api` are installed from tarballs in `vendor/npm/`, because some private registries (e.g. Nexus mirrors) do not carry them. `apps/local-service/package.json` points to them with `file:` specifiers, and `pnpm-workspace.yaml` overrides the dependencies they pull in (keyring's platform packages, `node-addon-api`); keyring binaries for other platforms are dropped. Packaging unpacks the same tarballs into the app, so neither install nor packaging needs these packages from a registry.

To update, download the new versions with `npm pack <name>@<version> --pack-destination vendor/npm`, update the file names in both files, remove the old tarballs and run `pnpm install`.

## Icons

UI icons come from [Lucide](https://lucide.dev) (ISC license) and are vendored in `apps/web/src/core/icons/`. To add one, put its SVG elements in `icon-data.ts` and export a component from `index.ts`.

The app icon is a code prompt (`>_`) drawn as tiger stripes on a charcoal tile: an ivory chevron and a tiger-orange cursor. On Windows and Linux the tile fills the icon; macOS uses its own icon grid. The artwork is defined in `apps/desktop/scripts/icon-artwork.mjs`; run `node apps/desktop/scripts/build-icons.mjs` (Chrome or Edge required, any OS) to regenerate the SVG, PNG, ICNS and ICO icons and the UI favicon.
