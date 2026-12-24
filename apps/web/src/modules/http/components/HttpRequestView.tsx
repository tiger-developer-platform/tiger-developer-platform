import { useRef, useState } from 'react';
import type { HttpMethod } from '@tiger-developer-platform/contracts';
import VariableUrlField from './VariableUrlField';
import type { VariableOrigin, VariableSource } from '../lib/variable-sources';

import CodeEditor from '../../../core/components/CodeEditor';
import ResizeHandle from '../../../core/components/ResizeHandle';
import { Segmented } from '../../../core/components/settingsControls';
import { AlertTriangle, Info, Loader2, Save, Send, Settings2, Sparkles, X } from '../../../core/icons';
import { formatShortcut } from '../../../core/lib/menu';
import { shortcutFromEvent } from '../../../core/lib/shortcuts';
import type { Environments } from '../hooks/useEnvironments';
import { isCurlCommand, parseCurl } from '../lib/curl';
import {
  bodyAllowed,
  HTTP_METHODS,
  carriedFields,
  paramsFromUrl,
  resolveVariables,
  unresolvedVariables,
  urlWithParams,
  describeAuth,
  withInheritedAuth,
  type BodyMode,
  type HttpRequestDraft,
  type RequestAuth,
  type Variables,
} from '@tiger-developer-platform/http-engine/request';
import { requestSnapshot, type HttpTab } from '../tabs';
import { isFailure } from '../lib/ai-report';
import AiFixPanel from './AiFixPanel';
import AuthEditor from './AuthEditor';
import CertificateHint from './CertificateHint';
import GraphqlEditor from './GraphqlEditor';
import KeyValueEditor from './KeyValueEditor';
import MultipartEditor from './MultipartEditor';
import { METHOD_COLORS } from '../../../core/lib/methodStyle';
import ResponsePanel from './ResponsePanel';
import RequestSettings from './RequestSettings';
import ScriptEditor from './ScriptEditor';
import SubTabs from '../../../core/components/SubTabs';
import TestsEditor from './TestsEditor';

/** Auth a saved request can inherit, and where it comes from. */
export interface InheritedAuth {
  auth: RequestAuth | null;
  /** E.g. 'the folder "Admin"'. */
  source: string;
  /** Owner of the auth's OAuth token: "node-<folder id>" or "col-<collection id>". */
  owner: string;
  onEdit: () => void;
}

/** Actions of "Fix with AI". */
export interface AiFixActions {
  start: () => void;
  analyze: () => void;
  close: () => void;
  openSettings: () => void;
  apply: (request: HttpRequestDraft, send: boolean) => void;
  undo: () => void;
}

interface HttpRequestViewProps {
  tab: HttpTab;
  /** Collection and environment variables (the environment wins). */
  variables: Variables;
  /** The same variables with where each comes from. */
  variableSources: Record<string, VariableSource>;
  /** Names its pre-request scripts set: they have a value once the request is sent. */
  scriptVariables: ReadonlySet<string>;
  /** Name of the request's collection (null: not saved in one). */
  collectionName: string | null;
  onSaveVariable: (origin: VariableOrigin, name: string, value: string) => Promise<boolean>;
  onOpenVariableOrigin: (origin: VariableOrigin) => void;
  /** null: the request is not in a collection (nothing to inherit). */
  inheritedAuth: InheritedAuth | null;
  /** "Collection / Folder" of the saved request (null: not saved). */
  location: string | null;
  dirty: boolean;
  environments: Environments;
  /** Shortcut of Save (from the settings). */
  saveShortcut: string | undefined;
  onChange: (request: HttpRequestDraft) => void;
  onSend: () => void;
  /** Reads the GraphQL schema from the request's address into the tab. */
  onFetchSchema: () => Promise<void>;
  onCancel: () => void;
  ai: AiFixActions;
  onSave: () => void;
  onManageEnvironments: () => void;
  /** Opens the client certificates. */
  onManageCertificates: () => void;
}

type Section = 'params' | 'headers' | 'body' | 'auth' | 'script' | 'tests' | 'settings';

