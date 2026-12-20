import { FileCode2, ShieldCheck, Table2, Terminal, Zap } from '../../../core/icons';
import type { SettingsSection } from '../../../core/workbench/types';
import { EditorSection, ExecutionSection, FormatSection, ResultsSection, SnippetsSection } from './SettingsPages';

/** The database module's settings pages, in the order they are listed. */
export const databaseSettingsSections: SettingsSection[] = [
  { id: 'editor', label: 'Query editor', icon: <Terminal size={15} />, Component: EditorSection },
  { id: 'format', label: 'Formatting', icon: <FileCode2 size={15} />, Component: FormatSection },
  { id: 'snippets', label: 'Snippets', icon: <Zap size={15} />, Component: SnippetsSection },
  { id: 'results', label: 'Results', icon: <Table2 size={15} />, Component: ResultsSection },
  { id: 'query', label: 'Execution', icon: <ShieldCheck size={15} />, Component: ExecutionSection },
];
