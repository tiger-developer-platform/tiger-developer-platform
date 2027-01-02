import type { ServerProduct, ServerVersions } from '@tiger-developer-platform/contracts';
import { useEffect, useState, type Dispatch, type SetStateAction } from 'react';

import { errorMessage } from '../../../core/api/client';
import { inputClass, secondaryButtonClass } from '../../../core/components/Modal';
import { Segmented } from '../../../core/components/settingsControls';
import { serversApi } from '../api';
import type { ProgramChoice } from '../lib/program';
import { Field } from './SettingsFields';

const SOURCES: Array<[ProgramChoice['source'], string]> = [
  ['version', 'Download'],
  ['archive', 'Archive file'],
  ['home', 'On this computer'],
];

export default function ProgramFields({ product, value, onChange }: { product: ServerProduct; value: ProgramChoice; onChange: Dispatch<SetStateAction<ProgramChoice>> }) {
  const { source, version } = value;
  const [list, setList] = useState<ServerVersions | null>(null);
  const selectFile = window.desktopAPI?.selectFile;
  const change = (part: Partial<ProgramChoice>) => onChange((before) => ({ ...before, ...part }));

  useEffect(() => {
    let current = true;
    const show = (found: ServerVersions) => {
      if (!current) return;
      setList(found);
      onChange((before) => ({ ...before, version: found.versions.some((item) => item.version === before.version) ? before.version : (found.versions[0]?.version ?? '') }));
    };
    serversApi.versions(product.id).then(show, (failure: unknown) => show({ versions: [], error: errorMessage(failure, 'The versions could not be loaded.') }));
    return () => {
      current = false;
    };
  }, [product.id, onChange]);

  const browse = async (kind: 'archive' | 'home') => {
    const chosen = await selectFile?.(kind === 'archive' ? 'server-archive' : 'folder');
    if (chosen) change({ [kind]: chosen });
  };
  const installed = list?.versions.find((item) => item.version === version)?.installed;

  return (
    <div className="space-y-4">
      <Segmented<ProgramChoice['source']> label="Where the program comes from" value={source} onChange={(next) => change({ source: next })} options={SOURCES} />
      {source === 'version' ? (
        <div>
          <Field id="server-version" label="Version">
            <select id="server-version" value={version} required disabled={!list} onChange={(event) => change({ version: event.target.value })} className={inputClass}>
              {!list && <option value="">Loading the versions…</option>}
              {list?.versions.map((item) => <option key={item.version} value={item.version}>{item.version}{item.installed ? ' (already downloaded)' : ''}</option>)}
            </select>
          </Field>
          {list?.error ? (
            <div role="alert" className="mt-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs leading-5 text-amber-300">
              {list.error}
              <button type="button" onClick={() => change({ source: 'home' })} className="mt-1 block font-medium text-blue-400 hover:underline">Choose the folder of {product.name} on this computer…</button>
            </div>
          ) : (
            <p className="mt-1 text-[11px] leading-4 text-(--c-737d8d)">{installed ? 'Nothing needs to be downloaded.' : `Downloaded from ${product.source}.`}</p>
          )}
        </div>
      ) : (
        <Field key={source} id={`server-${source}`} label={source === 'archive' ? 'Archive' : 'Folder'} hint={source === 'archive' ? product.archives : `${product.installations} It is only run: its files are not changed, and the data of the server is kept in a folder of the app.`}>
          <div className="flex gap-2">
            <input id={`server-${source}`} value={value[source]} required autoFocus spellCheck={false} onChange={(event) => change({ [source]: event.target.value })} placeholder={`Full path of the ${source === 'archive' ? 'file' : 'folder'}`} className={`${inputClass} font-mono text-xs`} />
            {selectFile && <button type="button" onClick={() => void browse(source)} className={secondaryButtonClass}>Browse…</button>}
          </div>
        </Field>
      )}
    </div>
  );
}
