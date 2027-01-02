import { autocompletion, completeAnyWord, completeFromList, ifNotIn, insertCompletionText, pickedCompletion, snippet, type Completion, type CompletionContext, type CompletionResult, type CompletionSource } from '@codemirror/autocomplete';
import { language } from '@codemirror/language';
import { setDiagnostics } from '@codemirror/lint';
import { hoverTooltips, LSPClient, LSPPlugin, serverDiagnostics, signatureHelp, type LSPClientExtension } from '@codemirror/lsp-client';
import { Prec, type Extension } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';

import { cleanHtml } from './languageHtml';
import { offsetOf, positionOf, suggestionsOf, toSnippet, type CompletionAnswer, type Range, type ServerCompletion, type Suggestion, type TextEdit } from './languageText';

export type LanguageAction = 'definition' | 'references' | 'rename';

export interface LanguageLink {
  uri: string;
  languageId: string;
  send: (message: unknown) => void;
  /** Whether the server can answer now; words of the file are suggested until then. */
  isReady: () => boolean;
  onAction: (action: LanguageAction) => void;
  onProblems: (errors: number, warnings: number) => void;
}

export interface LanguageFeatures {
  extension: Extension;
  receive: (message: unknown) => void;
  request: (method: string, offset: number, more?: object) => Promise<unknown>;
  end: () => void;
}

/** The first answers of a large project take long. */
const TIMEOUT_MS = 120_000;
const WORD = /[\w$\u0080-\uffff]*$/;
const isMac = window.desktopAPI ? window.desktopAPI.platform === 'darwin' : /Mac/.test(navigator.platform);

interface ServerDiagnostic {
  range: Range;
  severity?: number;
  message: string;
  source?: string;
  tags?: number[];
}
const SEVERITIES = ['error', 'error', 'warning', 'info', 'hint'] as const;

