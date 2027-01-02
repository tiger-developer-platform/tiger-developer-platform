import type { TerminalShells } from '@tiger-developer-platform/contracts';
import { useEffect, useState } from 'react';

import { errorMessage } from '../../../core/api/client';
import { inputClass, labelClass, secondaryButtonClass } from '../../../core/components/Modal';
import { hintClass, NumberField, sectionTitleClass, Segmented, Toggle } from '../../../core/components/settingsControls';
import { LIMITS, type TerminalSettings } from '../../../core/lib/settings';
import type { SettingsSectionProps } from '../../../core/workbench/types';
import { terminalApi } from '../api';

export default function TerminalSettingsPage({ draft, update }: SettingsSectionProps) {
  const { terminal } = draft;
  const set = (patch: Partial<TerminalSettings>) => update((previous) => ({ terminal: { ...previous.terminal, ...patch } }));
  const [shells, setShells] = useState<TerminalShells | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    terminalApi.shells().then(setShells, (failure: unknown) => setError(errorMessage(failure, 'The shells of this computer could not be listed.')));
  }, []);

  const list = shells?.shells ?? [];
  const defaultName = list.find(({ id }) => id === shells?.defaultId)?.name;
  const choose = async () => {
    const folder = await window.desktopAPI?.selectFile?.('folder');
    if (folder) set({ folder });
  };

  return (
    <>
      <div>
        <h3 className={sectionTitleClass}>Terminal</h3>
        <p className={hintClass}>The panel at the bottom of the window. Changes of the shell and the folder are for new terminals.</p>
      </div>

      <div>
        <label htmlFor="terminal-shell" className={labelClass}>Default shell</label>
        <select id="terminal-shell" value={terminal.shell} onChange={(event) => set({ shell: event.target.value })} className={inputClass}>
          <option value="">{defaultName ? `Automatic (${defaultName})` : 'Automatic'}</option>
          {list.map(({ id, name, path }) => (
            <option key={id} value={id}>{`${name} — ${path}`}</option>
          ))}
          {terminal.shell && !list.some(({ id }) => id === terminal.shell) && <option value={terminal.shell}>{`${terminal.shell} (not found)`}</option>}
        </select>
        {error && <p className="mt-1.5 text-[11px] text-red-400">{error}</p>}
      </div>

      <div>
        <label htmlFor="terminal-folder" className={labelClass}>Start folder</label>
        <div className="flex gap-2">
          <input id="terminal-folder" value={terminal.folder} placeholder="Home folder" spellCheck={false} onChange={(event) => set({ folder: event.target.value })} className={inputClass} />
          {window.desktopAPI?.selectFile && (
            <button type="button" onClick={() => void choose()} className={`shrink-0 ${secondaryButtonClass}`}>
              Browse…
            </button>
          )}
        </div>
      </div>

      <div className="flex flex-wrap gap-6">
        <div>
          <label htmlFor="terminal-font-size" className={labelClass}>Font size</label>
          <NumberField id="terminal-font-size" value={terminal.fontSize} min={LIMITS.terminalFontSize[0]} max={LIMITS.terminalFontSize[1]} suffix="px" onChange={(fontSize) => set({ fontSize })} />
        </div>
        <div>
          <label htmlFor="terminal-scrollback" className={labelClass}>Scrollback</label>
          <NumberField id="terminal-scrollback" value={terminal.scrollback} min={LIMITS.scrollback[0]} max={LIMITS.scrollback[1]} suffix="lines" className="w-28" onChange={(scrollback) => set({ scrollback })} />
        </div>
      </div>
      <p className={hintClass}>
        The font itself is under <strong>Fonts</strong>.
      </p>

      <div>
        <span className={labelClass}>Cursor</span>
        <Segmented label="Cursor" value={terminal.cursor} onChange={(cursor) => set({ cursor })} options={[['block', 'Block'], ['bar', 'Bar'], ['underline', 'Underline']]} />
      </div>
      <Toggle label="Blinking cursor" checked={terminal.cursorBlink} onChange={(cursorBlink) => set({ cursorBlink })} />
      <Toggle label="Copy on select" hint="Selected text is copied without another key." checked={terminal.copyOnSelect} onChange={(copyOnSelect) => set({ copyOnSelect })} />
    </>
  );
}
