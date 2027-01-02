import { useMemo, useRef, useState, type ReactNode } from 'react';
import {
  AlertTriangle,
  FileArchive,
  Key,
  Loader2,
  Network,
  Pencil,
  Search,
  Settings,
  Settings2,
  Sparkles,
  Trash2,
  Upload,
} from '../icons';

import { useCustomFonts, type AppSettings } from '../hooks/useSettings';
import {
  addCustomFont,
  canListInstalledFonts,
  customFamilyNames,
  FONT_EXTENSIONS,
  fontStack,
  isFontAvailable,
  listInstalledFonts,
  removeCustomFamily,
  ROLE_LABELS,
  roleKind,
  SUGGESTED_FONTS,
  type CustomFontFile,
} from '../lib/fonts';
import {
  DEFAULT_SETTINGS,
  LIMITS,
  normalizeSettings,
  type FontRole,
} from '../lib/settings';
import type { SettingsSection } from '../workbench/types';
import AiSettingsPage from '../ai/AiSettingsPage';
import McpSettingsPage from '../ai/McpSettingsPage';
import BackupSettingsPage from '../backup/BackupSettingsPage';
import ShortcutsSettings from './ShortcutsSettings';
import { hintClass, NumberField, Segmented, sectionTitleClass, Toggle } from './settingsControls';
import FontCombobox from './FontCombobox';
import { SettingsEmbeddingContext, type SettingsEmbedding } from './settingsEmbedding';
import Modal, {
  inputClass,
  labelClass,
  primaryButtonClass,
  secondaryButtonClass,
} from './Modal';
import { confirmDialog } from '../lib/dialogs';

interface SettingsDialogProps {
  settings: AppSettings;
  /** The pages of the module whose sidebar panel is selected, listed under its name. */
  module?: { label: string; sections: SettingsSection[] };
  /** More pages for every module (the terminal's). */
  shared?: SettingsSection[];
  /** Id of the page shown first. */
  initialSection?: string;
  onClose: () => void;
  onSave: (settings: AppSettings) => void;
}

/** The shell's own pages, shared by every module. */
const GENERAL_SECTIONS: Array<{ id: string; label: string; icon: ReactNode }> = [
  { id: 'appearance', label: 'Appearance', icon: <Settings2 size={15} /> },
  { id: 'fonts', label: 'Fonts', icon: <Pencil size={15} /> },
  { id: 'shortcuts', label: 'Shortcuts', icon: <Key size={15} /> },
];

/** Shared pages that save on their own. */
const SHARED_PAGES: SettingsSection[] = [
  { id: 'ai', label: 'AI assistance', icon: <Sparkles size={15} />, fill: true, Component: AiSettingsPage },
  { id: 'mcp', label: 'MCP servers', icon: <Network size={15} />, fill: true, Component: McpSettingsPage },
  { id: 'backup', label: 'Backup', icon: <FileArchive size={15} />, fill: true, Component: BackupSettingsPage },
];

const SAMPLES: Record<'sans' | 'mono', string> = {
  sans: 'Customer orders — The quick brown fox 0123456789',
  mono: "SELECT c.id, c.name FROM customers c WHERE c.city <> 'London'; -- != => 0O 1lI",
};

// ---------------------------------------------------------------------------
// Font selection
// ---------------------------------------------------------------------------

function FontRoleRow({
  role,
  family,
  onFamilyChange,
  choices,
  size,
}: {
  role: FontRole;
  family: string;
  onFamilyChange: (family: string) => void;
  choices: string[];
  size?: { value: number; onChange: (value: number) => void; min: number; max: number };
}) {
  const kind = roleKind(role);
  const trimmed = family.trim();
  const available = isFontAvailable(trimmed);

  return (
    <div className="rounded-lg border border-(--c-2b303b) bg-(--c-171b24) p-3.5">
      <div className="mb-2 flex items-baseline justify-between gap-3">
        <label htmlFor={`font-${role}`} className="text-sm font-medium text-(--c-d5d8df)">
          {ROLE_LABELS[role].title}
        </label>
        <span className="text-[11px] text-(--c-737d8d)">{ROLE_LABELS[role].description}</span>
      </div>

      <div className="flex items-center gap-2">
        <FontCombobox
          id={`font-${role}`}
          value={family}
          onChange={onFamilyChange}
          choices={choices}
          placeholder={`Default (${kind === 'mono' ? 'monospace' : 'system UI'})`}
          previewFallback={kind === 'mono' ? 'monospace' : 'sans-serif'}
          className={inputClass}
        />
        {size && (
          <NumberField
            value={size.value}
            onChange={size.onChange}
            min={size.min}
            max={size.max}
            suffix="px"
            className="w-20"
          />
        )}
      </div>

      {trimmed && !available && (
        <p className="mt-1.5 flex items-center gap-1.5 text-[11px] text-amber-400">
          <AlertTriangle size={12} />
          “{trimmed}” is not installed or added — the default font is used instead.
        </p>
      )}

      <div
        className="mt-2.5 truncate rounded-md border border-(--c-252a33) bg-(--c-111318) px-3 py-2 text-(--c-d5d8df)"
        style={{
          fontFamily: fontStack(trimmed, role),
          fontSize: size ? `${size.value}px` : role === 'ui' ? '13px' : '12px',
        }}
        title="Preview"
      >
        {SAMPLES[kind]}
      </div>
    </div>
  );
}

