import { defaultHighlightStyle, HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { EditorView } from '@codemirror/view';
import { oneDark, oneDarkTheme } from '@codemirror/theme-one-dark';
import { tags } from '@lezer/highlight';

import { isDarkTheme, type ResolvedTheme } from './theme';

type ThemeSpec = Parameters<typeof EditorView.theme>[0];

/** Editor chrome that follows the app theme and the editor font settings. */
const codeEditorThemeSpec: ThemeSpec = {
  '&': {
    height: '100%',
    backgroundColor: 'var(--c-111318)',
    color: 'var(--c-d5d8df)',
    fontSize: 'var(--app-editor-font-size, 13px)',
  },
  '.cm-scroller': {
    overflow: 'auto',
    fontFamily: 'var(--app-font-editor, monospace)',
    lineHeight: 'var(--app-editor-line-height, 1.8)',
    fontVariantLigatures: 'var(--app-editor-ligatures, none)',
  },
  // The suggestion list and tooltips use the editor font too.
  '.cm-tooltip.cm-tooltip-autocomplete > ul': {
    fontFamily: 'var(--app-font-editor, monospace)',
  },
  '.cm-gutters': {
    backgroundColor: 'var(--c-111318)',
    color: 'var(--c-626b7a)',
    border: 'none',
    borderRight: '1px solid var(--c-252a33)',
  },
  '.cm-activeLineGutter': {
    backgroundColor: 'var(--c-202530)',
  },
  '.cm-activeLine': {
    backgroundColor: 'var(--c-active-line)',
  },
  '.cm-cursor': {
    borderLeftColor: 'var(--c-60a5fa)',
  },
  '.cm-selectionBackground, ::selection': {
    backgroundColor: 'var(--c-264f78) !important',
  },
  '.cm-tooltip': {
    backgroundColor: 'var(--c-202530)',
    border: '1px solid var(--c-343a46)',
    // An open suggestion list must not stay above dialogs (z-50).
    zIndex: '40',
  },
  '.cm-tooltip-autocomplete ul li[aria-selected]': {
    backgroundColor: 'var(--c-334155)',
  },
};

/**
 * Light syntax colors: CodeMirror's defaults plus the names they leave black
 * (properties, called functions, object keys), so mongosh commands such as
 * `db.users.find({ age: { $gt: 30 } })` are colored like SQL is.
 */
const lightHighlightStyle = HighlightStyle.define([
  ...defaultHighlightStyle.specs,
  { tag: tags.propertyName, color: '#0b5394' },
  { tag: [tags.function(tags.propertyName), tags.function(tags.variableName)], color: '#795e26' },
  { tag: tags.definition(tags.propertyName), color: '#0451a5' },
  { tag: tags.variableName, color: '#1d4ed8' },
  { tag: [tags.null, tags.self], color: '#708' },
]);

/** In oneDark the chosen suggestion is darker than the others and hard to see. */
const chosenSuggestion = EditorView.theme({ '.cm-tooltip-autocomplete': { '& > ul > li[aria-selected]': { backgroundColor: 'var(--c-264f78)', color: '#fff' } } }, { dark: true });

/** Dimmed theme: muted syntax colors for long sessions on a mid-gray background. */
const dimmedHighlightStyle = HighlightStyle.define([
  { tag: [tags.keyword, tags.operatorKeyword, tags.modifier, tags.controlKeyword], color: '#c09ad8' },
  { tag: [tags.string, tags.special(tags.string), tags.regexp], color: '#a8c590' },
  { tag: [tags.number, tags.bool, tags.null, tags.atom], color: '#d8a874' },
  { tag: [tags.comment, tags.lineComment, tags.blockComment], color: '#7d8594', fontStyle: 'italic' },
  { tag: [tags.function(tags.variableName), tags.function(tags.propertyName), tags.standard(tags.name)], color: '#7fb6d9' },
  { tag: [tags.typeName, tags.className, tags.namespace], color: '#d6c07e' },
  { tag: [tags.propertyName, tags.definition(tags.propertyName)], color: '#91bdd3' },
  { tag: [tags.variableName, tags.name, tags.labelName], color: '#c6cbd3' },
  { tag: [tags.operator, tags.punctuation, tags.separator, tags.bracket], color: '#a3abb8' },
  { tag: [tags.special(tags.variableName), tags.self], color: '#e09a8a' },
  { tag: tags.invalid, color: '#e06c75' },
]);

/** Tiger theme: warm syntax colors around the orange accent. */
const tigerHighlightStyle = HighlightStyle.define([
  { tag: [tags.keyword, tags.operatorKeyword, tags.modifier, tags.controlKeyword], color: '#fb9a52' },
  { tag: [tags.string, tags.special(tags.string), tags.regexp], color: '#b9cf8c' },
  { tag: [tags.number, tags.bool, tags.null, tags.atom], color: '#f2c46d' },
  { tag: [tags.comment, tags.lineComment, tags.blockComment], color: '#857b70', fontStyle: 'italic' },
  { tag: [tags.function(tags.variableName), tags.function(tags.propertyName), tags.standard(tags.name)], color: '#8cc4d6' },
  { tag: [tags.typeName, tags.className, tags.namespace], color: '#e8c58a' },
  { tag: [tags.propertyName, tags.definition(tags.propertyName)], color: '#dcb995' },
  { tag: [tags.variableName, tags.name, tags.labelName], color: '#ddd6ce' },
  { tag: [tags.operator, tags.punctuation, tags.separator, tags.bracket], color: '#b4aaa0' },
  { tag: [tags.special(tags.variableName), tags.self], color: '#f08a78' },
  { tag: tags.invalid, color: '#f07178' },
]);

/**
 * CodeMirror theme of the app: oneDark in the dark theme, muted colors in
 * Dimmed, warm colors in Tiger and CodeMirror defaults (extended) in the light
 * theme. `extra` adds a module's own editor styles.
 */
export function codeThemeExtension(theme: ResolvedTheme, extra?: (dark: boolean) => ThemeSpec) {
  const dark = isDarkTheme(theme);
  const base = EditorView.theme({ ...codeEditorThemeSpec, ...extra?.(dark) }, { dark });
  // Earlier extensions win: the app's colors (base) go before oneDark's chrome so the
  // editor takes the theme's own background, gutter and active line.
  if (theme === 'dimmed') return [base, oneDarkTheme, syntaxHighlighting(dimmedHighlightStyle)];
  if (theme === 'tiger') return [base, oneDarkTheme, syntaxHighlighting(tigerHighlightStyle)];
  return dark ? [chosenSuggestion, oneDark, base] : [base, syntaxHighlighting(lightHighlightStyle)];
}