const theme = EditorView.baseTheme({
  '.cm-lsp-documentation': { maxWidth: '520px', maxHeight: '320px', overflow: 'auto', padding: '6px 10px', whiteSpace: 'normal', lineHeight: '1.5', fontFamily: 'var(--app-font-ui, system-ui)', fontSize: '12px' },
  '.cm-lsp-documentation pre, .cm-lsp-documentation code': { fontFamily: 'var(--app-font-editor, monospace)', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' },
  '.cm-lsp-documentation p, .cm-lsp-documentation pre': { margin: '4px 0' },
  '.cm-lsp-documentation ul, .cm-lsp-documentation ol': { margin: '4px 0', paddingLeft: '18px' },
  '.cm-lsp-documentation hr': { margin: '6px 0', border: 'none', borderTop: '1px solid var(--c-343a46)' },
  '.cm-lsp-documentation a': { color: 'var(--c-60a5fa)', textDecoration: 'underline' },
  '.cm-tooltip.cm-completionInfo': { padding: '0' },
  '.cm-lintRange.cm-lsp-unused': { opacity: '0.55', backgroundImage: 'none' },
  '.cm-lintRange.cm-lsp-deprecated': { textDecoration: 'line-through', backgroundImage: 'none' },
  '.cm-tooltip-lint .cm-diagnostic': { maxWidth: '620px', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' },
});

/** Errors and warnings, and what is not used. */
const problems = (onProblems: LanguageLink['onProblems']): LSPClientExtension => ({
  ...serverDiagnostics(),
  notificationHandlers: {
    'textDocument/publishDiagnostics': (client, { uri, version, diagnostics }: { uri: string; version?: number; diagnostics: ServerDiagnostic[] }) => {
      const file = client.workspace.getFile(uri);
      const view = file?.getView();
      const plugin = view && LSPPlugin.get(view);
      // For an older text: the next ones are on their way.
      if (!plugin || (version !== undefined && version !== file!.version)) return true;
      const at = (position: Range['start'], side: 1 | -1) => plugin.unsyncedChanges.mapPos(offsetOf(plugin.syncedDoc, position), side);
      // Hints without a tag are ideas how to write it in another way.
      const shown = diagnostics.filter(({ severity = 1, tags }) => severity < 4 || tags?.length);
      view.dispatch(
        setDiagnostics(
          view.state,
          shown
            .map(({ range, severity = 1, message, source, tags }) => {
              const from = at(range.start, 1);
              return { from, to: Math.max(from, at(range.end, -1)), severity: SEVERITIES[severity] ?? 'info', message, source, ...(tags?.length && { markClass: tags.includes(2) ? 'cm-lsp-deprecated' : 'cm-lsp-unused' }) };
            })
            .sort((a, b) => a.from - b.from),
        ),
      );
      onProblems(shown.filter(({ severity = 1 }) => severity === 1).length, shown.filter(({ severity }) => severity === 2).length);
      return true;
    },
  },
});

function infoOf(view: EditorView, resolve: Promise<ServerCompletion>): Promise<Node | null> {
  return resolve.then((item) => {
    const plugin = LSPPlugin.get(view);
    if (!plugin || (!item.detail && !item.documentation)) return null;
    const element = document.createElement('div');
    element.className = 'cm-lsp-documentation';
    if (item.detail) {
      const code = document.createElement('pre');
      code.textContent = item.detail;
      element.append(code);
    }
    if (item.documentation) {
      const text = document.createElement('div');
      text.innerHTML = plugin.docToHTML(item.documentation);
      element.append(text);
    }
    return element;
  });
}

function completionSource(client: LSPClient, isReady: () => boolean): CompletionSource {
  const canResolve = () => (client.serverCapabilities?.completionProvider as { resolveProvider?: boolean } | undefined)?.resolveProvider === true;
  const resolve = (item: ServerCompletion) => (canResolve() ? client.request<unknown, ServerCompletion>('completionItem/resolve', item).then((full) => full ?? item, () => item) : Promise.resolve(item));

  /** Puts in the word at once, and the imports it needs when the server has told them. */
  const apply = (view: EditorView, completion: Completion, { item, text, snippet: isSnippet, before, after }: Suggestion, from: number, to: number) => {
    const plugin = LSPPlugin.get(view);
    if (plugin) {
      const { uri } = plugin;
      void client.withMapping(async (mapping) => {
        // Asked before the word is in the text: the places are those of the text that the server has.
        const synced = plugin.syncedDoc;
        const edits: TextEdit[] = (await resolve(item)).additionalTextEdits ?? [];
        if (!edits.length || LSPPlugin.get(view) !== plugin) return;
        const changes = mapping.getMapping(uri);
        const place = (position: Range['start'], side: 1 | -1) => {
          const offset = offsetOf(synced, position);
          return changes ? changes.mapPos(offset, side) : offset;
        };
        view.dispatch({
          changes: edits.map(({ range, newText }) => {
            const start = place(range.start, -1);
            return { from: start, to: Math.max(start, place(range.end, -1)), insert: newText };
          }),
          userEvent: 'input.complete',
        });
      });
    }
    const start = from - before;
    const end = Math.min(view.state.doc.length, to + after);
    if (isSnippet) snippet(toSnippet(text))(view, completion, start, end);
    else view.dispatch({ ...insertCompletionText(view.state, text, start, end), annotations: pickedCompletion.of(completion) });
  };

  return async (context: CompletionContext): Promise<CompletionResult | null> => {
    const { state, pos, explicit, view } = context;
    const plugin = view && LSPPlugin.get(view);
    if (!plugin || !isReady()) return completeAnyWord(context);
    const word = context.matchBefore(WORD);
    const from = word?.from ?? pos;
    const last = state.sliceDoc(pos - 1, pos);
    const triggers = client.serverCapabilities?.completionProvider?.triggerCharacters ?? [];
    const triggered = from === pos && triggers.includes(last);
    if (!explicit && !triggered && (from === pos || /^\d/.test(word!.text))) return null;
    client.sync();
    const params = { textDocument: { uri: plugin.uri }, position: positionOf(state.doc, pos), context: triggered ? { triggerKind: 2, triggerCharacter: last } : { triggerKind: 1 } };
    context.addEventListener('abort', () => client.cancelRequest(params), { onDocChange: true });
    let answer: CompletionAnswer | ServerCompletion[] | null;
    try {
      answer = await client.request<unknown, CompletionAnswer | ServerCompletion[] | null>('textDocument/completion', params);
    } catch {
      return null;
    }
    const list = Array.isArray(answer) ? { items: answer } : answer;
    if (!list?.items.length || context.aborted) return null;
    return {
      from,
      options: suggestionsOf(list, state.doc, from, pos).map((suggestion) => {
        const { label, displayLabel, detail, type, sortText, boost, item } = suggestion;
        return { label, displayLabel, detail, type, sortText, boost, info: () => infoOf(view, resolve(item)), apply: (target, completion, start, end) => apply(target, completion, suggestion, start, end) } satisfies Completion;
      }),
      validFor: list.isIncomplete ? undefined : /^[\w$\u0080-\uffff]*$/,
    };
  };
}

/** Short forms such as "for" that write a whole statement; only where a statement or value can be. */
async function snippetsOf(languageId: string): Promise<CompletionSource[]> {
  if (!/script/.test(languageId)) return [];
  const { snippets, typescriptSnippets, completionPath } = await import('@codemirror/lang-javascript');
  const source = ifNotIn(['TemplateString', 'String', 'RegExp', 'LineComment', 'BlockComment', 'PropertyName', 'PropertyDefinition', 'TypeName', 'JSXText', 'JSXAttributeValue', 'JSXIdentifier', 'Label', '.', '?.'], completeFromList(languageId.startsWith('typescript') ? typescriptSnippets : snippets));
  return [(context) => (completionPath(context)?.path.length ? null : source(context))];
}

/** An answer without text would be an empty box. */
class Client extends LSPClient {
  async request<Params, Result>(method: string, params: Params): Promise<Result> {
    const result = await super.request<Params, Result>(method, params);
    const contents = method === 'textDocument/hover' ? (result as { contents?: unknown } | null)?.contents : undefined;
    const isEmpty = contents !== undefined && [contents].flat().every((part) => !(typeof part === 'string' ? part : (part as { value?: string } | null)?.value)?.trim());
    return isEmpty ? (null as Result) : result;
  }
}

/** What the editor of one file gets from a language server. */
export async function connectLanguage(view: EditorView, link: LanguageLink): Promise<LanguageFeatures> {
  let handler: ((message: string) => void) | null = null;
  const client = new Client({
    timeout: TIMEOUT_MS,
    sanitizeHTML: cleanHtml,
    highlightLanguage: () => view.state.facet(language),
    // It talks to the user in its own way: the state at the bottom.
    notificationHandlers: { 'window/showMessage': () => true, 'window/logMessage': () => true },
    extensions: [problems(link.onProblems)],
  });
  client.connect({
    send: (message) => link.send(JSON.parse(message)),
    subscribe: (next) => (handler = next),
    unsubscribe: () => (handler = null),
  });
  client.initializing.catch(() => undefined);
  const run = (action: LanguageAction) => () => {
    link.onAction(action);
    return true;
  };
  const sources = [completionSource(client, link.isReady), ...(await snippetsOf(link.languageId))];
  return {
    extension: [
      client.plugin(link.uri, link.languageId),
      autocompletion({ override: sources }),
      hoverTooltips({ hoverTime: 400 }),
      signatureHelp(),
      Prec.high(
        keymap.of([
          { key: 'F12', run: run('definition'), shift: run('references'), preventDefault: true },
          { key: 'F2', run: run('rename'), preventDefault: true },
        ]),
      ),
      Prec.high(
        EditorView.domEventHandlers({
          mousedown: (event, target) => {
            if (event.button !== 0 || event.shiftKey || event.altKey || !(isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey)) return false;
            const at = target.posAtCoords({ x: event.clientX, y: event.clientY });
            if (at === null || !target.state.wordAt(at)) return false;
            target.dispatch({ selection: { anchor: at } });
            target.focus();
            link.onAction('definition');
            return true;
          },
        }),
      ),
      theme,
    ],
    receive: (message) => handler?.(JSON.stringify(message)),
    request: (method, offset, more = {}) => {
      client.sync();
      return client.request(method, { textDocument: { uri: link.uri }, position: positionOf(view.state.doc, offset), ...more });
    },
    end: () => {
      client.disconnect();
      view.dispatch(setDiagnostics(view.state, []));
    },
  };
}
