import type { CreateServerPayload, ItemCollection, ManagedServer, ServerProduct } from '@tiger-developer-platform/contracts';
import { useEffect, useState } from 'react';

import { errorMessage } from '../../../core/api/client';
import Modal, { inputClass, primaryButtonClass, secondaryButtonClass } from '../../../core/components/Modal';
import { ChevronDown, ChevronRight, Loader2, Server } from '../../../core/icons';
import { serversApi } from '../api';
import { sourceOf, type ProgramChoice } from '../lib/program';
import { defaultsOf, suggestName } from '../lib/servers';
import ProgramFields from './ProgramFields';
import { ExtraField, Field, PortField, SettingsFields } from './SettingsFields';
import { ProductIcon } from './ui';

interface NewServerDialogProps {
  /** The one that is chosen at first. */
  product: string | null;
  servers: ManagedServer[];
  collections: ItemCollection[];
  /** The one that is chosen at first. */
  collectionId: string | null;
  onCreated: (server: ManagedServer) => void;
  onClose: () => void;
}

/** Chooses what to install. The ports are asked for when it opens, as they may be used by then. */
export default function NewServerDialog(props: NewServerDialogProps) {
  const [products, setProducts] = useState<ServerProduct[] | null>(null);
  const [chosen, setChosen] = useState(props.product);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    serversApi.products().then(setProducts, (failure: unknown) => setError(errorMessage(failure, 'The list of servers could not be loaded.')));
  }, []);
  const product = products?.find((item) => item.id === chosen) ?? products?.[0];

  return (
    <Modal
      title="New Server"
      subtitle="Runs on this computer, for you alone"
      icon={<Server size={18} />}
      widthClass="max-w-[600px]"
      onClose={props.onClose}
      footer={
        <>
          {error && <p role="alert" className="mr-auto min-w-0 whitespace-pre-wrap break-words text-left text-xs text-red-300">{error}</p>}
          <button type="button" onClick={props.onClose} className={secondaryButtonClass}>Cancel</button>
          <button type="submit" form="new-server" disabled={!product || busy} className={`${primaryButtonClass} whitespace-nowrap`}>Create and Start</button>
        </>
      }
    >
      <div className="space-y-4 p-5">
        {!products && !error && <Loader2 size={15} className="mx-auto animate-spin text-(--c-737d8d)" />}
        {products && (
          <div role="radiogroup" aria-label="Server" className="grid grid-cols-2 gap-2">
            {products.map((item) => (
              <label key={item.id} className={`flex cursor-pointer gap-3 rounded-lg border p-3 focus-within:ring-2 focus-within:ring-blue-500/50 ${item.id === product?.id ? 'border-blue-500 bg-blue-500/10' : 'border-(--c-2b303b) hover:bg-(--c-202530)'}`}>
                <input type="radio" name="product" checked={item.id === product?.id} onChange={() => setChosen(item.id)} className="sr-only" />
                <ProductIcon product={item.id} size={20} />
                <span>
                  <span className="block text-sm font-medium text-(--c-e5e7eb)">{item.name}</span>
                  <span className="mt-0.5 block text-[11px] leading-4 text-(--c-858d9b)">{item.description}</span>
                </span>
              </label>
            ))}
          </div>
        )}
        {product && (
          <NewServerForm
            key={product.id}
            product={product}
            servers={props.servers}
            collections={props.collections}
            collectionId={props.collectionId}
            onSubmit={async (payload) => {
              setBusy(true);
              setError(null);
              try {
                props.onCreated(await serversApi.create({ ...payload, product: product.id }));
              } catch (failure) {
                setError(errorMessage(failure, 'The server could not be created.'));
                setBusy(false);
              }
            }}
          />
        )}
      </div>
    </Modal>
  );
}

interface NewServerFormProps {
  product: ServerProduct;
  servers: ManagedServer[];
  collections: ItemCollection[];
  collectionId: string | null;
  onSubmit: (payload: Omit<CreateServerPayload, 'product'>) => Promise<void>;
}

function NewServerForm({ product, servers, collections, collectionId, onSubmit }: NewServerFormProps) {
  const [program, setProgram] = useState<ProgramChoice>({ source: 'version', version: '', archive: '', home: '' });
  const [collection, setCollection] = useState(collectionId);
  /** Null until it is typed: the suggestion follows the version. */
  const [name, setName] = useState<string | null>(null);
  const [port, setPort] = useState(product.suggestedPort);
  const [settings, setSettings] = useState(() => defaultsOf(product.fields));
  const [extra, setExtra] = useState('');
  const [more, setMore] = useState(false);

  const shownName = name ?? suggestName(product, program.source === 'version' ? program.version : '', servers);
  const change = (key: string, value: string | number | boolean) => setSettings((before) => ({ ...before, [key]: value }));

  return (
    <form
      id="new-server"
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        void onSubmit({ name: shownName, ...sourceOf(program), collectionId: collection, port, settings, extra });
      }}
    >
      <ProgramFields product={product} value={program} onChange={setProgram} />
      <div className="grid grid-cols-[minmax(0,1fr)_150px] gap-4">
        <Field id="server-name" label="Name">
          <input id="server-name" value={shownName} required maxLength={100} onChange={(event) => setName(event.target.value)} className={inputClass} />
        </Field>
        <PortField id="server-port" port={port} onChange={setPort} />
      </div>
      {collections.length > 0 && (
        <Field id="server-collection" label="Collection">
          <select id="server-collection" value={collection ?? ''} onChange={(event) => setCollection(event.target.value || null)} className={inputClass}>
            <option value="">None</option>
            {collections.map(({ id, name: label }) => <option key={id} value={id}>{label}</option>)}
          </select>
        </Field>
      )}
      {product.fields.some((field) => field.fixed) && <SettingsFields idPrefix="server" fields={product.fields.filter((field) => field.fixed)} settings={settings} onChange={change} />}
      {product.note && <p className="rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs leading-5 text-amber-300">{product.note}</p>}
      <div>
        <button type="button" aria-expanded={more} onClick={() => setMore(!more)} className="flex items-center gap-1 text-xs font-medium text-(--c-aab1bd) hover:text-white">
          {more ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          More settings
        </button>
        {more && (
          <div className="mt-3 space-y-4">
            <SettingsFields idPrefix="server" fields={product.fields.filter((field) => !field.fixed)} settings={settings} onChange={change} />
            <ExtraField id="server-extra" product={product} value={extra} onChange={setExtra} />
          </div>
        )}
      </div>
    </form>
  );
}
