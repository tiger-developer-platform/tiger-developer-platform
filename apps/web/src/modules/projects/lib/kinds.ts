import type { ProjectKind } from '@tiger-developer-platform/contracts';

/** How a project is shown, by what it is made with. */
export const KINDS: Record<ProjectKind, { label: string; color: string }> = {
  nestjs: { label: 'NestJS', color: 'text-red-400' },
  nextjs: { label: 'Next.js', color: 'text-(--c-d5d8df)' },
  angular: { label: 'Angular', color: 'text-red-400' },
  react: { label: 'React', color: 'text-sky-400' },
  vue: { label: 'Vue', color: 'text-emerald-400' },
  node: { label: 'Node.js', color: 'text-emerald-400' },
  java: { label: 'Java', color: 'text-orange-400' },
  dotnet: { label: '.NET', color: 'text-violet-400' },
  python: { label: 'Python', color: 'text-amber-400' },
  go: { label: 'Go', color: 'text-sky-400' },
  rust: { label: 'Rust', color: 'text-orange-400' },
  php: { label: 'PHP', color: 'text-violet-400' },
};
