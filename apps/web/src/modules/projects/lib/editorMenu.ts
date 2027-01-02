import { copyLineDown, deleteLine, indentLess, indentMore, moveLineDown, moveLineUp, redo, redoDepth, toggleBlockComment, toggleComment, undo, undoDepth } from '@codemirror/commands';
import { foldAll, foldCode, unfoldAll, unfoldCode } from '@codemirror/language';
import { gotoLine, openSearchPanel, selectNextOccurrence } from '@codemirror/search';
import { EditorSelection, type StateCommand } from '@codemirror/state';
import type { Command, EditorView } from '@codemirror/view';

import { openReplace } from '../../../core/lib/editorSearch';
import type { MenuEntry } from '../../../core/lib/menu';
import { CASES } from './changeCase';

const isMac = window.desktopAPI?.platform === 'darwin';

const copySelection = (view: EditorView, cut: boolean) => {
  // Without a selection the whole lines, as the keys do.
  const ranges = view.state.selection.ranges.map((range) => {
    if (!range.empty) return range;
    const line = view.state.doc.lineAt(range.head);
    return { from: line.from, to: Math.min(view.state.doc.length, line.to + 1) };
  });
  const text = ranges.map(({ from, to }) => view.state.sliceDoc(from, to)).join(view.state.selection.main.empty ? '' : '\n');
  void navigator.clipboard.writeText(text).catch(() => undefined);
  if (cut) view.dispatch({ changes: ranges.map(({ from, to }) => ({ from, to })), userEvent: 'delete.cut', scrollIntoView: true });
};

const paste = (view: EditorView) => {
  if (window.desktopAPI?.windowCommand) window.desktopAPI.windowCommand('paste');
  else void navigator.clipboard.readText().then((text) => view.dispatch(view.state.replaceSelection(text), { userEvent: 'input.paste', scrollIntoView: true })).catch(() => undefined);
};

const sortLines: StateCommand = ({ state, dispatch }) => {
  const { from, to } = state.selection.main;
  const first = state.doc.lineAt(from);
  const last = state.doc.lineAt(to > from && state.doc.lineAt(to).from === to ? to - 1 : to);
  const lines = state.sliceDoc(first.from, last.to).split('\n');
  const sorted = [...lines].sort(new Intl.Collator(undefined, { numeric: true }).compare).join('\n');
  dispatch(state.update({ changes: { from: first.from, to: last.to, insert: sorted }, selection: EditorSelection.range(first.from, first.from + sorted.length), userEvent: 'sort' }));
  return true;
};

const trimLines: StateCommand = ({ state, dispatch }) => {
  const changes = [];
  for (let number = 1; number <= state.doc.lines; number++) {
    const line = state.doc.line(number);
    const length = line.text.trimEnd().length;
    if (length < line.text.length) changes.push({ from: line.from + length, to: line.to });
  }
  if (changes.length) dispatch(state.update({ changes, userEvent: 'delete.trim' }));
  return true;
};

const changeCase = (view: EditorView, change: (text: string) => string) => {
  const { state } = view;
  view.dispatch(
    state.changeByRange((range) => {
      const { from, to } = range.empty ? (state.wordAt(range.head) ?? range) : range;
      const insert = change(state.sliceDoc(from, to));
      return { changes: { from, to, insert }, range: EditorSelection.range(from, from + insert.length) };
    }),
    { userEvent: 'input.case' },
  );
};

/** What can be done with the text, as in other editors. `format` is null where nothing can be formatted. */
export function textMenu(view: EditorView, format: { document: () => void; selection: () => void; shortcut?: string }): MenuEntry[] {
  const { state } = view;
  const selected = !state.selection.main.empty;
  const run = (command: Command) => () => {
    view.focus();
    command(view);
  };
  const several = selected && state.doc.lineAt(state.selection.main.from).number < state.doc.lineAt(state.selection.main.to).number;
  return [
    { label: 'Undo', shortcut: 'Ctrl+Z', disabled: undoDepth(state) === 0, onSelect: run(undo) },
    { label: 'Redo', shortcut: isMac ? 'Ctrl+Shift+Z' : 'Ctrl+Y', disabled: redoDepth(state) === 0, onSelect: run(redo) },
    { separator: true },
    { label: 'Cut', shortcut: 'Ctrl+X', onSelect: () => copySelection(view, true) },
    { label: 'Copy', shortcut: 'Ctrl+C', onSelect: () => copySelection(view, false) },
    { label: 'Paste', shortcut: 'Ctrl+V', onSelect: () => (view.focus(), paste(view)) },
    { separator: true },
    { label: 'Format Document', shortcut: format.shortcut, onSelect: format.document },
    { label: 'Format Selection', disabled: !selected, onSelect: format.selection },
    { label: 'Toggle Comment', shortcut: 'Ctrl+/', onSelect: run(toggleComment) },
    {
      label: 'Edit Lines',
      onSelect: () => undefined,
      submenu: [
        { label: 'Duplicate', shortcut: 'Shift+Alt+Down', onSelect: run(copyLineDown) },
        { label: 'Delete', shortcut: 'Ctrl+Shift+K', onSelect: run(deleteLine) },
        { label: 'Move Up', shortcut: 'Alt+Up', onSelect: run(moveLineUp) },
        { label: 'Move Down', shortcut: 'Alt+Down', onSelect: run(moveLineDown) },
        { separator: true },
        { label: 'Indent', shortcut: 'Tab', onSelect: run(indentMore) },
        { label: 'Outdent', shortcut: 'Shift+Tab', onSelect: run(indentLess) },
        { label: 'Block Comment', shortcut: 'Shift+Alt+A', disabled: !selected, onSelect: run(toggleBlockComment) },
        { separator: true },
        { label: 'Sort Selected Lines', disabled: !several, onSelect: run(sortLines) },
        { label: 'Remove Spaces at Line Ends', onSelect: run(trimLines) },
      ],
    },
    { label: 'Change Case', disabled: !selected && !state.wordAt(state.selection.main.head), onSelect: () => undefined, submenu: CASES.map(([label, change]) => ({ label, onSelect: () => changeCase(view, change) })) },
    {
      label: 'Fold',
      onSelect: () => undefined,
      submenu: [
        { label: 'Fold Here', onSelect: run(foldCode) },
        { label: 'Unfold Here', onSelect: run(unfoldCode) },
        { separator: true },
        { label: 'Fold All', onSelect: run(foldAll) },
        { label: 'Unfold All', onSelect: run(unfoldAll) },
      ],
    },
    { separator: true },
    { label: 'Find…', shortcut: 'Ctrl+F', onSelect: run(openSearchPanel) },
    { label: 'Replace…', shortcut: 'Ctrl+Shift+H', onSelect: run(openReplace) },
    { label: 'Select Next Occurrence', shortcut: 'Ctrl+D', onSelect: run(selectNextOccurrence) },
    { label: 'Go to Line…', shortcut: isMac ? undefined : 'Ctrl+G', onSelect: run(gotoLine) },
  ];
}
