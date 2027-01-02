import { existsSync, watch } from 'node:fs';
import * as path from 'node:path';

const COLLECT_MS = 300;
const IGNORED = /(^|[\\/])(node_modules|\.git|target|build|bin|out|dist|\.gradle)([\\/])/;

export interface FileChange {
  file: string;
  /** As in the Language Server Protocol: created, changed, deleted. */
  type: 1 | 2 | 3;
}

/** Tells about changed files of a folder, some at a time. Returns what ends it. */
export function watchFiles(root: string, pattern: RegExp, onChange: (changes: FileChange[]) => void): () => void {
  const names = new Map<string, boolean>();
  let timer: NodeJS.Timeout | null = null;
  const report = () => {
    timer = null;
    const changes = [...names].map(([name, renamed]): FileChange => {
      const file = path.join(root, name);
      return { file, type: !existsSync(file) ? 3 : renamed ? 1 : 2 };
    });
    names.clear();
    onChange(changes);
  };
  try {
    const watcher = watch(root, { recursive: true }, (event, name) => {
      if (!name || !pattern.test(name) || IGNORED.test(name)) return;
      names.set(name, names.get(name) || event === 'rename');
      timer ??= setTimeout(report, COLLECT_MS);
    });
    // Without it only changes of other programs are missed.
    watcher.on('error', () => watcher.close());
    return () => {
      if (timer) clearTimeout(timer);
      watcher.close();
    };
  } catch {
    return () => undefined;
  }
}
