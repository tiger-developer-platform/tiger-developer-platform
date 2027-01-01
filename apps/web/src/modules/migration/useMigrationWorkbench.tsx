import type { MigrationDefinition, MigrationMapping, MigrationRun } from '@tiger-developer-platform/contracts';
import { useRef } from 'react';

import type { SchemaRef } from '../../core/api/databases';
import { errorMessage } from '../../core/api/client';
import { ArrowLeftRight, Database, History, Loader2 } from '../../core/icons';
import { alertDialog, confirmDialog } from '../../core/lib/dialogs';
import { downloadText } from '../../core/lib/download';
import { connectionSafety } from '../../core/lib/environments';
import { stableComponent } from '../../core/lib/latestCallbacks';
import type { MenuEntry } from '../../core/lib/menu';
import { openItem, useItemOpener, type NewMigration, type TableItem } from '../../core/lib/openItem';
import { readTextFile } from '../../core/lib/textFile';
import type { ModuleWorkbench, ShellApi } from '../../core/workbench/types';
import { migrationsApi } from './api';
import HistoryView from './components/HistoryView';
import MigrationPanel from './components/MigrationPanel';
import MigrationView from './components/MigrationView';
import { createHistoryTab, createMigrationTab, isMigrationTab, type MigrationModuleTab, type MigrationTab } from './tabs';
import { isGoing, useMigrationCatalog } from './useMigrationCatalog';

const MigrationPane = stableComponent(MigrationView);
const HistoryPane = stableComponent(HistoryView);

const openTable = (connectionId: string, schema: string, table: string) => openItem('database:table', JSON.stringify({ connectionId, schema, table } satisfies TableItem));

