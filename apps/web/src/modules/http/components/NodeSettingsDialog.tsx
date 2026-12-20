import { useState } from 'react';
import type { HttpCollection, HttpCollectionNode, HttpEnvironmentVariable } from '@tiger-developer-platform/contracts';

import Modal, { primaryButtonClass, secondaryButtonClass } from '../../../core/components/Modal';
import { Folder, FolderTree } from '../../../core/icons';
import { createAuth, filledVariables, NO_AUTH, variablesOf, type RequestAuth, type Variables } from '../lib/request';
import AuthEditor from './AuthEditor';
import SubTabs from './SubTabs';
import VariablesTable from './VariablesTable';
import { confirmDialog } from '../../../core/lib/dialogs';

export type SettingsTarget =
  | { kind: 'collection'; collection: HttpCollection; section?: 'variables' | 'auth' }
  | { kind: 'folder'; folder: HttpCollectionNode };

export interface SettingsChange {
  /** Collections only. */
  variables?: HttpEnvironmentVariable[];
  /** null: none (collection) or inherit (folder). */
  auth: Record<string, unknown> | null;
}

interface NodeSettingsDialogProps {
  target: SettingsTarget;
  /** Saves; resolves to false when it failed (the dialog stays open). */
  onSave: (change: SettingsChange) => Promise<boolean>;
  onClose: () => void;
  /** Variables of the folder's collection and the active environment (for OAuth token requests). */
  variables: Variables;
}

const INHERIT: RequestAuth = { ...NO_AUTH, type: 'inherit' };

/** Variables and auth of a collection, or auth of a folder. */
export default function NodeSettingsDialog({ target, onSave, onClose, variables: outerVariables }: NodeSettingsDialogProps) {
  const isCollection = target.kind === 'collection';
  const [section, setSection] = useState<'variables' | 'auth'>(
    target.kind === 'collection' ? (target.section ?? 'variables') : 'auth',
  );
  const [variables, setVariables] = useState<HttpEnvironmentVariable[]>(() =>
    target.kind === 'collection' ? target.collection.variables.map((variable) => ({ ...variable })) : [],
  );
  const [auth, setAuth] = useState<RequestAuth>(() => {
    if (target.kind === 'collection') return target.collection.auth ? createAuth(target.collection.auth) : NO_AUTH;
    return target.folder.auth ? createAuth(target.folder.auth) : INHERIT;
  });
  const [initial] = useState(() => JSON.stringify({ variables, auth }));
  const [busy, setBusy] = useState(false);
  const dirty = JSON.stringify({ variables, auth }) !== initial;
  const name = target.kind === 'collection' ? target.collection.name : target.folder.name;

  const save = async () => {
    setBusy(true);
    const stored = auth.type === 'none' || auth.type === 'inherit' ? null : (auth as unknown as Record<string, unknown>);
    const done = await onSave(
      isCollection ? { variables: filledVariables(variables), auth: stored } : { auth: auth.type === 'inherit' ? null : (auth as unknown as Record<string, unknown>) },
    );
    setBusy(false);
    if (done) onClose();
  };

  const close = async () => {
    if (!dirty || (await confirmDialog({ message: 'Close without saving the changes?', confirmLabel: "Don't save", danger: true }))) onClose();
  };

  return (
    <Modal
      title={name}
      subtitle={isCollection ? 'Collection variables and auth' : 'Folder auth'}
      icon={isCollection ? <FolderTree size={18} /> : <Folder size={18} />}
      onClose={close}
      widthClass={isCollection ? 'max-w-[760px]' : 'max-w-[560px]'}
      footer={
        <>
          <button type="button" onClick={close} className={secondaryButtonClass}>
            Cancel
          </button>
          <button type="button" disabled={busy || !dirty} onClick={() => void save()} className={primaryButtonClass}>
            Save
          </button>
        </>
      }
    >
      {isCollection && (
        <SubTabs
          label="Collection settings"
          value={section}
          onChange={setSection}
          items={[
            { id: 'variables', label: 'Variables', badge: variables.length || null },
            { id: 'auth', label: 'Auth' },
          ]}
        />
      )}
      <div className={`space-y-4 p-5 ${isCollection ? 'h-[min(420px,56vh)] overflow-auto' : ''}`}>
        {section === 'variables' ? (
          <>
            <p className="text-xs leading-relaxed text-(--c-858d9b)">
              Every request in the collection can use these as <span className="font-mono">{'{{name}}'}</span>. A variable
              of the same name in the active environment wins.
            </p>
            <VariablesTable variables={variables} onChange={setVariables} />
          </>
        ) : (
          <>
            <p className="text-xs leading-relaxed text-(--c-858d9b)">
              {isCollection
                ? 'Requests and folders whose auth is set to Inherit use this.'
                : 'Requests in this folder whose auth is set to Inherit use this. Inherit takes the auth of the folder above, or of the collection.'}
            </p>
            <AuthEditor
              id="node-settings"
              auth={auth}
              onChange={setAuth}
              inheritLabel={isCollection ? undefined : 'Inherit'}
              oauth={{
                owner: target.kind === 'collection' ? `col-${target.collection.id}` : `node-${target.folder.id}`,
                // The collection's variables as edited here, then the environment's (which win).
                variables: isCollection ? { ...variablesOf({ variables }), ...outerVariables } : outerVariables,
              }}
            />
          </>
        )}
      </div>
    </Modal>
  );
}
