import type { AiSettings } from '@tiger-developer-platform/contracts';
import { useEffect, useState } from 'react';

import { errorMessage } from '../api/client';
import { useDataChanged } from '../lib/dataChanges';
import { aiApi } from './api';

/** The AI settings, read again after they are saved here and when the window gets the focus. */
export function useAiSettings(): { settings: AiSettings | null; error: string | null } {
  const [state, setState] = useState<{ settings: AiSettings | null; error: string | null }>({ settings: null, error: null });
  const load = () =>
    void aiApi.settings().then(
      (settings) => setState({ settings, error: null }),
      (failure: unknown) => setState((previous) => ({ ...previous, error: errorMessage(failure, 'The AI settings could not be read.') })),
    );
  useDataChanged('ai:settings', load);
  useEffect(() => {
    load();
    window.addEventListener('focus', load);
    return () => window.removeEventListener('focus', load);
  }, []);
  return state;
}
