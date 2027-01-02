import type { ProjectKind } from '@tiger-developer-platform/contracts';

import { Code, FileCode2, FileText, Image } from '../../../core/icons';
import { KINDS } from '../lib/kinds';
import { imageType, languageOf } from '../lib/languages';

export function FileIcon({ path, size = 14 }: { path: string; size?: number }) {
  const { color, load } = languageOf(path);
  const Icon = imageType(path) ? Image : load ? FileCode2 : FileText;
  return <Icon size={size} className={`shrink-0 ${color}`} />;
}

export const ProjectIcon = ({ kind, size = 14 }: { kind: ProjectKind | null; size?: number }) => <Code size={size} className={`shrink-0 ${kind ? KINDS[kind].color : 'text-(--c-858d9b)'}`} />;
