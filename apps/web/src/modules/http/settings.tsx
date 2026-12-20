import { Key, Network, ShieldCheck } from '../../core/icons';
import type { SettingsSection } from '../../core/workbench/types';
import CertificatesDialog from './components/CertificatesDialog';

const noop = () => undefined;

/** The HTTP client's settings pages: its connection dialogs, saved on their own. */
export const httpSettingsSections: SettingsSection[] = [
  {
    id: 'http-certificates',
    label: 'Client certificates',
    icon: <Key size={15} />,
    fill: true,
    Component: () => <CertificatesDialog initialView="client" onClose={noop} />,
  },
  {
    id: 'http-cas',
    label: 'Trusted CAs',
    icon: <ShieldCheck size={15} />,
    fill: true,
    Component: () => <CertificatesDialog initialView="ca" onClose={noop} />,
  },
  {
    id: 'http-proxy',
    label: 'Proxy',
    icon: <Network size={15} />,
    fill: true,
    Component: () => <CertificatesDialog initialView="proxy" onClose={noop} />,
  },
];