function FontLibrary({
  fonts,
  installed,
  onDetectInstalled,
  detecting,
}: {
  fonts: CustomFontFile[];
  installed: string[] | null;
  onDetectInstalled: () => void;
  detecting: boolean;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [messages, setMessages] = useState<Array<{ error: boolean; text: string }>>([]);

  const families = useMemo(() => {
    const groups = new Map<string, CustomFontFile[]>();
    for (const font of fonts) groups.set(font.family, [...(groups.get(font.family) ?? []), font]);
    return [...groups.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [fonts]);

  const addFiles = async (files: FileList | null) => {
    if (!files?.length) return;
    setBusy(true);
    const results: Array<{ error: boolean; text: string }> = [];

    for (const file of Array.from(files)) {
      try {
        const font = await addCustomFont(file);
        results.push({ error: false, text: `Added ${font.family} (${font.fileName}).` });
      } catch (error) {
        results.push({ error: true, text: error instanceof Error ? error.message : String(error) });
      }
    }

    setMessages(results);
    setBusy(false);
    if (inputRef.current) inputRef.current.value = '';
  };

  return (
    <div className="rounded-lg border border-(--c-2b303b) p-3.5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h4 className="text-sm font-medium text-(--c-d5d8df)">Font library</h4>
          <p className={hintClass}>
            Add font files ({FONT_EXTENSIONS.join(', ')}) — they are stored in the app and can be
            used in any section above, even if they are not installed on this computer.
          </p>
        </div>
        <div className="flex shrink-0 gap-2">
          {canListInstalledFonts() && (
            <button
              type="button"
              onClick={onDetectInstalled}
              disabled={detecting}
              className={`${secondaryButtonClass} flex items-center gap-1.5 !px-3 !py-1.5 text-xs`}
              title="List the fonts installed on this computer in the pickers"
            >
              {detecting ? <Loader2 size={13} className="animate-spin" /> : <Search size={13} />}
              {installed ? `${installed.length} installed` : 'Find installed'}
            </button>
          )}
          <button
            type="button"
            onClick={() => inputRef.current?.click()}
            disabled={busy}
            className={`${primaryButtonClass} flex items-center gap-1.5 !px-3 !py-1.5 text-xs`}
          >
            {busy ? <Loader2 size={13} className="animate-spin" /> : <Upload size={13} />}
            Add font files…
          </button>
          <input
            ref={inputRef}
            type="file"
            multiple
            accept={FONT_EXTENSIONS.join(',')}
            className="hidden"
            onChange={(event) => void addFiles(event.target.files)}
          />
        </div>
      </div>

      {messages.length > 0 && (
        <ul className="mt-2.5 space-y-0.5">
          {messages.map((message, index) => (
            <li
              key={index}
              className={`text-[11px] ${message.error ? 'text-red-400' : 'text-emerald-400'}`}
            >
              {message.text}
            </li>
          ))}
        </ul>
      )}

      {families.length > 0 ? (
        <ul className="mt-3 divide-y divide-(--c-252a33) rounded-md border border-(--c-252a33)">
          {families.map(([family, files]) => (
            <li key={family} className="flex items-center gap-3 px-3 py-2">
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm text-(--c-d5d8df)" style={{ fontFamily: `"${family}"` }}>
                  {family}
                </div>
                <div className="truncate text-[11px] text-(--c-737d8d)">
                  {files
                    .map((file) => `${file.weight}${file.style === 'italic' ? ' italic' : ''}`)
                    .join(' · ')}{' '}
                  — {files.length} file{files.length > 1 ? 's' : ''}
                </div>
              </div>
              <button
                type="button"
                onClick={async () => {
                  if (await confirmDialog({ message: `Remove the font “${family}” from the app?`, confirmLabel: 'Remove', danger: true })) {
                    void removeCustomFamily(family);
                  }
                }}
                title="Remove"
                className="rounded p-1.5 text-(--c-737d8d) hover:bg-red-500/10 hover:text-red-400"
              >
                <Trash2 size={14} />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-3 text-[11px] text-(--c-737d8d)">No fonts added yet.</p>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Window
// ---------------------------------------------------------------------------

export default function SettingsDialog({ settings, module, shared = [], initialSection = 'appearance', onClose, onSave }: SettingsDialogProps) {
  const [draft, setDraft] = useState<AppSettings>(settings);
  const [section, setSection] = useState(initialSection);
  const groups = [
    { label: 'General', sections: [...GENERAL_SECTIONS, ...shared, ...SHARED_PAGES] },
    ...(module?.sections.length ? [module] : []),
  ];
  const moduleSection = [...shared, ...SHARED_PAGES, ...(module?.sections ?? [])].find((item) => item.id === section);
  /** Unsaved changes of a page that saves on its own (see `SettingsSection.fill`). */
  const unsaved = useRef<string | null>(null);
  const [embedding] = useState<SettingsEmbedding>(() => ({
    setUnsaved: (question) => {
      unsaved.current = question;
    },
  }));
  const leavePage = async () =>
    !unsaved.current || confirmDialog({ message: unsaved.current, confirmLabel: 'Discard', danger: true });
  const close = async () => {
    if (await leavePage()) onClose();
  };
  const customFonts = useCustomFonts();
  const [installed, setInstalled] = useState<string[] | null>(null);
  const [detecting, setDetecting] = useState(false);
  const [detectError, setDetectError] = useState<string | null>(null);

  const set = (patch: Partial<AppSettings>) => setDraft((previous) => ({ ...previous, ...patch }));
  const setEditor = (patch: Partial<AppSettings['editor']>) =>
    setDraft((previous) => ({ ...previous, editor: { ...previous.editor, ...patch } }));
  const setResults = (patch: Partial<AppSettings['results']>) =>
    setDraft((previous) => ({ ...previous, results: { ...previous.results, ...patch } }));
  const setFont = (role: FontRole, family: string) =>
    setDraft((previous) => ({ ...previous, fonts: { ...previous.fonts, [role]: family } }));

  const detectInstalled = async () => {
    setDetecting(true);
    setDetectError(null);
    try {
      setInstalled(await listInstalledFonts());
    } catch (error) {
      setDetectError(
        error instanceof Error && error.name === 'NotAllowedError'
          ? 'Permission to read installed fonts was denied.'
          : 'Installed fonts could not be listed.',
      );
    } finally {
      setDetecting(false);
    }
  };

  /** Picker suggestions: added fonts, installed fonts and existing suggestions. */
  const choicesFor = (role: FontRole) => {
    const custom = customFamilyNames(customFonts);
    const suggested = SUGGESTED_FONTS[roleKind(role)].filter((name) => isFontAvailable(name));
    return [...new Set([...custom, ...suggested, ...(installed ?? [])])];
  };

  const sizeFor = (role: FontRole) => {
    if (role === 'editor') {
      return {
        value: draft.editor.fontSize,
        onChange: (fontSize: number) => setEditor({ fontSize }),
        min: LIMITS.editorFontSize[0],
        max: LIMITS.editorFontSize[1],
      };
    }
    if (role === 'terminal') {
      return {
        value: draft.terminal.fontSize,
        onChange: (fontSize: number) => setDraft((previous) => ({ ...previous, terminal: { ...previous.terminal, fontSize } })),
        min: LIMITS.terminalFontSize[0],
        max: LIMITS.terminalFontSize[1],
      };
    }
    if (role === 'grid') {
      return {
        value: draft.results.fontSize,
        onChange: (fontSize: number) => setResults({ fontSize }),
        min: LIMITS.resultFontSize[0],
        max: LIMITS.resultFontSize[1],
      };
    }
    return undefined;
  };

  return (
    <Modal
      title="Settings"
      subtitle="Stored on this device"
      icon={<Settings size={18} />}
      onClose={close}
      widthClass="max-w-[820px]"
      footer={
        <>
          <button
            type="button"
            hidden={moduleSection?.fill}
            onClick={() => setDraft({ ...DEFAULT_SETTINGS })}
            className="mr-auto text-xs text-(--c-858d9b) hover:text-white"
            title="Reset every setting in this dialog (added fonts are kept)"
          >
            Restore defaults
          </button>
          <button type="button" onClick={close} className={secondaryButtonClass}>
            Cancel
          </button>
          <button type="submit" form="settings-form" className={primaryButtonClass}>
            Save
          </button>
        </>
      }
    >
      <div className="flex h-[min(560px,65vh)]">
        <nav className="w-44 shrink-0 space-y-0.5 overflow-auto border-r border-(--c-2b303b) bg-(--c-171b24) p-2" aria-label="Settings sections">
          {groups.map((group) => [
            <h4
              key={`group-${group.label}`}
              className="px-3 pt-2 pb-1 text-[10px] font-semibold uppercase tracking-widest text-(--c-626b7a) first:pt-1"
            >
              {group.label}
            </h4>,
            ...group.sections.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                if (item.id !== section) void leavePage().then((ok) => ok && setSection(item.id));
              }}
              aria-current={section === item.id ? 'page' : undefined}
              className={`flex w-full items-center gap-2.5 rounded-md px-3 py-2 text-left text-sm transition ${
                section === item.id
                  ? 'bg-blue-500/10 text-blue-400'
                  : 'text-(--c-aab1bd) hover:bg-(--c-252b36) hover:text-white'
              }`}
            >
              {item.icon}
              {item.label}
            </button>
            )),
          ])}
        </nav>

        {moduleSection?.fill && (
          <div className="min-w-0 flex-1">
            <SettingsEmbeddingContext.Provider value={embedding}>
              <moduleSection.Component draft={draft} update={() => undefined} />
            </SettingsEmbeddingContext.Provider>
          </div>
        )}

        <form
          id="settings-form"
          className={`min-w-0 flex-1 space-y-5 overflow-auto p-5 ${moduleSection?.fill ? 'hidden' : ''}`}
          onSubmit={(event) => {
            event.preventDefault();
            void leavePage().then((ok) => ok && onSave(normalizeSettings(draft)));
          }}
        >
          {section === 'appearance' && (
            <>
              <h3 className={sectionTitleClass}>Appearance</h3>
              <div>
                <span className={labelClass}>Theme</span>
                <Segmented
                  label="Theme"
                  value={draft.theme}
                  onChange={(theme) => set({ theme })}
                  options={[
                    ['dark', 'Dark'],
                    ['dimmed', 'Dimmed'],
                    ['tiger', 'Tiger'],
                    ['light', 'Light'],
                    ['system', 'System'],
                  ]}
                />
              </div>
              <p className={hintClass}>
                Use View → Zoom In / Zoom Out (Ctrl+= / Ctrl+-) to scale the whole interface. Fonts for
                each part of the app are under <strong>Fonts</strong>.
              </p>
              <Toggle
                label="Show only the tabs of the selected module"
                hint="In Database Explorer only its queries and tables, in HTTP Client only its requests, and so on. The other tabs stay open and come back when you switch to their module. Off: all tabs are shown together."
                checked={draft.tabsPerModule}
                onChange={(tabsPerModule) => set({ tabsPerModule })}
              />
              <Toggle
                label="Show memory usage in the status bar"
                hint="The app's RAM use, updated every 2 seconds. Click it for a breakdown by process."
                checked={draft.showMemoryUsage}
                onChange={(showMemoryUsage) => set({ showMemoryUsage })}
              />
            </>
          )}

          {section === 'fonts' && (
            <>
              <div>
                <h3 className={sectionTitleClass}>Fonts</h3>
                <p className={hintClass}>
                  Choose a font for each part of the app. Type any installed font name, pick one from the
                  list, or add your own font files below. Leave empty for the default.
                </p>
              </div>

              <div className="space-y-3">
                {(['ui', 'editor', 'grid', 'code', 'terminal'] as const).map((role) => (
                  <FontRoleRow
                    key={role}
                    role={role}
                    family={draft.fonts[role]}
                    onFamilyChange={(family) => setFont(role, family)}
                    choices={choicesFor(role)}
                    size={sizeFor(role)}
                  />
                ))}
              </div>

              <FontLibrary
                fonts={customFonts}
                installed={installed}
                detecting={detecting}
                onDetectInstalled={() => void detectInstalled()}
              />
              {detectError && <p className="text-[11px] text-red-400">{detectError}</p>}
            </>
          )}

          {moduleSection && !moduleSection.fill && (
            <moduleSection.Component
              draft={draft}
              update={(patch) =>
                setDraft((previous) => ({ ...previous, ...(typeof patch === 'function' ? patch(previous) : patch) }))
              }
            />
          )}

          {section === 'shortcuts' && (
            <ShortcutsSettings value={draft.shortcuts} onChange={(shortcuts) => set({ shortcuts })} />
          )}

                  </form>
      </div>
    </Modal>
  );
}