export function useMigrationWorkbench(shell: ShellApi<MigrationModuleTab>): ModuleWorkbench<MigrationModuleTab> {
  const store = shell.tabs;
  const catalog = useMigrationCatalog();
  const { connections, mappings, runs, reload } = catalog;
  const fileInput = useRef<HTMLInputElement>(null);
  const activeTab = store.tabs.filter(isMigrationTab).find((tab) => tab.id === store.activeTabId) ?? null;

  const add = (tab: MigrationModuleTab, after?: string) => {
    store.addTab(tab, { after });
    return tab.id;
  };
  const show = (find: (tab: MigrationModuleTab) => boolean): boolean => {
    const existing = store.tabsRef.current.filter(isMigrationTab).find(find);
    if (existing) store.setActiveTabId(existing.id);
    return existing !== undefined;
  };
  const openHistory = () => {
    if (!show((tab) => tab.kind === 'migration:history')) add(createHistoryTab());
  };
  const openRun = (run: Pick<MigrationRun, 'id'>) => {
    if (show((tab) => tab.kind !== 'migration:history' && tab.runId === run.id)) return;
    add(createMigrationTab({ runId: run.id }));
  };

  /** A side of a saved definition; null when its connection is not here. */
  const known = (side: SchemaRef): SchemaRef | null => (connections.some((connection) => connection.id === side.connectionId) ? side : null);
  const openDefinition = (definition: MigrationDefinition) => {
    const [source, target] = [known(definition.source), known(definition.target)];
    add(createMigrationTab({ source, target, connectionId: target?.connectionId ?? null, start: definition }));
  };
  const openMapping = async (mapping: MigrationMapping) => {
    try {
      openDefinition((await migrationsApi.mapping(mapping.id)).definition);
    } catch (error) {
      void alertDialog(errorMessage(error, 'The mapping could not be loaded.'));
    }
  };

  useItemOpener('migration:new', (id) => {
    const { connectionId, schema, table } = JSON.parse(id) as NewMigration;
    const side = connectionId && schema ? { connectionId, schema } : null;
    shell.revealSidebar('migration');
    add(createMigrationTab({ source: side, tables: table ? [table] : [] }));
  });

  const exportFile = async (runIds: string[], mappingIds: string[]) => {
    try {
      const file = await migrationsApi.export(runIds, mappingIds);
      const only = [...file.runs, ...file.mappings];
      const name = only.length === 1 ? only[0].name.replace(/[^\p{L}\p{N}._-]+/gu, '-').replace(/^-+|-+$/g, '') || 'migration' : `migrations-${new Date().toISOString().slice(0, 10)}`;
      downloadText(`${name}.tiger-migration.json`, `${JSON.stringify(file, null, 2)}\n`);
    } catch (error) {
      void alertDialog(errorMessage(error, 'The migrations could not be exported.'));
    }
  };
  const importFile = async (file: File) => {
    try {
      const { text } = await readTextFile(file);
      let content: unknown;
      try {
        content = JSON.parse(text);
      } catch {
        throw new Error(`${file.name} is not a file of exported migrations.`);
      }
      const result = await migrationsApi.import(content);
      await reload();
      void alertDialog({
        title: 'Import Migrations',
        message: [
          `${result.mappings} saved mapping${result.mappings === 1 ? '' : 's'} and ${result.runs} run${result.runs === 1 ? '' : 's'} were added.`,
          [
            result.skipped ? `${result.skipped} run${result.skipped === 1 ? ' was' : 's were'} there already.` : '',
            result.unsupported ? `${result.unsupported} update migration${result.unsupported === 1 ? ' was' : 's were'} left out: this version has none.` : '',
            result.missing.length ? `Not found here: ${result.missing.join(', ')}. Choose the connection when you open what uses it.` : '',
          ]
            .filter(Boolean)
            .join('\n'),
        ]
          .filter(Boolean)
          .join('\n\n'),
      });
    } catch (error) {
      void alertDialog(errorMessage(error, 'The file could not be imported.'));
    }
  };
  const chooseFile = () => fileInput.current?.click();

  const removeMapping = async (mapping: MigrationMapping) => {
    if (!(await confirmDialog({ message: `Delete the mapping "${mapping.name}"?`, confirmLabel: 'Delete', danger: true }))) return;
    try {
      await migrationsApi.removeMapping(mapping.id);
    } catch (error) {
      void alertDialog(errorMessage(error, 'The mapping could not be deleted.'));
    }
    await reload();
  };

  const going = (runs ?? []).filter(isGoing);
  const targetOf = (tab: MigrationModuleTab) => (tab.kind === 'migration:history' ? null : tab.target);

  const fileMenu: MenuEntry[] = [
    { label: 'New Migration', onSelect: () => void add(createMigrationTab()) },
    { label: 'Import Migrations…', onSelect: chooseFile },
  ];
  const shared = {
    onOpenTable: openTable,
    onHistory: openHistory,
    // The panel and the history show it at once.
    onRunChanged: () => void reload(),
  };

  return {
    owns: isMigrationTab,
    presentTab: (tab) => {
      if (tab.kind === 'migration:history') return { label: 'Migration History', tooltip: 'Everything that was run', icon: <History size={14} className="text-violet-400" /> };
      const run = tab.runId ? runs?.find((item) => item.id === tab.runId) : undefined;
      const safety = connectionSafety(connections.find((connection) => connection.id === targetOf(tab)?.connectionId));
      const prepared = tab.source?.schema && tab.target?.schema ? `${tab.source.schema} → ${tab.target.schema}` : 'Data Migration';
      return {
        label: run?.name ?? prepared,
        title: 'Data Migration',
        tooltip: 'Copies tables (colored by the target connection)',
        icon: <Database size={14} className="text-violet-400" />,
        environment: safety.info ? { label: safety.info.label, short: safety.info.short, color: safety.info.color } : null,
        readOnly: safety.readOnly,
        markers: run && isGoing(run) ? <Loader2 size={11} className="animate-spin text-blue-400" /> : undefined,
      };
    },
    renderTab: (tab) => {
      const active = shell.visibleTabIds.has(tab.id);
      if (tab.kind === 'migration:history') {
        return <HistoryPane runs={runs} error={catalog.error} onReload={() => void reload()} onOpen={openRun} onUseAgain={openDefinition} onExport={(ids) => void exportFile(ids, [])} onImport={chooseFile} />;
      }
      return <MigrationPane tab={tab} connections={connections} active={active} onChange={(patch) => store.updateTab<MigrationTab>(tab.id, patch)} {...shared} />;
    },
    newTab: (beside) => add(createMigrationTab(), beside?.id),
    menus: { file: fileMenu, viewPanels: [{ label: 'Migration History', onSelect: openHistory }] },
    sidebar: {
      label: 'Data Migration',
      icon: <ArrowLeftRight size={19} />,
      content: (
        <MigrationPanel
          mappings={mappings}
          runs={runs}
          error={catalog.error}
          activeRunId={activeTab && activeTab.kind !== 'migration:history' ? activeTab.runId : null}
          onNew={() => void add(createMigrationTab())}
          onHistory={openHistory}
          onImport={chooseFile}
          onExportAll={() => void exportFile([], (mappings ?? []).map((mapping) => mapping.id))}
          onOpenRun={openRun}
          onOpenMapping={(mapping) => void openMapping(mapping)}
          onExportMapping={(mapping) => void exportFile([], [mapping.id])}
          onRemoveMapping={(mapping) => void removeMapping(mapping)}
          onRetry={() => void reload()}
        />
      ),
    },
    statusBar: going.length
      ? {
          right: (
            <button type="button" onClick={() => openRun(going[0])} className="flex items-center gap-1.5 hover:text-white" title="Show the migration">
              <Loader2 size={11} className="animate-spin text-blue-400" />
              {going.length === 1 ? `Migration: ${going[0].rows.toLocaleString('en-US')} rows` : `${going.length} migrations are running`}
            </button>
          ),
        }
      : undefined,
    overlays: (
      <input
        ref={fileInput}
        type="file"
        accept=".json"
        hidden
        aria-label="File of exported migrations"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) void importFile(file);
        }}
      />
    ),
    searchPlaceholder: 'Search migrations',
  };
}
