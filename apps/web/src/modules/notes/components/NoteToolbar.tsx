import { useEditorState, type Editor } from '@tiptap/react';
import { useEffect, useRef, useState, type ReactNode } from 'react';

import {
  Bold,
  Check,
  Code,
  Copy,
  ExternalLink,
  Highlighter,
  Image as ImageIcon,
  Italic,
  Link,
  List,
  ListOrdered,
  ListTodo,
  Minus,
  Palette,
  Quote,
  Redo2,
  RemoveFormatting,
  SquareCode,
  Strikethrough,
  Table2,
  Trash2,
  Underline,
  Undo2,
} from '../../../core/icons';
import { formatShortcut } from '../../../core/lib/menu';
import { HIGHLIGHTS, TEXT_COLORS } from '../colors';
import { CODE_LANGUAGES } from '../lib/extensions';
import { openLink } from '../lib/links';

const buttonClass = 'flex h-7 min-w-7 shrink-0 items-center justify-center rounded px-1 text-(--c-9ca3af) hover:bg-(--c-292e39) hover:text-white disabled:opacity-35 disabled:hover:bg-transparent';
const activeClass = 'bg-blue-500/20 text-blue-300';
const textButtonClass = 'h-6 shrink-0 rounded px-2 text-[11.5px] text-(--c-aab1bd) hover:bg-(--c-292e39) hover:text-white';
const selectClass = 'h-6 rounded border border-(--c-343a46) bg-(--c-171b24) px-1 text-[11.5px] text-(--c-d5d8df) outline-none focus:border-blue-500';

interface ToolProps {
  label: string;
  shortcut?: string;
  active?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}

function Tool({ label, shortcut, active, disabled, onClick, children }: ToolProps) {
  return (
    <button
      type="button"
      title={shortcut ? `${label} (${formatShortcut(shortcut)})` : label}
      aria-label={label}
      aria-pressed={active}
      disabled={disabled}
      // The selection in the page is kept.
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
      className={`${buttonClass} ${active ? activeClass : ''}`}
    >
      {children}
    </button>
  );
}

const Divider = () => <span aria-hidden className="mx-1 h-4 w-px shrink-0 bg-(--c-2b303b)" />;

interface ColorToolProps {
  label: string;
  icon: ReactNode;
  colors: Array<{ label: string; value: string | null }>;
  current: string | null;
  onPick: (value: string | null) => void;
}

