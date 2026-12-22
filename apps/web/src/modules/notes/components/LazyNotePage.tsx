import { lazy, Suspense, type ComponentProps } from 'react';

// The editor is large and most sessions start in another tool.
const NotePageView = lazy(() => import('./NotePageView'));

export default function LazyNotePage(props: ComponentProps<typeof NotePageView>) {
  return (
    <Suspense fallback={null}>
      <NotePageView {...props} />
    </Suspense>
  );
}
