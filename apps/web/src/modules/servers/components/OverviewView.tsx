import type { ItemCollection, ManagedServer, ServerProduct } from '@tiger-developer-platform/contracts';
import { useEffect } from 'react';

import { Plus } from '../../../core/icons';
import { megabytes, STATES } from '../lib/servers';
import { mainButtonClass, Notice, plainButtonClass, ProductIcon, ProgressBar, RunButtons, StateText, type ServerActions } from './ui';

interface OverviewViewProps extends ServerActions {
  servers: ManagedServer[] | null;
  collections: ItemCollection[];
  products: ServerProduct[] | null;
  error: string | null;
  visible: boolean;
  watch: () => () => void;
  onOpen: (server: ManagedServer) => void;
  onNew: (product: string | null) => void;
}

/** All servers at a glance, and what can be installed. */
export default function OverviewView(props: OverviewViewProps) {
  const { servers, collections, products, error, visible, watch, onOpen, onNew } = props;
  useEffect(() => (visible ? watch() : undefined), [visible, watch]);
  if (!servers) return <Notice loading={!error} error={error !== null}>{error ?? 'Loading…'}</Notice>;
  const running = servers.filter((server) => server.state === 'running').length;
  const known = new Set(collections.map(({ id }) => id));
  const sections = [...collections, { id: null, name: collections.length ? 'Ungrouped' : '', color: null }]
    .map(({ id, name, color }) => ({ id, name, color, members: servers.filter((server) => (server.collectionId && known.has(server.collectionId) ? server.collectionId : null) === id) }))
    .filter(({ members }) => members.length > 0);

  return (
    <div className="h-full overflow-auto bg-(--c-0f1117) text-(--c-d5d8df)">
      <div className="mx-auto max-w-[980px] space-y-7 p-6">
        {servers.length > 0 && (
          <section aria-label="Your servers">
            <div className="mb-3 flex items-center gap-3">
              <h2 className="text-sm font-semibold text-(--c-e5e7eb)">Your servers</h2>
              <span className="text-xs text-(--c-737d8d)">{running} of {servers.length} running</span>
              <button type="button" onClick={() => onNew(null)} className={`${mainButtonClass} ml-auto`}>
                <Plus size={13} />
                New Server
              </button>
            </div>
            {sections.map(({ id, name, color, members }) => (
              <div key={id ?? ''} className="mb-4 last:mb-0">
                {name && (
                  <h3 className="mb-2 flex items-center gap-2 text-[10.5px] font-semibold uppercase tracking-[0.08em] text-(--c-9ca3af)">
                    <span aria-hidden className={`size-1.5 rounded-full ${id ? '' : 'border border-(--c-4b5563)'}`} style={id ? { background: color ?? 'var(--c-858d9b)' } : undefined} />
                    {name}
                  </h3>
                )}
                <div className="grid grid-cols-[repeat(auto-fill,minmax(290px,1fr))] gap-3">
                  {members.map((server) => (
                    <article key={server.id} aria-label={server.name} className="flex flex-col rounded-lg border border-(--c-252a33) bg-(--c-14171d) p-4">
                      <div className="flex items-start gap-3">
                        <ProductIcon product={server.product} size={20} />
                        <button type="button" onClick={() => onOpen(server)} className="min-w-0 flex-1 text-left hover:underline">
                          <span className="block truncate text-sm font-medium text-(--c-e5e7eb)">{server.name}</span>
                          <span className="block truncate text-[11px] text-(--c-858d9b)">{products?.find((product) => product.id === server.product)?.name ?? server.product} {server.version}</span>
                        </button>
                        <StateText state={server.state} />
                      </div>
                      <div className="my-3 min-h-9 flex-1 text-xs text-(--c-858d9b)">
                        {server.progress ? (
                          <ProgressBar server={server} />
                        ) : server.problem ? (
                          <p className={`line-clamp-2 break-words ${STATES.failed.text}`} title={server.problem}>{server.problem}</p>
                        ) : (
                          <p className="font-mono">localhost:{server.port}{server.memory !== null && <span className="font-sans"> · {megabytes(server.memory)}</span>}</p>
                        )}
                      </div>
                      <div className="flex gap-2">
                        <RunButtons {...props} server={server} />
                        <button type="button" onClick={() => onOpen(server)} className={`${plainButtonClass} ml-auto`}>Open</button>
                      </div>
                    </article>
                  ))}
                </div>
              </div>
            ))}
          </section>
        )}
        <section aria-label="Install a server">
          <h2 className="text-sm font-semibold text-(--c-e5e7eb)">{servers.length ? 'Install another' : 'Install a server'}</h2>
          <p className="mb-3 mt-1 max-w-[640px] text-xs leading-5 text-(--c-858d9b)">The app downloads the version you choose, or uses one that is already on this computer, and runs it with a data folder of its own, without Docker. Servers can be reached only from this computer, and stop when the app closes; their data stays.</p>
          <div className="grid grid-cols-[repeat(auto-fill,minmax(290px,1fr))] gap-3">
            {products?.map((product) => (
              <button key={product.id} type="button" onClick={() => onNew(product.id)} className="flex items-start gap-3 rounded-lg border border-dashed border-(--c-303541) p-4 text-left hover:border-blue-500 hover:bg-(--c-14171d)">
                <ProductIcon product={product.id} size={22} />
                <span>
                  <span className="block text-sm font-medium text-(--c-e5e7eb)">{product.name}</span>
                  <span className="mt-0.5 block text-xs leading-5 text-(--c-858d9b)">{product.description}</span>
                </span>
              </button>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
