import { useEffect } from 'react';

import { alertDialog } from '../lib/dialogs';
import { backupApi } from './api';
import { applySettings } from './settings';

/** After a restore: takes over the settings of the backup and tells how it went. */
export function useRestoreResult() {
  useEffect(() => {
    let left = false;
    void (async () => {
      try {
        const { result } = await backupApi.status();
        if (!result || left) return;
        // Cleared first, so that a second window does not do it again.
        await backupApi.clearResult();
        if (!result.ok) {
          await alertDialog({ title: 'Restore', message: `The backup could not be restored; your data is as it was.\n\n${result.message ?? ''}` });
          return;
        }
        if (result.settings) applySettings(result.settings);
        await alertDialog({
          title: 'Restore',
          message: `The backup was restored.${result.previous ? '\n\nThe data it replaced was kept: Settings → Backup can bring it back.' : ''}`,
        });
        window.location.reload();
      } catch {
        // The service is not there yet, or is an earlier version.
      }
    })();
    return () => {
      left = true;
    };
  }, []);
}
