import { useState } from 'react';
import type { HttpCollection, HttpCollectionNode, HttpEnvironmentVariable } from '@tiger-developer-platform/contracts';

import Modal, { primaryButtonClass, secondaryButtonClass } from '../../../core/components/Modal';
import { Folder, FolderTree } from '../../../core/icons';
import { createAuth, filledVariables, NO_AUTH, variablesOf, type RequestAuth, type Variables } from '@tiger-developer-platform/http-engine/request';
import AuthEditor from './AuthEditor';
import ScriptEditor from './ScriptEditor';
import SubTabs from '../../../core/components/SubTabs';
import VariablesTable from './VariablesTable';
import { confirmDialog } from '../../../core/lib/dialogs';

type Section = 'variables' | 'auth' | 'script';

export type SettingsTarget =
  | { kind: 'collection'; collection: HttpCollection; section?: Section }
  | { kind: 'folder'; folder: HttpCollectionNode; section?: Exclude<Section, 'variables'> };

export interface SettingsChange {
  /** Collections only. */
  variables?: HttpEnvironmentVariable[];
  /** null: none (collection) or inherit (folder). */
  auth: Record<string, unknown> | null;
  /** Pre-request script ('' for none). */
  script: string;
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

/** Variables, auth and pre-request script of a collection, or auth and script of a folder. */
export default function NodeSettingsDialog({ target, onSave, onClose, variables: outerVariables }: NodeSettingsDialogProps) {
  const isCollection = target.kind === 'collection';
  const [section, setSection] = useState<Section>(target.section ?? (target.kind === 'collection' ? 'variables' : 'auth'));
  const [variables, setVariables] = useState<HttpEnvironmentVariable[]>(() =>
    target.kind === 'collection' ? target.collection.variables.map((variable) => ({ ...variable })) : [],
  );
  const [auth, setAuth] = useState<RequestAuth>(() => {
    if (target.kind === 'collection') return target.collection.auth ? createAuth(target.collection.auth) : NO_AUTH;
    return target.folder.auth ? createAuth(target.folder.auth) : INHERIT;
  });
  const [script, setScript] = useState(() => (target.kind === 'collection' ? target.collection.script : target.folder.script));
  const [initial] = useState(() => JSON.stringify({ variables, auth, script }));
  const [busy, setBusy] = useState(false);
  const dirty = JSON.stringify({ variables, auth, script }) !== initial;
  const name = target.kind === 'collection' ? target.collection.name : target.folder.name;

  const save = async () => {
    setBusy(true);
    const stored = auth.type === 'none' || auth.type === 'inherit' ? null : (auth as unknown as Record<string, unknown>);
    const done = await onSave(
      isCollection
        ? { variables: filledVariables(variables), auth: stored, script }
        : { auth: auth.type === 'inherit' ? null : (auth as unknown as Record<string, unknown>), script },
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
      subtitle={isCollection ? 'Collection variables, auth and script' : 'Folder auth and script'}
      icon={isCollection ? <FolderTree size={18} /> : <Folder size={18} />}
      onClose={close}
      widthClass="max-w-[760px]"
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
      <SubTabs<Section>
        label={isCollection ? 'Collection settings' : 'Folder settings'}
        value={section}
        onChange={setSection}
        items={[
          ...(isCollection ? [{ id: 'variables' as const, label: 'Variables', badge: variables.length || null }] : []),
          { id: 'auth', label: 'Auth' },
          { id: 'script', label: 'Script', badge: script.trim() ? '•' : null },
        ]}
      />
      {section === 'script' ? (
        <div className="h-[min(420px,56vh)]">
          <ScriptEditor
            value={script}
            onChange={setScript}
            runs={isCollection ? 'before each request in this collection' : "before each request in this folder (after the collection's script)"}
          />
        </div>
      ) : (
      <div className="h-[min(420px,56vh)] space-y-4 overflow-auto p-5">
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
      )}
    </Modal>
  );
}