/** A button that opens a row of color swatches. */
function ColorTool({ label, icon, colors, current, onPick }: ColorToolProps) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (event: Event) => {
      if (event instanceof KeyboardEvent ? event.key === 'Escape' : !ref.current?.contains(event.target as Node)) setOpen(false);
    };
    window.addEventListener('pointerdown', close, true);
    window.addEventListener('keydown', close, true);
    return () => {
      window.removeEventListener('pointerdown', close, true);
      window.removeEventListener('keydown', close, true);
    };
  }, [open]);

  return (
    <div ref={ref} className="relative shrink-0">
      <button
        type="button"
        title={label}
        aria-label={label}
        aria-haspopup="true"
        aria-expanded={open}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => setOpen(!open)}
        className={`${buttonClass} flex-col gap-0.5 ${open ? 'bg-(--c-292e39)' : ''}`}
      >
        {icon}
        <span className="h-[3px] w-3.5 rounded-full" style={{ background: current ?? 'var(--c-4b5563)' }} />
      </button>
      {open && (
        <div className="absolute left-0 top-8 z-30 flex gap-1 rounded-lg border border-(--c-343a46) bg-(--c-1a1e27) p-1.5 shadow-xl">
          {colors.map((color) => (
            <button
              key={color.label}
              type="button"
              title={color.label}
              aria-label={`${label}: ${color.label}`}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                onPick(color.value);
                setOpen(false);
              }}
              className="flex h-6 w-6 items-center justify-center rounded border border-(--c-343a46) hover:scale-110"
              style={{ background: color.value ?? 'transparent' }}
            >
              {color.value === current ? <Check size={12} /> : color.value === null ? <span className="h-px w-4 -rotate-45 bg-red-400" /> : null}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

interface NoteToolbarProps {
  editor: Editor;
  onPickImage: () => void;
}

export default function NoteToolbar({ editor, onPickImage }: NoteToolbarProps) {
  const [linkDraft, setLinkDraft] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const state = useEditorState({
    editor,
    selector: ({ editor: current }) => ({
      block: ([1, 2, 3] as const).find((level) => current.isActive('heading', { level })) ?? 0,
      bold: current.isActive('bold'),
      italic: current.isActive('italic'),
      underline: current.isActive('underline'),
      strike: current.isActive('strike'),
      code: current.isActive('code'),
      bullets: current.isActive('bulletList'),
      numbers: current.isActive('orderedList'),
      tasks: current.isActive('taskList'),
      quote: current.isActive('blockquote'),
      codeBlock: current.isActive('codeBlock'),
      language: (current.getAttributes('codeBlock').language as string | null) ?? '',
      table: current.isActive('table'),
      link: current.isActive('link') ? String(current.getAttributes('link').href ?? '') : null,
      image: current.isActive('noteImage'),
      imageWidth: (current.getAttributes('noteImage').width as number | null) ?? null,
      color: (current.getAttributes('textStyle').color as string | null) ?? null,
      highlight: current.isActive('highlight') ? ((current.getAttributes('highlight').color as string | null) ?? null) : null,
      canUndo: current.can().undo(),
      canRedo: current.can().redo(),
    }),
  });

  const chain = () => editor.chain().focus();
  const applyLink = () => {
    const href = linkDraft?.trim() ?? '';
    setLinkDraft(null);
    if (!href) {
      chain().extendMarkRange('link').unsetLink().run();
      return;
    }
    const address = /^[a-z][a-z\d+.-]*:/i.test(href) ? href : `https://${href}`;
    if (editor.state.selection.empty && state.link === null) {
      chain().insertContent({ type: 'text', text: href, marks: [{ type: 'link', attrs: { href: address } }] }).run();
    } else chain().extendMarkRange('link').setLink({ href: address }).run();
  };
  const copyCode = async () => {
    await navigator.clipboard.writeText(editor.state.selection.$from.parent.textContent);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1200);
  };

  const context = linkDraft !== null || state.link !== null || state.codeBlock || state.table || state.image;

  return (
    <div className="shrink-0 border-b border-(--c-292d36) bg-(--c-14171d)">
      <div role="toolbar" aria-label="Formatting" className="flex flex-wrap items-center gap-0.5 px-3 py-1">
        <Tool label="Undo" shortcut="Ctrl+Z" disabled={!state.canUndo} onClick={() => chain().undo().run()}>
          <Undo2 size={15} />
        </Tool>
        <Tool label="Redo" shortcut="Ctrl+Y" disabled={!state.canRedo} onClick={() => chain().redo().run()}>
          <Redo2 size={15} />
        </Tool>
        <Divider />
        <select
          aria-label="Text style"
          value={state.block}
          onChange={(event) => {
            const level = Number(event.target.value) as 0 | 1 | 2 | 3;
            if (level === 0) chain().setParagraph().run();
            else chain().setHeading({ level }).run();
          }}
          className={`${selectClass} w-[92px]`}
        >
          <option value={0}>Text</option>
          <option value={1}>Heading 1</option>
          <option value={2}>Heading 2</option>
          <option value={3}>Heading 3</option>
        </select>
        <Divider />
        <Tool label="Bold" shortcut="Ctrl+B" active={state.bold} onClick={() => chain().toggleBold().run()}>
          <Bold size={15} />
        </Tool>
        <Tool label="Italic" shortcut="Ctrl+I" active={state.italic} onClick={() => chain().toggleItalic().run()}>
          <Italic size={15} />
        </Tool>
        <Tool label="Underline" shortcut="Ctrl+U" active={state.underline} onClick={() => chain().toggleUnderline().run()}>
          <Underline size={15} />
        </Tool>
        <Tool label="Strikethrough" active={state.strike} onClick={() => chain().toggleStrike().run()}>
          <Strikethrough size={15} />
        </Tool>
        <Tool label="Inline code" shortcut="Ctrl+E" active={state.code} onClick={() => chain().toggleCode().run()}>
          <Code size={15} />
        </Tool>
        <ColorTool
          label="Text color"
          icon={<Palette size={13} />}
          colors={TEXT_COLORS}
          current={state.color}
          onPick={(value) => (value ? chain().setColor(value).run() : chain().unsetColor().run())}
        />
        <ColorTool
          label="Highlight"
          icon={<Highlighter size={13} />}
          colors={HIGHLIGHTS}
          current={state.highlight}
          onPick={(value) => (value ? chain().setHighlight({ color: value }).run() : chain().unsetHighlight().run())}
        />
        <Tool label="Clear formatting" onClick={() => chain().unsetAllMarks().clearNodes().run()}>
          <RemoveFormatting size={15} />
        </Tool>
        <Divider />
        <Tool label="Bulleted list" active={state.bullets} onClick={() => chain().toggleBulletList().run()}>
          <List size={15} />
        </Tool>
        <Tool label="Numbered list" active={state.numbers} onClick={() => chain().toggleOrderedList().run()}>
          <ListOrdered size={15} />
        </Tool>
        <Tool label="Task list" active={state.tasks} onClick={() => chain().toggleTaskList().run()}>
          <ListTodo size={15} />
        </Tool>
        <Divider />
        <Tool label="Link" active={state.link !== null} onClick={() => setLinkDraft(state.link ?? '')}>
          <Link size={15} />
        </Tool>
        <Tool label="Image" onClick={onPickImage}>
          <ImageIcon size={15} />
        </Tool>
        <Tool label="Table" disabled={state.table} onClick={() => chain().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()}>
          <Table2 size={15} />
        </Tool>
        <Tool label="Code block" active={state.codeBlock} onClick={() => chain().toggleCodeBlock().run()}>
          <SquareCode size={15} />
        </Tool>
        <Tool label="Quote" active={state.quote} onClick={() => chain().toggleBlockquote().run()}>
          <Quote size={15} />
        </Tool>
        <Tool label="Horizontal line" onClick={() => chain().setHorizontalRule().run()}>
          <Minus size={15} />
        </Tool>
      </div>

      {/* Actions for what the cursor is in. */}
      {context && (
        <div className="flex flex-wrap items-center gap-1 border-t border-(--c-202530) px-3 py-1 text-[11.5px] text-(--c-737d8d)">
          {linkDraft !== null ? (
            <form
              className="flex items-center gap-1"
              onSubmit={(event) => {
                event.preventDefault();
                applyLink();
              }}
            >
              <input
                autoFocus
                value={linkDraft}
                onChange={(event) => setLinkDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') {
                    setLinkDraft(null);
                    editor.commands.focus();
                  }
                }}
                placeholder="https://…"
                aria-label="Link address"
                className={`${selectClass} w-80 px-2`}
              />
              <button type="submit" className={textButtonClass}>
                Apply
              </button>
              <button type="button" className={textButtonClass} onClick={() => setLinkDraft(null)}>
                Cancel
              </button>
            </form>
          ) : (
            state.link !== null && (
              <>
                <span className="max-w-80 truncate">{state.link}</span>
                <button type="button" className={`${textButtonClass} flex items-center gap-1`} onClick={() => openLink(state.link)}>
                  <ExternalLink size={11} /> Open
                </button>
                <button type="button" className={textButtonClass} onClick={() => setLinkDraft(state.link)}>
                  Edit
                </button>
                <button type="button" className={textButtonClass} onClick={() => chain().extendMarkRange('link').unsetLink().run()}>
                  Remove
                </button>
              </>
            )
          )}
          {state.codeBlock && (
            <>
              <label className="flex items-center gap-1.5">
                Language
                <select
                  value={state.language}
                  onChange={(event) => chain().updateAttributes('codeBlock', { language: event.target.value || null }).run()}
                  className={selectClass}
                >
                  <option value="">Detect</option>
                  {/* A pasted block can name a language that is not highlighted. */}
                  {state.language && !CODE_LANGUAGES.includes(state.language) && <option value={state.language}>{state.language}</option>}
                  {CODE_LANGUAGES.map((language) => (
                    <option key={language} value={language}>
                      {language}
                    </option>
                  ))}
                </select>
              </label>
              <button type="button" className={`${textButtonClass} flex items-center gap-1`} onClick={() => void copyCode()}>
                {copied ? <Check size={11} /> : <Copy size={11} />} {copied ? 'Copied' : 'Copy code'}
              </button>
            </>
          )}
          {state.table && (
            <>
              <button type="button" className={textButtonClass} onClick={() => chain().addRowAfter().run()}>
                Add row
              </button>
              <button type="button" className={textButtonClass} onClick={() => chain().addColumnAfter().run()}>
                Add column
              </button>
              <button type="button" className={textButtonClass} onClick={() => chain().deleteRow().run()}>
                Delete row
              </button>
              <button type="button" className={textButtonClass} onClick={() => chain().deleteColumn().run()}>
                Delete column
              </button>
              <button type="button" className={textButtonClass} onClick={() => chain().toggleHeaderRow().run()}>
                Header row
              </button>
              <button type="button" className={`${textButtonClass} flex items-center gap-1`} onClick={() => chain().deleteTable().run()}>
                <Trash2 size={11} /> Delete table
              </button>
            </>
          )}
          {state.image && (
            <>
              Width
              {[null, 25, 50, 75, 100].map((width) => (
                <button
                  key={width ?? 'auto'}
                  type="button"
                  aria-pressed={state.imageWidth === width}
                  className={`${textButtonClass} ${state.imageWidth === width ? activeClass : ''}`}
                  onClick={() => chain().updateAttributes('noteImage', { width }).run()}
                >
                  {width ? `${width}%` : 'Original'}
                </button>
              ))}
            </>
          )}
        </div>
      )}
    </div>
  );
}
