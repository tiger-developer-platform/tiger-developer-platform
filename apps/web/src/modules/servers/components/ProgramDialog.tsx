import type { ManagedServer, ServerProduct } from '@tiger-developer-platform/contracts';
import { useState } from 'react';

import { errorMessage } from '../../../core/api/client';
import Modal, { primaryButtonClass, secondaryButtonClass } from '../../../core/components/Modal';
import { Server } from '../../../core/icons';
import { serversApi } from '../api';
import { sourceOf, type ProgramChoice } from '../lib/program';
import ProgramFields from './ProgramFields';

interface ProgramDialogProps {
  server: ManagedServer;
  product: ServerProduct;
  onChanged: () => void;
  onClose: () => void;
}

/** Gives a server another program: most often one that is on this computer, when the download is blocked. */
export default function ProgramDialog({ server, product, onChanged, onClose }: ProgramDialogProps) {
  const [choice, setChoice] = useState<ProgramChoice>({ source: 'home', version: server.version, archive: '', home: server.home ?? '' });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await serversApi.changeProgram(server.id, sourceOf(choice));
      onChanged();
    } catch (failure) {
      setError(errorMessage(failure, 'The program could not be changed.'));
      setBusy(false);
    }
  };

  return (
    <Modal
      title="Change Program"
      subtitle={`${server.name} · ${product.name} ${server.version}`}
      icon={<Server size={18} />}
      widthClass="max-w-[560px]"
      onClose={onClose}
      footer={
        <>
          {error && <p role="alert" className="mr-auto min-w-0 whitespace-pre-wrap break-words text-left text-xs text-red-300">{error}</p>}
          <button type="button" onClick={onClose} className={secondaryButtonClass}>Cancel</button>
          <button type="submit" form="server-program" disabled={busy} className={`${primaryButtonClass} whitespace-nowrap`}>{server.state === 'running' ? 'Change and Restart' : 'Change and Start'}</button>
        </>
      }
    >
      <form
        id="server-program"
        className="space-y-4 p-5"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <ProgramFields product={product} value={choice} onChange={setChoice} />
        <p className="text-[11px] leading-4 text-(--c-737d8d)">The settings and the data of the server stay. If it has data already, choose the same version or a newer one: an older one may not be able to read it{product.dataNote ? `. ${product.dataNote}` : '.'}</p>
      </form>
    </Modal>
  );
}
