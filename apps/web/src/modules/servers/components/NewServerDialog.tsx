import type { ManagedServer, ServerProduct, ServerSettings, ServerVersions } from '@tiger-developer-platform/contracts';
import { useEffect, useState } from 'react';

import { errorMessage } from '../../../core/api/client';
import Modal, { inputClass, primaryButtonClass, secondaryButtonClass } from '../../../core/components/Modal';
import { ChevronDown, ChevronRight, Loader2, Server } from '../../../core/icons';
import { serversApi } from '../api';
import { defaultsOf, suggestName } from '../lib/servers';
import { ExtraField, Field, PortField, SettingsFields } from './SettingsFields';
import { ProductIcon } from './ui';

interface NewServerDialogProps {
  /** The one that is chosen at first. */
  product: string | null;
  servers: ManagedServer[];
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
      subtitle="Installed and run on this computer, for you alone"
      icon={<Server size={18} />}
      widthClass="max-w-[600px]"
      onClose={props.onClose}
      footer={
        <>
          {error && <p role="alert" className="mr-auto min-w-0 whitespace-pre-wrap break-words text-left text-xs text-red-300">{error}</p>}
          <button type="button" onClick={props.onClose} className={secondaryButtonClass}>Cancel</button>
          <button type="submit" form="new-server" disabled={!product || busy} className={`${primaryButtonClass} whitespace-nowrap`}>Install and Start</button>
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
  onSubmit: (payload: { name: string; version?: string; archive?: string; port: number; settings: ServerSettings; extra: string }) => Promise<void>;
}

function NewServerForm({ product, servers, onSubmit }: NewServerFormProps) {
  const [list, setList] = useState<ServerVersions | null>(null);
  const [version, setVersion] = useState('');
  /** A file in place of the download; null: download. */
  const [archive, setArchive] = useState<string | null>(null);
  /** Null until it is typed: the suggestion follows the version. */
  const [name, setName] = useState<string | null>(null);
  const [port, setPort] = useState(product.suggestedPort);
  const [settings, setSettings] = useState(() => defaultsOf(product.fields));
  const [extra, setExtra] = useState('');
  const [more, setMore] = useState(false);
  const chooseFile = window.desktopAPI?.selectFile ? () => window.desktopAPI!.selectFile!('server-archive') : null;

  useEffect(() => {
    let current = true;
    const show = (found: ServerVersions) => {
      if (!current) return;
      setList(found);
      setVersion(found.versions[0]?.version ?? '');
    };
    serversApi.versions(product.id).then(show, (failure: unknown) => show({ versions: [], error: errorMessage(failure, 'The versions could not be loaded.') }));
    return () => {
      current = false;
    };
  }, [product.id]);

  const shownName = name ?? suggestName(product, archive === null ? version : '', servers);
  const change = (key: string, value: string | number | boolean) => setSettings((before) => ({ ...before, [key]: value }));
  const browse = async () => {
    const file = await chooseFile?.();
    if (file) setArchive(file);
  };
  const installed = list?.versions.find((item) => item.version === version)?.installed;
  const linkClass = 'text-[11px] text-blue-400 hover:underline';

  return (
    <form
      id="new-server"
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        void onSubmit({ name: shownName, ...(archive === null ? { version } : { archive: archive.trim() }), port, settings, extra });
      }}
    >
      {archive === null ? (
        <div>
          <Field id="server-version" label="Version">
            <select id="server-version" value={version} required disabled={!list} onChange={(event) => setVersion(event.target.value)} className={inputClass}>
              {!list && <option value="">Loading the versions…</option>}
              {list?.versions.map((item) => <option key={item.version} value={item.version}>{item.version}{item.installed ? ' (already downloaded)' : ''}</option>)}
            </select>
          </Field>
          {list?.error && <p role="alert" className="mt-1.5 text-[11px] leading-4 text-amber-300">{list.error}</p>}
          <div className="mt-1 flex items-start justify-between gap-4">
            <p className="text-[11px] leading-4 text-(--c-737d8d)">{installed ? 'Nothing needs to be downloaded.' : `Downloaded from ${product.source}.`}</p>
            <button type="button" onClick={() => (chooseFile ? void browse() : setArchive(''))} className={`${linkClass} shrink-0`}>Use a file instead…</button>
          </div>
        </div>
      ) : (
        <div>
          <Field id="server-archive" label="Archive" hint={product.archives}>
            <div className="flex gap-2">
              <input id="server-archive" value={archive} required autoFocus spellCheck={false} onChange={(event) => setArchive(event.target.value)} placeholder="Full path of the file" className={`${inputClass} font-mono text-xs`} />
              {chooseFile && <button type="button" onClick={() => void browse()} className={secondaryButtonClass}>Browse…</button>}
            </div>
          </Field>
          <button type="button" onClick={() => setArchive(null)} className={`${linkClass} mt-1`}>Download it instead</button>
        </div>
      )}
      <div className="grid grid-cols-[minmax(0,1fr)_150px] gap-4">
        <Field id="server-name" label="Name">
          <input id="server-name" value={shownName} required maxLength={100} onChange={(event) => setName(event.target.value)} className={inputClass} />
        </Field>
        <PortField id="server-port" port={port} onChange={setPort} />
      </div>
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
