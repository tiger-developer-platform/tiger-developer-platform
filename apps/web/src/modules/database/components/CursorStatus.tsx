import { useCursorPosition } from '../lib/cursorPosition';

/** Editor cursor in the status bar (updates without re-rendering the window). */
export default function CursorStatus() {
  const cursor = useCursorPosition();
  return (
    <span>
      Ln {cursor.line}, Col {cursor.column}
    </span>
  );
}
