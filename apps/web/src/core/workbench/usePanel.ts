import { useEffect, useRef, useState } from 'react';

import { readStorage, writeStorage } from '../lib/storage';
import type { PanelRequest } from './types';

const PANEL_KEY = 'tiger.panelOpen';

/** State of the panel at the bottom of the window. */
export function usePanel() {
  const [open, setOpen] = useState(() => readStorage<boolean>(PANEL_KEY, false));
  useEffect(() => writeStorage(PANEL_KEY, open), [open]);
  /** Kept once it was opened, as its contents go on while it is hidden. */
  const [mounted, setMounted] = useState(open);
  const [maximized, setMaximized] = useState(false);
  const [focusRequest, setFocusRequest] = useState(0);
  const [request, setRequest] = useState<PanelRequest | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  /** What had the focus before the panel took it. */
  const before = useRef<HTMLElement | null>(null);

  const hide = () => {
    setOpen(false);
    setMaximized(false);
    if (before.current?.isConnected) before.current.focus();
    before.current = null;
  };
  /** Opens the panel, or goes to it. */
  const show = () => {
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && !ref.current?.contains(focused)) before.current = focused;
    setMounted(true);
    setOpen(true);
    setFocusRequest((count) => count + 1);
  };
  const ask = (what: { folder: string } | { terminalId: string }) => {
    setRequest((previous) => ({ id: (previous?.id ?? 0) + 1, ...what }));
    show();
  };
  /** The shortcut: hides the panel only when the focus is already in it. */
  const toggle = () => {
    if (open && ref.current?.contains(document.activeElement)) hide();
    else show();
  };

  return { open, mounted, maximized, setMaximized, focusRequest, request, ref, hide, show, toggle, ask };
}
