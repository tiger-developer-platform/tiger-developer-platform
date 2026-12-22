import type { ScriptLog } from '@tiger-developer-platform/http-engine/script';
import { LOG_COLORS } from '../../../core/lib/methodStyle';

/** What the pre-request scripts wrote with console.log and friends. */
export default function ScriptConsole({ logs }: { logs: ScriptLog[] }) {
  if (!logs.length) return <p className="p-3 text-xs text-(--c-626b7a)">The scripts wrote nothing to the console.</p>;
  return (
    <ul aria-label="Script console" className="divide-y divide-(--c-1f232c) font-mono text-[11.5px]">
      {logs.map((log, index) => (
        <li key={index} className="flex gap-2 px-3 py-1">
          <span className="w-10 shrink-0 text-[10px] uppercase leading-[18px] text-(--c-626b7a)">{log.level}</span>
          <span className={`min-w-0 flex-1 whitespace-pre-wrap break-words ${LOG_COLORS[log.level]}`}>{log.text}</span>
          <span className="shrink-0 text-[10.5px] text-(--c-4b5563)">{log.source}</span>
        </li>
      ))}
    </ul>
  );
}
