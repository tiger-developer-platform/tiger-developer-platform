import { useEffect, useState } from 'react';
import type { ConnectionProfile } from '@tiger-developer-platform/contracts';

import { errorMessage } from '../../../core/api/client';
import { connectionSafety } from '../../../core/lib/environments';
import { connectionsApi } from '../api/connections';
import type { SchemaRef } from '../tabs';

/** Connection + schema picker; schemas load once a connection is selected. */
export default function SchemaPicker({
  label,
  value,
  connections,
  onChange,
}: {
  label: string;
  value: SchemaRef | null;
  connections: ConnectionProfile[];
  onChange: (value: SchemaRef | null) => void;
}) {
  const [schemas, setSchemas] = useState<{ connectionId: string; names: string[]; error: string | null } | null>(
    null,
  );
  const connectionId = value?.connectionId ?? '';

  useEffect(() => {
    if (!connectionId) return;
    let cancelled = false;
    connectionsApi.getSchemas(connectionId).then(
      (response) => {
        if (!cancelled) setSchemas({ connectionId, names: response.schemas.map((schema) => schema.name), error: null });
      },
      (error: unknown) => {
        if (!cancelled)
          setSchemas({ connectionId, names: [], error: errorMessage(error, 'Schemas could not be loaded.') });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [connectionId]);

  const current = schemas?.connectionId === connectionId ? schemas : null;
  const names = current?.names ?? (value?.schema ? [value.schema] : []);
  const safety = connectionSafety(connections.find((item) => item.id === connectionId));

  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1">
      <span className="flex items-center gap-2 text-[10px] font-semibold tracking-wider text-gray-500">
        {label}
        {safety.info && (
          <span
            className="rounded px-1 text-[9px] leading-4"
            style={{ color: safety.info.color, background: `${safety.info.color}26` }}
          >
            {safety.info.short}
          </span>
        )}
      </span>
      <div className="flex gap-2">
        <select
          aria-label={`${label} connection`}
          value={connectionId}
          onChange={(event) =>
            onChange(event.target.value ? { connectionId: event.target.value, schema: '' } : null)
          }
          className="h-8 min-w-28 flex-1 rounded-md border border-(--c-303541) bg-(--c-1c2029) px-2 text-xs text-gray-200 outline-none"
        >
          <option value="">Select connection…</option>
          {connections.map((connection) => (
            <option key={connection.id} value={connection.id}>
              {connection.name} ({connection.type})
            </option>
          ))}
        </select>
        <select
          aria-label={`${label} schema`}
          value={value?.schema ?? ''}
          disabled={!connectionId}
          onChange={(event) => onChange({ connectionId, schema: event.target.value })}
          className="h-8 w-44 min-w-20 rounded-md border border-(--c-303541) bg-(--c-1c2029) px-2 text-xs text-gray-200 outline-none disabled:opacity-50"
        >
          <option value="">{connectionId && !current ? 'Loading…' : 'Select schema…'}</option>
          {names.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
      </div>
      {current?.error && <span className="text-[11px] text-red-400">{current.error}</span>}
    </div>
  );
}
