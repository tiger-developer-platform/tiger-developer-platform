import { useEffect, useMemo, useRef, useState } from 'react';
import type { AiChatAttachment, HttpCollectionNode } from '@tiger-developer-platform/contracts';
import { inheritedAuthOf, preRequestScripts } from '@tiger-developer-platform/http-engine/collection-tree';

import { errorMessage } from '../../core/api/client';
import { Globe, Loader2 } from '../../core/icons';
import { notifyDataChanged, useDataChanged } from '../../core/lib/dataChanges';
import { useItemOpener } from '../../core/lib/openItem';
import type { ModuleWorkbench, ShellApi, TabPresentation } from '../../core/workbench/types';
import { aiApi } from '../../core/ai/api';
import { httpApi } from './api';
import { attachToChat, useChatLink } from '../../core/ai/chatLink';
import type { ImportBatch, ParsedImport } from './lib/import-batch';
import { buildReport, hasPlaceholder } from './lib/ai-report';
import CollectionsPanel, { type CollectionsActions, type CollectionsControls } from './components/CollectionsPanel';
import CertificatesDialog from './components/CertificatesDialog';
import EnvironmentsDialog from './components/EnvironmentsDialog';
import ExportDialog from './components/ExportDialog';
import HttpRequestView from './components/HttpRequestView';
import HttpSidebar from './components/HttpSidebar';
import ImportDialog from './components/ImportDialog';
import { parseCurl } from './lib/curl';
import { METHOD_COLORS, methodShort } from '../../core/lib/methodStyle';
import RunnerDialog from './components/RunnerDialog';
import SaveRequestDialog, { type SaveTarget } from './components/SaveRequestDialog';
import { useCollections } from './hooks/useCollections';
import { useEnvironments } from './hooks/useEnvironments';
import { useHttpHistory } from './lib/history';
import { graphqlVariablesProblem, INTROSPECTION_QUERY, parseSchema } from '@tiger-developer-platform/http-engine/graphql';
import { runOrder, type RunItem } from '@tiger-developer-platform/http-engine/runner';
import {
  applyScriptRequest,
  hasChanges,
  runScripts,
  scriptRequestOf,
  scriptVariableNames,
  scriptVariables,
  type ScriptSource,
  type VariableChanges,
} from '@tiger-developer-platform/http-engine/script';
import { extractValues, runTests, setVariables, type ExtractResult, type VariableScope } from '@tiger-developer-platform/http-engine/tests';
import type { ExportTarget } from './lib/transfer.ts';
import { variableSources, type VariableOrigin } from './lib/variable-sources';
import { fileBase64, pickedFiles } from './lib/pickedFiles';
import {
  createRequest,
  fillVariables,
  filesInMemory,
  newId,
  resolveVariables,
  toCurl,
  toSendRequest,
  urlLabel,
  variablesOf,
  withInheritedAuth,
  type HttpRequestDraft,
  type Variables,
} from '@tiger-developer-platform/http-engine/request';
import NodeSettingsDialog, { type SettingsChange, type SettingsTarget } from './components/NodeSettingsDialog';
import type { InheritedAuth } from './components/HttpRequestView';
import { aiInFlight, createHttpTab, inFlight, isDirty, isHttpModuleTab, isHttpTab, isScenarioTab, isWebSocketTab, requestSnapshot, type AiFixState, type HttpModuleTab, type HttpTab, type SavedLink } from './tabs';
import { presentWebSocketTab, useWebSockets } from './useWebSockets';
import ScenariosPanel from './components/ScenariosPanel';
import { useScenarios } from './hooks/useScenarios';
import { useScenarioTabs } from './useScenarioTabs';
import { alertDialog, confirmDialog } from '../../core/lib/dialogs';

function presentHttpTab(tab: HttpTab): TabPresentation {
  const { method, url } = tab.request;
  const label = tab.saved?.name || tab.title || urlLabel(url) || 'New Request';
  const dirty = isDirty(tab);
  return {
    label,
    title: `${method} ${url || label}`,
    tooltip: `${method} ${url || '(no URL)'}`,
    icon: <span className={`font-mono text-[9.5px] font-bold ${METHOD_COLORS[method]}`}>{methodShort(method)}</span>,
    renamable: true,
    markers:
      tab.sending || dirty ? (
        <>
          {tab.sending && <Loader2 size={11} className="animate-spin text-blue-400" />}
          {dirty && <span className="h-1.5 w-1.5 rounded-full bg-amber-400" title="Unsaved changes" />}
        </>
      ) : undefined,
  };
}

const linkTo = (node: HttpCollectionNode, request: HttpRequestDraft): SavedLink => ({
  nodeId: node.id,
  name: node.name,
  snapshot: requestSnapshot(request),
});

