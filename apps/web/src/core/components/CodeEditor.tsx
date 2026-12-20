import { useEffect, useRef } from 'react';
import { basicSetup } from 'codemirror';
import { javascript } from '@codemirror/lang-javascript';
import { Compartment, EditorState, Prec, type Extension } from '@codemirror/state';
import { EditorView, keymap, placeholder as placeholderText } from '@codemirror/view';

import { codeThemeExtension } from '../lib/codeTheme';
import { useTheme } from '../lib/theme';

export type CodeLanguage = 'json' | 'javascript' | 'text';

interface CodeEditorProps {
  value: string;
  onChange?: (value: string) => void;
  language?: CodeLanguage;
  readOnly?: boolean;
  placeholder?: string;
  /** Ctrl/Cmd+Enter. */
  onRun?: () => void;
  ariaLabel?: string;
  /** More editor extensions (read once, when the editor is created). */
  extensions?: Extension;
}

const languageExtension = (language: CodeLanguage) => (language === 'text' ? [] : javascript());

/**
 * A small CodeMirror editor in the app's editor theme (bodies, payloads, JSON).
 * Uncontrolled inside: outside changes to `value` replace the text.
 */
export default function CodeEditor({
  value,
  onChange,
  language = 'text',
  readOnly = false,
  placeholder,
  onRun,
  ariaLabel,
  extensions,
}: CodeEditorProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const theme = useTheme();
  const compartments = useRef({ theme: new Compartment(), language: new Compartment(), readOnly: new Compartment() });
  const callbacks = useRef({ onChange, onRun });
  useEffect(() => {
    callbacks.current = { onChange, onRun };
  });
  const initial = useRef({ value, language, readOnly, theme, placeholder, ariaLabel, extensions });

  useEffect(() => {
    const { value: doc, language: lang, readOnly: locked, theme: initialTheme } = initial.current;
    const { theme: themeSlot, language: languageSlot, readOnly: readOnlySlot } = compartments.current;
    const view = new EditorView({
      parent: hostRef.current!,
      state: EditorState.create({
        doc,
        extensions: [
          basicSetup,
          EditorView.lineWrapping,
          Prec.highest(
            keymap.of([
              {
                key: 'Mod-Enter',
                run: () => {
                  callbacks.current.onRun?.();
                  return Boolean(callbacks.current.onRun);
                },
              },
            ]),
          ),
          initial.current.placeholder ? placeholderText(initial.current.placeholder) : [],
          initial.current.ariaLabel ? EditorView.contentAttributes.of({ 'aria-label': initial.current.ariaLabel }) : [],
          initial.current.extensions ?? [],
          EditorView.updateListener.of((update) => {
            if (update.docChanged) callbacks.current.onChange?.(update.state.doc.toString());
          }),
          themeSlot.of(codeThemeExtension(initialTheme)),
          languageSlot.of(languageExtension(lang)),
          readOnlySlot.of([EditorState.readOnly.of(locked), EditorView.editable.of(!locked)]),
        ],
      }),
    });
    viewRef.current = view;
    return () => {
      view.destroy();
      viewRef.current = null;
    };
  }, []);

  useEffect(() => {
    const view = viewRef.current;
    if (!view || view.state.doc.toString() === value) return;
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: value } });
  }, [value]);

  useEffect(() => {
    const { theme: themeSlot, language: languageSlot, readOnly: readOnlySlot } = compartments.current;
    viewRef.current?.dispatch({
      effects: [
        themeSlot.reconfigure(codeThemeExtension(theme)),
        languageSlot.reconfigure(languageExtension(language)),
        readOnlySlot.reconfigure([EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly)]),
      ],
    });
  }, [theme, language, readOnly]);

  return <div ref={hostRef} className="h-full min-h-0 overflow-hidden" />;
}
