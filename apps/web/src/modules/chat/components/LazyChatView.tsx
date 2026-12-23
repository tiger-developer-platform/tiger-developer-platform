import { lazy, Suspense, type ComponentProps } from 'react';

// The Markdown renderer and the highlighter are loaded with the first chat.
const ChatView = lazy(() => import('./ChatView'));

export default function LazyChatView(props: ComponentProps<typeof ChatView>) {
  return (
    <Suspense fallback={null}>
      <ChatView {...props} />
    </Suspense>
  );
}
