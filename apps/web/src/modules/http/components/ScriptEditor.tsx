import { useState } from 'react';
import { javascriptLanguage } from '@codemirror/lang-javascript';
import type { CompletionContext } from '@codemirror/autocomplete';

import CodeEditor from '../../../core/components/CodeEditor';
import ContextMenu from '../../../core/components/ContextMenu';
import { ChevronDown } from '../../../core/icons';
import { SCRIPT_COMPLETIONS, SCRIPT_SNIPPETS } from '../lib/script-snippets';

/** Completes tdp.…, pm.…, console.… and the other script globals. */
function completeScriptApi(context: CompletionContext) {
  const word = context.matchBefore(/[\w$.]+/);
  if (!word || (word.from === word.to && !context.explicit)) return null;
  const options = SCRIPT_COMPLETIONS.filter((item) => item.label.startsWith(word.text)).map((item) => ({
    label: item.label,
    detail: item.detail,
    type: 'function',
  }));
  return options.length ? { from: word.from, options, validFor: /^[\w$.]*$/ } : null;
}

const completions = javascriptLanguage.data.of({ autocomplete: completeScriptApi });

interface ScriptEditorProps {
  value: string;
  onChange: (value: string) => void;
  /** Where the script runs: "before this request", "before each request in this folder". */
  runs: string;
  onRun?: () => void;
}

/** Editor of a pre-request script, with ready-made snippets. */
export default function ScriptEditor({ value, onChange, runs, onRun }: ScriptEditorProps) {
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-2 px-3 py-1.5 text-[11px] text-(--c-737d8d)">
        <p
          className="min-w-0 flex-1 truncate"
          title="tdp.environment, tdp.collectionVariables, tdp.variables, tdp.request, tdp.sendRequest, tdp.crypto, console. pm is the same API under its Postman name, so Postman scripts run as they are."
        >
          JavaScript run {runs}. Use <span className="font-mono text-(--c-aab1bd)">tdp</span> (or Postman's{' '}
          <span className="font-mono text-(--c-aab1bd)">pm</span>) to read and set variables, change the request or send other requests;{' '}
          <span className="font-mono text-(--c-aab1bd)">await</span> works.
        </p>
        <button
          type="button"
          aria-haspopup="menu"
          onClick={(event) => {
            const rect = event.currentTarget.getBoundingClientRect();
            setMenu({ x: rect.left, y: rect.bottom + 2 });
          }}
          className="flex shrink-0 items-center gap-1 rounded px-2 py-1 text-(--c-9ca3af) hover:bg-(--c-252a34) hover:text-white"
        >
          Snippets
          <ChevronDown size={12} />
        </button>
      </div>
      <div className="min-h-0 flex-1 border-t border-(--c-252a33)">
        <CodeEditor
          value={value}
          onChange={onChange}
          language="javascript"
          extensions={completions}
          placeholder="// e.g. tdp.environment.set('timestamp', Date.now());"
          onRun={onRun}
          ariaLabel="Pre-request script"
        />
      </div>
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          items={SCRIPT_SNIPPETS.map((snippet) => ({
            label: snippet.label,
            onSelect: () => onChange(value.trim() ? `${value.replace(/\s+$/, '')}\n\n${snippet.code}\n` : `${snippet.code}\n`),
          }))}
        />
      )}
    </div>
  );
}
