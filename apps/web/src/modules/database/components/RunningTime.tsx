import { useEffect, useState } from 'react';

import { formatRunTime } from '../lib/runTime';

/** Time since `since` (or since it is shown), counting up while a statement runs. */
export default function RunningTime({ since }: { since?: number | null }) {
  const [shownAt] = useState(() => Date.now());
  const [now, setNow] = useState(shownAt);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 100);
    return () => window.clearInterval(timer);
  }, []);
  // Whole tenths from the start: milliseconds would only flicker.
  const ms = Math.max(0, now - (since ?? shownAt));
  return <span className="tabular-nums">{ms < 1000 ? `${(Math.floor(ms / 100) / 10).toFixed(1)} s` : formatRunTime(ms)}</span>;
}
