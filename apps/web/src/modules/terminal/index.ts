import { createElement, lazy, Suspense } from 'react';

import { Terminal } from '../../core/icons';
import type { PanelProps, WorkbenchPanel } from '../../core/workbench/types';
import TerminalSettingsPage from './components/TerminalSettingsPage';

// Loaded when it is first opened, as the terminal is a large part of the page.
const Panel = lazy(() => import('./components/TerminalPanel'));

/** Shells of this computer, in the panel at the bottom of the window. */
export const terminalPanel: WorkbenchPanel = {
  label: 'Terminal',
  Component: (props: PanelProps) => createElement(Suspense, { fallback: null }, createElement(Panel, props)),
  settingsSection: { id: 'terminal', label: 'Terminal', icon: createElement(Terminal, { size: 15 }), Component: TerminalSettingsPage },
};