const DEFAULT_SPLIT = 0.45;
const enabledCount = (rows: Array<{ enabled: boolean; name: string }>) =>
  rows.filter((row) => row.enabled && row.name).length;

/** One HTTP request: address bar, request details above, response below. */
export default function HttpRequestView({
  tab,
  variables,
  variableSources,
  scriptVariables,
  collectionName,
  onSaveVariable,
  onOpenVariableOrigin,
  inheritedAuth,
  location,
  dirty,
  environments,
  saveShortcut,
  onChange,
  onSend,
  onFetchSchema,
  onCancel,
  ai,
  onSave,
  onManageEnvironments,
  onManageCertificates,
}: HttpRequestViewProps) {
  const { request } = tab;
  const unresolved = unresolvedVariables(withInheritedAuth(request, inheritedAuth?.auth ?? null), variables).filter((name) => !scriptVariables.has(name));
  /** Shown after a cURL command was pasted into the address bar. */
  const [pasteNotice, setPasteNotice] = useState<string | null>(null);
  const resolvedUrl = resolveVariables(request.url, variables);
  const [section, setSection] = useState<Section>('params');
  const [split, setSplit] = useState(DEFAULT_SPLIT);
  const areaRef = useRef<HTMLDivElement>(null);
  const update = (patch: Partial<HttpRequestDraft>) => onChange({ ...request, ...patch });
  const failed = isFailure(tab.response, tab.error, tab.testResults);
  const canUndoAi = tab.aiUndo !== null && tab.aiUndo.after === requestSnapshot(request);
  const canHaveBody = bodyAllowed(request.method);

  return (
    <div
      className="flex h-full flex-col bg-(--c-111318)"
      // Ctrl+Enter sends from anywhere in the request, editors included (their
      // own Ctrl+Enter, such as inserting a line, gives way to it).
      onKeyDownCapture={(event) => {
        if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && !event.repeat) {
          event.preventDefault();
          event.stopPropagation();
          onSend();
        }
      }}
      onKeyDown={(event) => {
        if (saveShortcut && shortcutFromEvent(event.nativeEvent, window.desktopAPI?.platform === 'darwin') === saveShortcut) {
          event.preventDefault();
          event.stopPropagation();
          onSave();
        }
      }}
    >
      {/* Where the request is saved, and the environment in use */}
      <div className="flex h-9 shrink-0 items-center gap-2 border-b border-(--c-252a33) px-3 text-xs">
        <div className="flex min-w-0 flex-1 items-center gap-1.5" title={location ? `${location} / ${tab.saved?.name}` : undefined}>
          {location && tab.saved ? (
            <>
              <span className="truncate text-(--c-737d8d)">{location} /</span>
              <span className="shrink-0 truncate font-medium text-(--c-e5e7eb)">{tab.saved.name}</span>
              {dirty && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-400" title="Unsaved changes" />}
            </>
          ) : (
            <span className="truncate text-(--c-626b7a)">Not saved in a collection</span>
          )}
        </div>
        <button
          type="button"
          onClick={onSave}
          title={`Save${saveShortcut ? ` (${formatShortcut(saveShortcut)})` : ''}`}
          className={`flex shrink-0 items-center gap-1.5 rounded px-2 py-1 ${
            dirty || !tab.saved ? 'text-(--c-c4c9d2) hover:bg-(--c-252a34) hover:text-white' : 'text-(--c-626b7a) hover:bg-(--c-252a34)'
          }`}
        >
          <Save size={13} />
          Save
        </button>
        <div className="h-4 w-px bg-(--c-2b303b)" />
        <select
          aria-label="Environment"
          value={environments.activeId ?? ''}
          onChange={(event) => environments.setActiveId(event.target.value || null)}
          className={`h-6 max-w-[200px] shrink-0 cursor-pointer rounded border border-(--c-303541) bg-(--c-171b24) px-1.5 text-xs outline-none focus:border-blue-500 ${
            environments.active ? 'text-emerald-300' : 'text-(--c-858d9b)'
          }`}
        >
          <option value="">No environment</option>
          {environments.environments.map((environment) => (
            <option key={environment.id} value={environment.id}>
              {environment.name}
            </option>
          ))}
        </select>
        <button
          type="button"
          onClick={onManageEnvironments}
          title="Manage environments"
          aria-label="Manage environments"
          className="shrink-0 rounded p-1 text-(--c-737d8d) hover:bg-(--c-252a34) hover:text-white"
        >
          <Settings2 size={14} />
        </button>
      </div>

      {/* Address bar */}
      <form
        className="flex shrink-0 items-center gap-2 border-b border-(--c-252a33) px-3 py-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (tab.sending) onCancel();
          else onSend();
        }}
      >
        <div className="flex min-w-0 flex-1 items-center rounded-md border border-(--c-343a46) bg-(--c-171b24) focus-within:border-blue-500">
          <select
            aria-label="Method"
            value={request.method}
            onChange={(event) => update({ method: event.target.value as HttpMethod })}
            className={`h-8 shrink-0 cursor-pointer rounded-l-md border-r border-(--c-343a46) bg-transparent pl-3 pr-1 font-mono text-xs font-semibold outline-none ${METHOD_COLORS[request.method]}`}
          >
            {HTTP_METHODS.map((method) => (
              <option key={method} value={method} className="bg-(--c-171b24) text-(--c-d5d8df)">
                {method}
              </option>
            ))}
          </select>
          <VariableUrlField
            resolvedUrl={resolvedUrl}
            sources={variableSources}
            scriptVariables={scriptVariables}
            environmentName={environments.active?.name ?? null}
            collectionName={collectionName}
            onSaveVariable={onSaveVariable}
            onOpenOrigin={onOpenVariableOrigin}
            inputProps={{
              'aria-label': 'URL',
              value: request.url,
              placeholder: 'https://api.example.com/resource or localhost:3000/health',
              spellCheck: false,
              autoFocus: !request.url,
              onChange: (event) => update({ url: event.target.value, params: paramsFromUrl(event.target.value, request.params) }),
              onPaste: (event) => {
                const pasted = event.clipboardData.getData('text');
                if (!isCurlCommand(pasted)) return;
                try {
                  const { request: imported, warnings } = parseCurl(pasted);
                  event.preventDefault();
                  onChange(imported);
                  setPasteNotice(['Imported from cURL.', ...warnings].join(' '));
                } catch {
                  // Not a command we can read: paste it as text.
                }
              },
            }}
          />
        </div>
        <button
          type="submit"
          title={tab.sending ? 'Cancel the request' : `Send (${formatShortcut('Ctrl+Enter')})`}
          className={`flex h-8 items-center gap-2 rounded-md px-4 text-xs font-medium text-[white] transition ${
            tab.sending ? 'bg-(--c-343a46) hover:bg-(--c-404757)' : 'bg-blue-600 hover:bg-blue-500'
          }`}
        >
          {tab.sending ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />}
          {tab.sending ? 'Cancel' : 'Send'}
        </button>
      </form>

      {pasteNotice && (
        <p className="flex shrink-0 items-center gap-1.5 border-b border-(--c-252a33) bg-blue-500/10 px-3 py-1 text-[11px] text-blue-300">
          <Info size={12} className="shrink-0" />
          <span className="min-w-0 flex-1 truncate" title={pasteNotice}>
            {pasteNotice}
          </span>
          <button type="button" aria-label="Dismiss" onClick={() => setPasteNotice(null)} className="shrink-0 hover:text-white">
            <X size={12} />
          </button>
        </p>
      )}
      {canUndoAi && (
        <p role="status" className="flex shrink-0 items-center gap-1.5 border-b border-(--c-252a33) bg-violet-500/10 px-3 py-1 text-[11px] text-violet-300">
          <Sparkles size={12} className="shrink-0" />
          <span className="min-w-0 flex-1 truncate">The AI's changes are in the request{tab.saved ? ', not saved yet' : ''}.</span>
          <button type="button" disabled={tab.sending} onClick={ai.undo} className="shrink-0 font-medium hover:underline disabled:opacity-50">
            Undo
          </button>
        </p>
      )}
      {unresolved.length > 0 && (
        <p className="flex shrink-0 items-center gap-1.5 border-b border-(--c-252a33) bg-amber-500/10 px-3 py-1 text-[11px] text-amber-300">
          <AlertTriangle size={12} className="shrink-0" />
          <span className="truncate">
            Not defined {environments.active ? `in "${environments.active.name}" or the collection` : '(no environment selected)'}:{' '}
            <span className="font-mono">{unresolved.map((name) => `{{${name}}}`).join(', ')}</span>
          </span>
        </p>
      )}

      <div ref={areaRef} className="flex min-h-0 flex-1 flex-col">
        {/* Request details */}
        <div className="flex min-h-0 flex-col" style={{ height: `${split * 100}%` }}>
          <SubTabs<Section>
            label="Request"
            value={section}
            onChange={setSection}
            items={[
              { id: 'params', label: 'Params', badge: enabledCount(request.params) },
              { id: 'headers', label: 'Headers', badge: enabledCount(request.headers) },
              { id: 'body', label: 'Body', badge: canHaveBody && request.bodyMode !== 'none' ? '•' : null },
              { id: 'auth', label: 'Auth', badge: request.auth.type !== 'none' ? '•' : null },
              { id: 'script', label: 'Script', badge: request.preRequestScript.trim() ? '•' : null },
              {
                id: 'tests',
                label: 'Tests',
                badge: request.tests.filter((row) => row.enabled).length + request.extracts.filter((row) => row.enabled).length,
              },
              { id: 'settings', label: 'Settings' },
            ]}
          />
          <div className="min-h-0 flex-1 overflow-auto">
            {section === 'params' && (
              <KeyValueEditor
                label="Query parameters"
                rows={request.params}
                onChange={(params) => update({ params, url: urlWithParams(request.url, params) })}
                namePlaceholder="Parameter"
              />
            )}

            {section === 'headers' && (
              <>
                <KeyValueEditor
                  label="Headers"
                  rows={request.headers}
                  onChange={(headers) => update({ headers })}
                  namePlaceholder="Header"
                />
                <p className="px-3 py-2 text-[11px] text-(--c-626b7a)">
                  Authorization and Content-Type are added from Auth and Body unless set here.
                </p>
              </>
            )}

            {section === 'body' &&
              (canHaveBody ? (
                <div className="flex h-full min-h-0 flex-col">
                  <div className="shrink-0 px-3 py-2">
                    <Segmented<BodyMode>
                      label="Body type"
                      compact
                      value={request.bodyMode}
                      // GraphQL goes over POST; a GET request switches when GraphQL is chosen.
                      onChange={(bodyMode) =>
                        update({ bodyMode, ...(bodyMode === 'graphql' && request.method === 'GET' ? { method: 'POST' } : {}), ...carriedFields(request, bodyMode) })
                      }
                      options={[
                        ['none', 'None'],
                        ['json', 'JSON'],
                        ['text', 'Text'],
                        ['form', 'Form (urlencoded)'],
                        ['multipart', 'Multipart'],
                        ['graphql', 'GraphQL'],
                      ]}
                    />
                  </div>
                  {request.method === 'GET' && request.bodyMode !== 'none' && (
                    <p className="shrink-0 px-3 pb-2 text-xs text-amber-300/90">
                      This GET request is sent with a body. Some servers and proxies ignore or reject it; choose None to send none.
                    </p>
                  )}
                  {(request.bodyMode === 'json' || request.bodyMode === 'text') && (
                    <div className="min-h-0 flex-1 border-t border-(--c-252a33)">
                      <CodeEditor
                        value={request.body}
                        onChange={(body) => update({ body })}
                        language={request.bodyMode === 'json' ? 'json' : 'text'}
                        placeholder={request.bodyMode === 'json' ? '{ "name": "value" }' : 'Request body'}
                        onRun={onSend}
                        ariaLabel="Request body"
                      />
                    </div>
                  )}
                  {request.bodyMode === 'graphql' && (
                    <GraphqlEditor
                      graphql={request.graphql}
                      onChange={(graphql) => update({ graphql })}
                      onRun={onSend}
                      schema={tab.graphqlSchema}
                      onFetchSchema={onFetchSchema}
                    />
                  )}
                  {request.bodyMode === 'multipart' && (
                    <div className="min-h-0 flex-1 overflow-auto">
                      <MultipartEditor rows={request.multipart} onChange={(multipart) => update({ multipart })} />
                    </div>
                  )}
                  {request.bodyMode === 'form' && (
                    <KeyValueEditor label="Form fields" rows={request.form} onChange={(form) => update({ form })} namePlaceholder="Field" />
                  )}
                </div>
              ) : (
                <p className="p-4 text-xs text-(--c-858d9b)">{request.method} requests have no body.</p>
              ))}

            {section === 'auth' && (
              <div className="max-w-[560px] p-4">
                <AuthEditor
                  id={tab.id}
                  auth={request.auth}
                  onChange={(auth) => update({ auth })}
                  inheritLabel={inheritedAuth ? 'Inherit' : undefined}
                  oauth={{
                    owner: tab.saved ? `node-${tab.saved.nodeId}` : `tab-${tab.id}`,
                    variables,
                    insecure: request.options.insecure,
                  }}
                  inherited={
                    inheritedAuth && (
                      <p className="flex flex-wrap items-center gap-x-1.5 rounded-md bg-(--c-171b24) px-3 py-2 text-xs text-(--c-aab1bd)">
                        <span>
                          Uses <span className="text-(--c-e5e7eb)">{describeAuth(inheritedAuth.auth)}</span> from {inheritedAuth.source}.
                        </span>
                        <button type="button" onClick={inheritedAuth.onEdit} className="text-blue-400 hover:underline">
                          Edit
                        </button>
                      </p>
                    )
                  }
                />
              </div>
            )}

            {section === 'script' && (
              <ScriptEditor
                value={request.preRequestScript}
                onChange={(preRequestScript) => update({ preRequestScript })}
                runs={tab.saved ? "before this request (after the collection's and folders' scripts)" : 'before this request'}
                onRun={onSend}
              />
            )}

            {section === 'tests' && (
              <TestsEditor
                tests={request.tests}
                extracts={request.extracts}
                onTests={(tests) => update({ tests })}
                onExtracts={(extracts) => update({ extracts })}
                inCollection={tab.saved !== null}
              />
            )}

            {section === 'settings' && (
              <RequestSettings
                id={tab.id}
                options={request.options}
                onChange={(options) => update({ options })}
                certificateHint={<CertificateHint url={resolvedUrl} onManage={onManageCertificates} />}
              />
            )}
          </div>
        </div>

        <ResizeHandle
          orientation="horizontal"
          label="Resize request and response"
          onResize={(y) => {
            const rect = areaRef.current?.getBoundingClientRect();
            if (rect && rect.height > 0) setSplit(Math.min(0.85, Math.max(0.15, (y - rect.top) / rect.height)));
          }}
          onStep={(delta) => {
            const height = areaRef.current?.getBoundingClientRect().height ?? 600;
            setSplit((value) => Math.min(0.85, Math.max(0.15, value + delta / height)));
          }}
          onReset={() => setSplit(DEFAULT_SPLIT)}
        />

        {/* Response */}
        <div className="@container relative flex min-h-0 flex-1 border-t border-(--c-252a33)">
          <div className={`min-w-0 flex-1 ${tab.aiFix ? 'hidden @3xl:block' : ''}`}>
          <ResponsePanel
            response={tab.response}
            testResults={tab.testResults}
            extractResults={tab.extractResults}
            scriptLogs={tab.scriptLogs}
            error={tab.error}
            sending={tab.sending}
            onCancel={onCancel}
            onFixWithAi={failed && !tab.sending && !tab.aiFix ? ai.start : undefined}
          />
          </div>
          {tab.aiFix && (
            <div className="w-full min-w-0 shrink-0 border-(--c-252a33) @3xl:w-[45%] @3xl:border-l">
              <AiFixPanel
                state={tab.aiFix}
                request={request}
                inheritedAuth={inheritedAuth?.auth ?? null}
                variables={variables}
                onAnalyze={ai.analyze}
                onRestart={ai.start}
                onCancel={ai.close}
                onClose={ai.close}
                onOpenSettings={ai.openSettings}
                onApply={ai.apply}
              />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