/** The HTTP client in the window: request tabs, collections, environments and history. */
export function useHttpWorkbench(shell: ShellApi<HttpModuleTab>): ModuleWorkbench<HttpModuleTab> {
  const store = shell.tabs;
  const { setTabs } = store;
  const { history, add: addHistory, remove: removeHistory, clear: clearHistory } = useHttpHistory();
  const collections = useCollections();
  const environments = useEnvironments();
  const scenarios = useScenarios();
  // Collections and scenarios created by other modules (JMeter import).
  useDataChanged('http:collections', () => void collections.reload());
  useDataChanged('http:scenarios', () => void scenarios.reload());
  // Load tests show the same data. The lists of one change are told together.
  const { tree: savedTree } = collections;
  const { scenarios: savedScenarios } = scenarios;
  const { environments: savedEnvironments } = environments;
  useEffect(() => {
    if (!savedTree || !savedScenarios) return;
    const timer = window.setTimeout(() => notifyDataChanged('http:saved'), 100);
    return () => window.clearTimeout(timer);
  }, [savedTree, savedScenarios, savedEnvironments]);
  const [saveDialogTabId, setSaveDialogTabId] = useState<string | null>(null);
  const [environmentsOpen, setEnvironmentsOpen] = useState(false);
  /** Set by the collections tree: its commands for the panel header. */
  const collectionsControls = useRef<CollectionsControls | null>(null);
  const [certificatesOpen, setCertificatesOpen] = useState(false);
  const [exportTarget, setExportTarget] = useState<ExportTarget | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [settingsTarget, setSettingsTarget] = useState<SettingsTarget | null>(null);
  /** The collection, or a folder of it, being run. */
  const [runTarget, setRunTarget] = useState<{ collectionId: string; folderId: string | null } | null>(null);
  const { tree, change } = collections;
  const websockets = useWebSockets(store, environments, () => setEnvironmentsOpen(true));

  const httpTabs = store.tabs.filter(isHttpTab);
  const tabById = (id: string) => store.tabsRef.current.find((tab): tab is HttpTab => tab.id === id && isHttpTab(tab));
  const update = (id: string, patch: Partial<HttpTab>) => store.updateTab<HttpTab>(id, patch);

  const nodesById = useMemo(() => new Map((tree?.nodes ?? []).map((node) => [node.id, node])), [tree]);

  /** "Collection / Folder / Folder" of a saved request. */
  const locationOf = (nodeId: string): string | null => {
    const node = nodesById.get(nodeId);
    if (!node) return null;
    const path: string[] = [];
    for (let parent = node.parentId ? nodesById.get(node.parentId) : undefined; parent; parent = parent.parentId ? nodesById.get(parent.parentId) : undefined) {
      path.unshift(parent.name);
    }
    const collection = tree?.collections.find((item) => item.id === node.collectionId);
    return [collection?.name ?? 'Collection', ...path].join(' / ');
  };

  /** Variables for a request: its collection's, then the active environment's (which win). */
  const variablesFor = (tab: HttpTab | undefined): Variables => {
    const node = tab?.saved ? nodesById.get(tab.saved.nodeId) : undefined;
    const collection = node ? tree?.collections.find((item) => item.id === node.collectionId) : undefined;
    return collection ? { ...variablesOf(collection), ...environments.variables } : environments.variables;
  };

  /** The collection a saved request belongs to. */
  const collectionOf = (tab: HttpTab | undefined) => {
    const node = tab?.saved ? nodesById.get(tab.saved.nodeId) : undefined;
    return node ? tree?.collections.find((item) => item.id === node.collectionId) : undefined;
  };

  /** Saves one variable value from the address bar into the environment or the request's collection. */
  const saveVariable = async (tab: HttpTab, origin: VariableOrigin, name: string, value: string): Promise<boolean> => {
    if (origin === 'environment') {
      const environment = environments.active;
      if (!environment) return false;
      const saved = await environments.save(environment.id, {
        name: environment.name,
        variables: setVariables(environment.variables, { [name]: value }),
      });
      return Boolean(saved);
    }
    const collection = collectionOf(tab);
    if (!collection) return false;
    const saved = await change(() =>
      httpApi.updateCollectionSettings(collection.id, {
        variables: setVariables(collection.variables, { [name]: value }),
        auth: collection.auth,
      }),
    );
    return Boolean(saved);
  };

  /** What a saved request inherits: the nearest folder auth, else the collection's. */
  const inheritedFor = (tab: HttpTab | undefined): InheritedAuth | null =>
    inheritedForNode(tab?.saved ? nodesById.get(tab.saved.nodeId) : undefined);

  const inheritedForNode = (node: HttpCollectionNode | undefined): InheritedAuth | null => {
    const collection = node ? tree?.collections.find((item) => item.id === node.collectionId) : undefined;
    if (!node || !collection) return null;
    const { auth, folder, owner } = inheritedAuthOf(node, collection, nodesById);
    return folder
      ? { auth, owner, source: `the folder "${folder.name}"`, onEdit: () => setSettingsTarget({ kind: 'folder', folder }) }
      : { auth, owner, source: `the collection "${collection.name}"`, onEdit: () => setSettingsTarget({ kind: 'collection', collection, section: 'auth' }) };
  };

  /** Scripts run before a request: the collection's, its folders' (outermost first), then its own. */
  const scriptsFor = (node: HttpCollectionNode | undefined, request: HttpRequestDraft): ScriptSource[] =>
    preRequestScripts(node, node ? tree?.collections.find((item) => item.id === node.collectionId) : undefined, nodesById, request);

  /**
   * Runs the scripts of a request with the given variables (collection and
   * environment layers); the scopes a script may change follow the active
   * environment and whether the request is in a collection.
   */
  const runScriptsFor = (
    scripts: ScriptSource[],
    request: HttpRequestDraft,
    variables: Record<VariableScope, Variables>,
    inCollection: boolean,
    requestName: string,
    iteration: number,
    signal: AbortSignal,
  ) =>
    runScripts(
      scripts,
      {
        variables,
        locals: {},
        request: scriptRequestOf(request),
        scopes: { environment: environments.active !== null, collection: inCollection },
        environmentName: environments.active?.name ?? null,
        requestName,
        iteration,
      },
      { send: (sent, abort) => httpApi.send(sent, abort), signal, insecure: request.options.insecure },
    );

  /** Whose OAuth token a request uses: its own (saved or unsaved), or that of the folder or collection it inherits from. */
  const oauthOwnerFor = (tab: HttpTab): string | null => {
    if (tab.request.auth.type === 'inherit') return inheritedFor(tab)?.owner ?? null;
    return tab.saved ? `node-${tab.saved.nodeId}` : `tab-${tab.id}`;
  };

  /** The request with inherited auth written in (for copies that leave the collection). */
  const standalone = (tab: HttpTab) => withInheritedAuth(tab.request, inheritedFor(tab)?.auth ?? null);

  /** Variables for OAuth token requests in the settings dialog (the dialog adds the collection's own as edited). */
  const settingsVariables = (target: SettingsTarget): Variables => {
    if (target.kind === 'collection') return environments.variables;
    const collection = tree?.collections.find((item) => item.id === target.folder.collectionId);
    return collection ? { ...variablesOf(collection), ...environments.variables } : environments.variables;
  };

  const saveSettings = async (target: SettingsTarget, settings: SettingsChange) =>
    (await change<unknown>(() =>
      target.kind === 'collection'
        ? httpApi.updateCollectionSettings(target.collection.id, { variables: settings.variables ?? [], auth: settings.auth, script: settings.script })
        : httpApi.updateNode(target.folder.id, { auth: settings.auth, script: settings.script }),
    )) !== null;

  // Linked tabs follow the collections: renamed requests rename the tab, deleted ones unlink it.
  useEffect(() => {
    if (!tree) return;
    const nodes = new Map(tree.nodes.map((node) => [node.id, node]));
    setTabs((tabs) => {
      let changed = false;
      const next = tabs.map((tab) => {
        if (!isHttpTab(tab) || !tab.saved) return tab;
        const node = nodes.get(tab.saved.nodeId);
        if (node && node.name === tab.saved.name) return tab;
        changed = true;
        return { ...tab, saved: node ? { ...tab.saved, name: node.name } : null };
      });
      return changed ? next : tabs;
    });
  }, [tree, setTabs]);

  const openTab = (request?: Partial<HttpRequestDraft>, after?: string, saved: SavedLink | null = null) => {
    const tab = createHttpTab(request, null, saved);
    store.addTab(tab, { after });
    return tab.id;
  };

  /** Opens a saved request (or shows the tab that already has it). */
  const openNode = (node: HttpCollectionNode) => {
    if (node.kind !== 'request') return;
    const open = httpTabs.find((tab) => tab.saved?.nodeId === node.id);
    if (open) {
      store.setActiveTabId(open.id);
      return;
    }
    const request = createRequest(node.request);
    openTab(request, undefined, linkTo(node, request));
  };

  // ---------------------------------------------------------------------------
  // Sending
  // ---------------------------------------------------------------------------

  /**
   * Saves extracted values into the active environment or the request's
   * collection. Results that could not be saved get a message.
   */
  const saveExtracted = async (
    collectionId: string | null,
    results: ExtractResult[],
    /** Changes the pre-request scripts already saved: kept, since the lists here predate them. */
    prior: VariableChanges = { environment: {}, collection: {} },
  ): Promise<ExtractResult[]> => {
    const environment = environments.active;
    const collection = collectionId ? tree?.collections.find((item) => item.id === collectionId) : undefined;
    const values: VariableChanges = { environment: { ...prior.environment }, collection: { ...prior.collection } };
    const checked = results.map((result) => {
      if (result.value === null) return result;
      if (result.scope === 'environment' && !environment) return { ...result, message: 'Not saved: no environment is selected.' };
      if (result.scope === 'collection' && !collection) return { ...result, message: 'Not saved: the request is not in a collection.' };
      values[result.scope][result.variable] = result.value;
      return result;
    });
    const failed = new Set<VariableScope>();
    if (environment && Object.keys(values.environment).length) {
      const saved = await environments.save(environment.id, {
        name: environment.name,
        variables: setVariables(environment.variables, values.environment),
      });
      if (!saved) failed.add('environment');
    }
    if (collection && Object.keys(values.collection).length) {
      const saved = await change(() =>
        httpApi.updateCollectionSettings(collection.id, {
          variables: setVariables(collection.variables, values.collection),
          auth: collection.auth,
        }),
      );
      if (!saved) failed.add('collection');
    }
    return checked.map((result) =>
      result.message === null && failed.has(result.scope) ? { ...result, message: `Not saved: the ${result.scope} could not be updated.` } : result,
    );
  };

  /** `changed`: the request as just changed, which the tab does not have until the next render. */
  const send = async (id: string, changed?: HttpRequestDraft) => {
    const current = tabById(id);
    if (!current || current.sending) return;
    const tab = changed ? { ...current, request: changed } : current;
    if (!tab.request.url.trim()) {
      update(id, { error: 'Enter the address to send the request to.', response: null });
      return;
    }
    const graphqlProblem = tab.request.bodyMode === 'graphql' ? graphqlVariablesProblem(tab.request.graphql.variables) : null;
    if (graphqlProblem) {
      update(id, { error: graphqlProblem, response: null, testResults: null, extractResults: null });
      return;
    }
    const controller = new AbortController();
    inFlight.set(id, controller);
    // An analysis is about the previous result.
    closeAiFix(id);
    update(id, { sending: true, error: null });
    const request = standalone(tab);
    const node = tab.saved ? nodesById.get(tab.saved.nodeId) : undefined;
    const collection = node ? tree?.collections.find((item) => item.id === node.collectionId) : undefined;
    try {
      // Pre-request scripts may change the request and the variables it is filled in with.
      let sent = request;
      let variables = variablesFor(tab);
      let scriptChanges: VariableChanges = { environment: {}, collection: {} };
      const scripts = scriptsFor(node, tab.request);
      if (scripts.length) {
        const outcome = await runScriptsFor(
          scripts,
          request,
          { environment: { ...environments.variables }, collection: collection ? variablesOf(collection) : {} },
          Boolean(collection),
          tab.saved?.name || tab.title || urlLabel(request.url),
          1,
          controller.signal,
        );
        update(id, { scriptLogs: outcome.logs });
        if (hasChanges(outcome.changes)) await saveExtracted(collection?.id ?? null, [], outcome.changes);
        if (controller.signal.aborted) throw new Error('Cancelled.');
        if (outcome.error) {
          update(id, { sending: false, response: null, testResults: null, extractResults: null, error: `Pre-request script failed: ${outcome.error}` });
          return;
        }
        scriptChanges = outcome.changes;
        sent = applyScriptRequest(request, outcome.state.request);
        variables = scriptVariables(outcome.state);
      } else {
        update(id, { scriptLogs: null });
      }
      if (!sent.url.trim()) throw new Error('The pre-request script left the request without an address.');
      // Files chosen in the browser are sent as base64; the desktop app sends their paths.
      const contents: Record<string, string> = {};
      for (const row of filesInMemory(sent)) {
        const file = pickedFiles.get(row.id);
        if (!file) throw new Error(`Choose the file for "${row.name}" again: files chosen in the browser are not kept after a reload.`);
        contents[row.id] = await fileBase64(file);
      }
      const response = await httpApi.send(toSendRequest(sent, variables, null, contents, oauthOwnerFor(tab)), controller.signal);
      const testResults = runTests(request.tests, response, (text) => fillVariables(text, variables));
      const extractResults = request.extracts.length
        ? await saveExtracted(collection?.id ?? null, extractValues(request.extracts, response, (text) => fillVariables(text, variables)), scriptChanges)
        : [];
      update(id, {
        sending: false,
        response,
        error: null,
        testResults: testResults.length ? testResults : null,
        extractResults: extractResults.length ? extractResults : null,
      });
      addHistory({ request, status: response.status, totalMs: response.totalMs });
    } catch (error) {
      if (controller.signal.aborted) {
        update(id, { sending: false });
        return;
      }
      update(id, { sending: false, response: null, testResults: null, extractResults: null, error: errorMessage(error, 'The request failed.') });
      addHistory({ request, status: null, totalMs: null });
    } finally {
      if (inFlight.get(id) === controller) inFlight.delete(id);
    }
  };

  // ---------------------------------------------------------------------------
  // Fix with AI
  // ---------------------------------------------------------------------------

  const closeAiFix = (id: string) => {
    aiInFlight.get(id)?.abort();
    aiInFlight.delete(id);
    update(id, { aiFix: null });
  };

  /** Sends the prepared report and shows the answer. */
  const analyze = async (id: string, state: AiFixState | null | undefined) => {
    if (!state?.report || !state.target || aiInFlight.has(id)) return;
    const controller = new AbortController();
    aiInFlight.set(id, controller);
    update(id, { aiFix: { ...state, status: 'running', result: null, error: null } });
    try {
      const result = await aiApi.fixRequest({ context: state.report.text, provider: state.target.id, model: state.target.model }, controller.signal);
      if (!controller.signal.aborted) update(id, { aiFix: { ...state, status: 'done', result, error: null } });
    } catch (error) {
      if (!controller.signal.aborted) update(id, { aiFix: { ...state, status: 'failed', error: errorMessage(error, 'The analysis failed.') } });
    } finally {
      if (aiInFlight.get(id) === controller) aiInFlight.delete(id);
    }
  };

  const reportOf = (tab: HttpTab, sendBodies: boolean) =>
    buildReport({
      request: tab.request,
      inheritedAuth: inheritedFor(tab)?.auth ?? null,
      variables: variableSources(collectionOf(tab)?.variables, environments.active?.variables),
      response: tab.response,
      error: tab.error,
      testResults: tab.testResults,
      scriptLogs: tab.scriptLogs,
      sendBodies,
    });

  /** Prepares the report of the tab's last result; sends it at once unless the user wants to see it first. */
  const startAiFix = async (id: string) => {
    const base = { id: newId(), report: null, target: null, snapshot: '', result: null, error: null };
    try {
      const settings = await aiApi.settings();
      const tab = tabById(id);
      if (!tab || tab.sending) return;
      const target = settings.providers.find((provider) => provider.id === settings.provider) ?? null;
      if (!settings.ready || !target) {
        update(id, { aiFix: { ...base, status: 'setup' } });
        return;
      }
      const report = reportOf(tab, settings.sendBodies);
      const state: AiFixState = { ...base, status: 'preview', report, target, snapshot: requestSnapshot(tab.request) };
      update(id, { aiFix: state });
      if (!settings.confirmSend) await analyze(id, state);
    } catch (error) {
      update(id, { aiFix: { ...base, status: 'failed', error: errorMessage(error, 'The AI settings could not be read.') } });
    }
  };

  /** The request with its last result for the AI chat; secrets are hidden. */
  const chatAttachment = async (id: string): Promise<AiChatAttachment> => {
    const { sendBodies } = await aiApi.settings();
    const tab = tabById(id);
    if (!tab) throw new Error('The request was closed.');
    const { text, hider } = reportOf(tab, sendBodies);
    return { kind: 'request', title: hider.text(presentHttpTab(tab).label), text };
  };
  useChatLink({
    sources: () => httpTabs.filter((tab) => tab.request.url.trim()).map((tab) => ({ group: 'HTTP Request', label: presentHttpTab(tab).label, load: () => chatAttachment(tab.id) })),
    openCurl: (command) => {
      const { request, warnings } = parseCurl(command);
      openTab(request);
      const notes = [...(hasPlaceholder(command) ? ['Values such as [[secret:1]] stand for secrets that were not sent to the model. Fill them in before you send the request.'] : []), ...warnings];
      if (notes.length) void alertDialog(notes.join('\n\n'));
    },
  });

  const applyAiFix = (id: string, request: HttpRequestDraft, sendAfter: boolean) => {
    const tab = tabById(id);
    if (!tab) return;
    update(id, { request, aiFix: null, aiUndo: { before: tab.request, after: requestSnapshot(request) } });
    if (sendAfter) void send(id, request);
  };

  /** Reads a GraphQL schema with an introspection query to the tab's address (its headers and auth). */
  const fetchSchema = async (id: string) => {
    const tab = tabById(id);
    if (!tab) return;
    if (!tab.request.url.trim()) throw new Error('Enter the GraphQL address first.');
    const request = { ...standalone(tab), method: 'POST' as const, bodyMode: 'graphql' as const, graphql: { query: INTROSPECTION_QUERY, variables: '' } };
    const response = await httpApi.send(toSendRequest(request, variablesFor(tab), null, {}, oauthOwnerFor(tab)));
    if (response.truncated) throw new Error('The schema is larger than the response size limit.');
    try {
      update(id, { graphqlSchema: parseSchema(response.bodyEncoding === 'text' ? response.body : '') });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(response.status >= 400 ? `${reason} (HTTP ${response.status})` : reason, { cause: error });
    }
  };

  /** The request of a run step for the service: inherited auth, files and the run's variables. */
  const prepareRun = async (item: RunItem, variables: Variables) => {
    const graphqlProblem = item.request.bodyMode === 'graphql' ? graphqlVariablesProblem(item.request.graphql.variables) : null;
    if (graphqlProblem) throw new Error(graphqlProblem);
    const inherited = inheritedForNode(item.node);
    const contents: Record<string, string> = {};
    for (const row of filesInMemory(withInheritedAuth(item.request, inherited?.auth ?? null))) {
      const file = pickedFiles.get(row.id);
      if (!file) throw new Error(`Choose the file for "${row.name}" again: files chosen in the browser are not kept after a reload.`);
      contents[row.id] = await fileBase64(file);
    }
    const owner = item.request.auth.type === 'inherit' ? (inherited?.owner ?? null) : `node-${item.node.id}`;
    return toSendRequest(item.request, variables, inherited?.auth ?? null, contents, owner);
  };

  const cancel = (id: string) => {
    inFlight.get(id)?.abort();
    inFlight.delete(id);
    update(id, { sending: false });
  };

  // ---------------------------------------------------------------------------
  // Saving
  // ---------------------------------------------------------------------------

  /** Saves the tab into its saved request, or asks where to save it. */
  const save = async (id: string, saveAs = false) => {
    const tab = tabById(id);
    if (!tab) return;
    if (!tab.saved || saveAs || !nodesById.has(tab.saved.nodeId)) {
      if (tree) setSaveDialogTabId(id);
      return;
    }
    const request = tab.request;
    const node = await change(() => httpApi.updateNode(tab.saved!.nodeId, { request: request as unknown as Record<string, unknown> }));
    if (node) update(id, { saved: linkTo(node, request), title: null });
  };

  const saveTo = async (tabId: string, target: SaveTarget) => {
    const tab = tabById(tabId);
    setSaveDialogTabId(null);
    if (!tab) return;
    const request = tab.request;
    const node = await change(async () => {
      const collectionId = target.collectionId ?? (await httpApi.createCollection(target.newCollection)).id;
      return httpApi.createNode({
        collectionId,
        parentId: target.parentId,
        kind: 'request',
        name: target.name,
        request: request as unknown as Record<string, unknown>,
      });
    });
    if (!node) return;
    update(tabId, { saved: linkTo(node, request), title: null });
    // The token got for the unsaved tab goes with it.
    if (!tab.saved && request.auth.type === 'oauth2') void httpApi.oauthMove(`tab-${tabId}`, `node-${node.id}`).catch(() => undefined);
  };

  // ---------------------------------------------------------------------------
  // Import
  // ---------------------------------------------------------------------------

  /** Imports the files in order and stops at the first that fails. */
  const importBatch = async ({ imports, selectEnvironment }: ImportBatch): Promise<boolean> => {
    let select = selectEnvironment || !environments.active;
    for (const parsed of imports) {
      if (!(await importParsed(parsed, select))) return false;
      // The first environment is the one selected.
      if (parsed.kind === 'environment') select = false;
    }
    return true;
  };

  const importParsed = async (parsed: ParsedImport, selectEnvironment: boolean): Promise<boolean> => {
    if (parsed.kind === 'curl') {
      openTab(parsed.request);
      return true;
    }
    if (parsed.kind === 'native') {
      // Environments first: a failed collection then leaves nothing half-imported behind it.
      for (const environment of parsed.environments) {
        const saved = await environments.save(null, {
          name: environment.name,
          variables: environment.variables.map((variable) => ({ id: newId(), ...variable })),
        });
        if (!saved) return false;
        if (!environments.active) environments.setActiveId(saved.id);
      }
      for (const collection of parsed.collections) {
        const imported = await change(() =>
          httpApi.importCollection({
            name: collection.name,
            items: collection.items,
            variables: collection.variables.map((variable) => ({ id: newId(), ...variable })),
            auth: collection.auth as unknown as Record<string, unknown> | null,
            script: collection.script,
          }),
        );
        if (!imported) return false;
      }
      if (parsed.collections.length) shell.revealSidebar('http');
      return true;
    }
    const variables = parsed.variables.map((variable) => ({ id: newId(), ...variable }));
    if (parsed.kind === 'environment') {
      const saved = await environments.save(null, { name: parsed.name, variables });
      if (saved && selectEnvironment) environments.setActiveId(saved.id);
      return saved !== null;
    }
    const imported = await change(() =>
      httpApi.importCollection({
        name: parsed.name,
        items: parsed.items,
        variables,
        auth: parsed.auth as unknown as Record<string, unknown> | null,
        script: parsed.script,
      }),
    );
    if (!imported) return false;
    shell.revealSidebar('http');
    return true;
  };

  // ---------------------------------------------------------------------------
  // Collections panel
  // ---------------------------------------------------------------------------

  const scenarioTabs = useScenarioTabs({
    store,
    scenarios,
    tree,
    nodesById,
    environments,
    saveShortcut: shell.key('saveQuery'),
    editCollection: (collection) => setSettingsTarget({ kind: 'collection', collection, section: 'variables' }),
    saveCollectionVariables: async (collection, variables) =>
      (await change(() => httpApi.updateCollectionSettings(collection.id, { variables, auth: collection.auth }))) !== null,
    prepare: prepareRun,
    // In a scenario run both scopes are the run's own, so scripts may always set them.
    preRequest: (item, variables, iteration, signal, environmentName, data) => {
      const scripts = scriptsFor(item.node, item.request);
      if (!scripts.length) return Promise.resolve(null);
      return runScripts(
        scripts,
        {
          variables,
          locals: {},
          request: scriptRequestOf(item.request),
          scopes: { environment: true, collection: true },
          environmentName,
          requestName: item.node.name,
          iteration,
          iterationData: data ?? {},
        },
        { send: (sent, abort) => httpApi.send(sent, abort), signal, insecure: item.request.options.insecure },
      );
    },
    openRequest: (node) => openNode(node),
    onManageEnvironments: () => setEnvironmentsOpen(true),
  });

  // Opened from other modules (load tests). What this window does not know yet is read again.
  useItemOpener('http:request', (id) => {
    const known = nodesById.get(id);
    if (known) return openNode(known);
    void httpApi
      .collections()
      .then(async ({ nodes }) => {
        const node = nodes.find((item) => item.id === id);
        if (!node) return alertDialog('The request was deleted.');
        await collections.reload();
        openNode(node);
      })
      .catch((failure: unknown) => alertDialog(errorMessage(failure, 'The request could not be opened.')));
  });
  useItemOpener('http:scenario', (id) => {
    void httpApi
      .scenarios()
      .then((saved) => {
        const scenario = saved.find((item) => item.id === id);
        if (!scenario) return alertDialog('The scenario was deleted.');
        scenarioTabs.actions.open(scenario);
      })
      .catch((failure: unknown) => alertDialog(errorMessage(failure, 'The scenario could not be opened.')));
  });

  const actions: CollectionsActions = {
    open: openNode,
    import: () => setImportOpen(true),
    certificates: () => setCertificatesOpen(true),
    exportCollection: (collection) => setExportTarget({ kind: 'collection', collection, nodes: tree?.nodes ?? [] }),
    exportFolder: (folder) => {
      const collection = tree?.collections.find((item) => item.id === folder.collectionId);
      if (collection) setExportTarget({ kind: 'folder', collection, folder, nodes: tree?.nodes ?? [] });
    },
    run: (collectionId, folderId) => setRunTarget({ collectionId, folderId }),
    settings: setSettingsTarget,
    newCollection: async () => (await change(() => httpApi.createCollection('New Collection')))?.id ?? null,
    renameCollection: (id, name) => void change(() => httpApi.renameCollection(id, name)),
    deleteCollection: async (collection) => {
      if (await confirmDialog({ message: `Delete the collection "${collection.name}" with all its requests?`, confirmLabel: 'Delete', danger: true })) {
        void change(() => httpApi.deleteCollection(collection.id));
      }
    },
    newRequest: async (collectionId, parentId) => {
      const request = createRequest({ auth: { type: 'inherit' } });
      const node = await change(() =>
        httpApi.createNode({
          collectionId,
          parentId,
          kind: 'request',
          name: 'New Request',
          request: request as unknown as Record<string, unknown>,
        }),
      );
      if (node) openTab(request, undefined, linkTo(node, request));
    },
    newFolder: async (collectionId, parentId) =>
      (await change(() => httpApi.createNode({ collectionId, parentId, kind: 'folder', name: 'New Folder' })))?.id ?? null,
    renameNode: (id, name) => void change(() => httpApi.updateNode(id, { name })),
    duplicateNode: (id) => void change(() => httpApi.duplicateNode(id)),
    deleteNode: async (node) => {
      const what = node.kind === 'folder' ? `the folder "${node.name}" with everything in it` : `"${node.name}"`;
      if (await confirmDialog({ message: `Delete ${what}?`, confirmLabel: 'Delete', danger: true })) void change(() => httpApi.deleteNode(node.id));
    },
    moveNode: (id, target) => void change(() => httpApi.moveNode(id, { ...target })),
    copyCurl: (node) => {
      const tab = createHttpTab(createRequest(node.request), null, linkTo(node, createRequest(node.request)));
      void navigator.clipboard.writeText(toCurl(tab.request, variablesFor(tab), inheritedFor(tab)?.auth ?? null));
    },
    addToScenario: (source, scenario) => {
      const node = source.nodeId ? nodesById.get(source.nodeId) : undefined;
      const nodeIds = node?.kind === 'request' ? [node.id] : runOrder(tree?.nodes ?? [], source.collectionId, source.nodeId).map((item) => item.node.id);
      if (!nodeIds.length) {
        void alertDialog({ message: `"${source.name}" has no requests to add.` });
        return;
      }
      void scenarioTabs.addRequests(scenario, nodeIds, source.name);
    },
  };

  const activeTab = httpTabs.find((tab) => tab.id === store.activeTabId);
  const activeScenario = scenarioTabs.tabs.find((tab) => tab.id === store.activeTabId);

  // Ctrl+Enter sends the active request even when nothing in it has focus (the
  // request view handles the key itself when it has focus).
  const sendActive = useRef<() => void>(() => {});
  useEffect(() => {
    sendActive.current = () => {
      if (activeTab) void send(activeTab.id);
    };
  });
  const hasActiveRequest = Boolean(activeTab);
  useEffect(() => {
    if (!hasActiveRequest) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || event.key !== 'Enter' || !(event.ctrlKey || event.metaKey)) return;
      if (event.shiftKey || event.altKey) return;
      // Not while a dialog or menu is open, nor from a field of the title bar or sidebar.
      const target = event.target instanceof Element ? event.target : null;
      if (document.querySelector('[role="dialog"], [role="menu"]')) return;
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;
      event.preventDefault();
      sendActive.current();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [hasActiveRequest]);
  const dirtyNodeIds = new Set(httpTabs.filter(isDirty).map((tab) => tab.saved!.nodeId));
  const saveDialogTab = saveDialogTabId ? httpTabs.find((tab) => tab.id === saveDialogTabId) : undefined;

  return {
    owns: isHttpModuleTab,
    presentTab: (tab) => (isWebSocketTab(tab) ? presentWebSocketTab(tab) : isScenarioTab(tab) ? scenarioTabs.present(tab) : presentHttpTab(tab)),
    renderTab: (tab) => isWebSocketTab(tab) ? websockets.render(tab) : isScenarioTab(tab) ? scenarioTabs.render(tab) : (
      <HttpRequestView
        tab={tab}
        variables={variablesFor(tab)}
        variableSources={variableSources(collectionOf(tab)?.variables, environments.active?.variables)}
        scriptVariables={scriptVariableNames(scriptsFor(tab.saved ? nodesById.get(tab.saved.nodeId) : undefined, tab.request))}
        collectionName={collectionOf(tab)?.name ?? null}
        onSaveVariable={(origin, name, value) => saveVariable(tab, origin, name, value)}
        onOpenVariableOrigin={(origin) => {
          const collection = collectionOf(tab);
          if (origin === 'environment') setEnvironmentsOpen(true);
          else if (collection) setSettingsTarget({ kind: 'collection', collection, section: 'variables' });
        }}
        inheritedAuth={inheritedFor(tab)}
        location={tab.saved ? locationOf(tab.saved.nodeId) : null}
        dirty={isDirty(tab)}
        environments={environments}
        saveShortcut={shell.key('saveQuery')}
        onChange={(request) => update(tab.id, { request })}
        onSend={() => void send(tab.id)}
        onFetchSchema={() => fetchSchema(tab.id)}
        onCancel={() => cancel(tab.id)}
        ai={{
          start: () => void startAiFix(tab.id),
          analyze: () => void analyze(tab.id, tab.aiFix),
          close: () => closeAiFix(tab.id),
          openSettings: () => shell.openSettings('ai'),
          apply: (request, sendAfter) => applyAiFix(tab.id, request, sendAfter),
          undo: () => tab.aiUndo && update(tab.id, { request: tab.aiUndo.before, aiUndo: null }),
        }}
        onSave={() => void save(tab.id)}
        onManageEnvironments={() => setEnvironmentsOpen(true)}
        onManageCertificates={() => setCertificatesOpen(true)}
      />
    ),
    tabMenu: (tab) => isWebSocketTab(tab) ? [
      { label: 'Duplicate Connection', onSelect: () => void websockets.open(structuredClone(tab.draft), tab.id) },
      { separator: true },
    ] : isScenarioTab(tab) ? scenarioTabs.tabMenu(tab) : [
      { label: 'Save', shortcut: shell.key('saveQuery'), onSelect: () => void save(tab.id) },
      { label: 'Save As…', onSelect: () => void save(tab.id, true) },
      { label: 'Duplicate Request', onSelect: () => void openTab(structuredClone(standalone(tab)), tab.id) },
      {
        label: 'Copy as cURL',
        onSelect: () => void navigator.clipboard.writeText(toCurl(standalone(tab), variablesFor(tab))),
      },
      {
        label: 'Add to AI Chat',
        disabled: !tab.request.url.trim(),
        onSelect: () => void chatAttachment(tab.id).then(attachToChat, (error: unknown) => alertDialog(errorMessage(error, 'The request could not be attached.'))),
      },
      { separator: true },
    ],
    canCloseTab: async (tab) => {
      if (isWebSocketTab(tab)) return true;
      if (isScenarioTab(tab)) return scenarioTabs.canClose(tab);
      return (
        !isDirty(tab) ||
        confirmDialog({ message: `Close "${tab.saved?.name ?? tab.title}" without saving the changes?`, confirmLabel: "Don't save", danger: true })
      );
    },
    renameTab: (tab, title) => {
      const name = title.trim();
      if (isScenarioTab(tab)) scenarioTabs.rename(tab, title);
      else if (isHttpTab(tab) && tab.saved && name) void change(() => httpApi.updateNode(tab.saved!.nodeId, { name }));
      else update(tab.id, { title: name || null });
    },
    newTab: (beside) => openTab(undefined, beside?.id),
    menus: {
      file: [
        { label: 'New HTTP Request', onSelect: () => void openTab() },
        { label: 'New WebSocket Connection', onSelect: () => void websockets.open() },
        { label: 'New Collection…', onSelect: () => void actions.newCollection() },
        { label: 'New Scenario', onSelect: () => void scenarioTabs.actions.create() },
        { label: 'HTTP Environments…', onSelect: () => setEnvironmentsOpen(true) },
        { separator: true },
        { label: 'Import…', onSelect: () => setImportOpen(true) },
        {
          label: 'Export All…',
          disabled: !tree?.collections.length && !environments.environments.length,
          onSelect: () =>
            setExportTarget({
              kind: 'all',
              collections: tree?.collections ?? [],
              nodes: tree?.nodes ?? [],
              environments: environments.environments,
            }),
        },
        {
          label: 'Run Collection…',
          disabled: !tree?.collections.length,
          submenu: (tree?.collections ?? []).map((collection) => ({ label: collection.name, onSelect: () => setRunTarget({ collectionId: collection.id, folderId: null }) })),
          onSelect: () => undefined,
        },
        { separator: true },
        {
          label: 'Save',
          shortcut: shell.key('saveQuery'),
          disabled: !activeTab && !activeScenario,
          onSelect: () => {
            if (activeTab) void save(activeTab.id);
            else if (activeScenario) void scenarioTabs.save(activeScenario.id);
          },
        },
        {
          label: 'Save As…',
          disabled: !activeTab,
          onSelect: () => {
            if (activeTab) void save(activeTab.id, true);
          },
        },
      ],
    },
    sidebar: {
      label: 'HTTP Client',
      icon: <Globe size={19} />,
      content: (
        <HttpSidebar
          collections={
            <CollectionsPanel
              tree={tree}
              error={collections.error}
              activeNodeId={activeTab?.saved?.nodeId ?? null}
              dirtyNodeIds={dirtyNodeIds}
              actions={actions}
              scenarios={scenarios.scenarios}
              onRetry={() => void collections.reload()}
              controlsRef={collectionsControls}
            />
          }
          scenarios={
            <ScenariosPanel
              scenarios={scenarios.scenarios}
              error={scenarios.error}
              activeId={scenarioTabs.activeScenarioId}
              runningIds={scenarioTabs.runningIds}
              dirtyIds={scenarioTabs.dirtyIds}
              actions={scenarioTabs.actions}
              onRetry={() => void scenarios.reload()}
            />
          }
          history={history}
          onNew={() => void openTab()}
          onNewWebSocket={() => void websockets.open()}
          onOpen={(entry) => void openTab(structuredClone(entry.request))}
          onRemove={removeHistory}
          onClear={clearHistory}
          onEnvironments={() => setEnvironmentsOpen(true)}
          onSettings={() => shell.openSettings()}
          canLocate={Boolean(activeTab?.saved?.nodeId)}
          onLocate={() => collectionsControls.current?.locate()}
          onNewCollection={() => void collectionsControls.current?.newCollection()}
          onImport={actions.import}
          onCertificates={actions.certificates}
        />
      ),
    },
    overlays: (
      <>
        {saveDialogTab && tree && (
          <SaveRequestDialog
            tree={tree}
            initialName={
              saveDialogTab.title ||
              urlLabel(resolveVariables(saveDialogTab.request.url, variablesFor(saveDialogTab))) ||
              'New Request'
            }
            initialCollectionId={saveDialogTab.saved ? nodesById.get(saveDialogTab.saved.nodeId)?.collectionId : null}
            onSave={(target) => void saveTo(saveDialogTab.id, target)}
            onCancel={() => setSaveDialogTabId(null)}
          />
        )}
        {settingsTarget && (
          <NodeSettingsDialog
            target={settingsTarget}
            onSave={(settings) => saveSettings(settingsTarget, settings)}
            onClose={() => setSettingsTarget(null)}
            variables={settingsVariables(settingsTarget)}
          />
        )}
        {importOpen && <ImportDialog activeEnvironment={environments.active ? environments.variables : null} onImport={importBatch} onClose={() => setImportOpen(false)} />}
        {environmentsOpen && (
          <EnvironmentsDialog
            environments={environments}
            onClose={() => setEnvironmentsOpen(false)}
            onExport={(environment) => {
              setEnvironmentsOpen(false);
              setExportTarget({ kind: 'environment', environment });
            }}
          />
        )}
        {exportTarget && (
          <ExportDialog target={exportTarget} onClose={() => setExportTarget(null)} />
        )}
        {certificatesOpen && <CertificatesDialog onClose={() => setCertificatesOpen(false)} />}
        {runTarget && tree && (() => {
          const collection = tree.collections.find((item) => item.id === runTarget.collectionId);
          if (!collection) return null;
          const folder = runTarget.folderId ? nodesById.get(runTarget.folderId) : undefined;
          // Variables and the environment as the run starts; the values it saves are added to these.
          const environment = environments.active;
          return (
            <RunnerDialog
              title={folder ? `${collection.name} / ${folder.name}` : collection.name}
              items={runOrder(tree.nodes, collection.id, runTarget.folderId)}
              environmentName={environment?.name ?? null}
              collectionVariables={variablesOf(collection)}
              environmentVariables={environments.variables}
              prepare={prepareRun}
              preRequest={(item, variables, iteration, signal) => {
                const scripts = scriptsFor(item.node, item.request);
                return scripts.length
                  ? runScriptsFor(scripts, item.request, variables, true, item.node.name, iteration, signal)
                  : Promise.resolve(null);
              }}
              send={(request, signal) => httpApi.send(request, signal)}
              saveVariables={async (values) => {
                if (environment && Object.keys(values.environment).length) {
                  await environments.save(environment.id, { name: environment.name, variables: setVariables(environment.variables, values.environment) });
                }
                if (Object.keys(values.collection).length) {
                  await change(() =>
                    httpApi.updateCollectionSettings(collection.id, {
                      variables: setVariables(collection.variables, values.collection),
                      auth: collection.auth,
                    }),
                  );
                }
              }}
              onClose={() => setRunTarget(null)}
            />
          );
        })()}
      </>
    ),
  };
}
