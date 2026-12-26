import type { RunFile } from '@tiger-developer-platform/http-engine/run-file';

import { alertDialog } from './dialogs';
import { downloadText } from './download';

/** Saves a scenario or load test for the command line tool and tells how to run it. */
export function downloadRunFile(file: RunFile): void {
  const base = file.name.replace(/[^\p{L}\p{N}._-]+/gu, '-').replace(/^-+|-+$/g, '') || 'scenario';
  const fileName = `${base}.tiger-run.json`;
  downloadText(fileName, `${JSON.stringify(file, null, 2)}\n`);
  const secrets = file.secrets.map((name) => ` --var "${name}=…"`).join('');
  void alertDialog({
    title: 'Export for Command Line',
    message: [
      `Run ${fileName} with Node.js 22 or newer and tiger-cli.cjs, which is on the app's release page:`,
      `node tiger-cli.cjs run ${fileName}${secrets} --junit report.xml`,
      file.secrets.length ? `Secrets are not in the file (${file.secrets.join(', ')}): give them as above, or as environment variables named TIGER_VAR_… in CI.` : '',
    ]
      .filter(Boolean)
      .join('\n\n'),
  });
}
