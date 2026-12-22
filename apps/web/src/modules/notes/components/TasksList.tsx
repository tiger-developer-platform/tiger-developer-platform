import type { NotesTree, NoteTask } from '@tiger-developer-platform/contracts';
import { useEffect, useState } from 'react';

import { errorMessage } from '../../../core/api/client';
import { FileText, Plus, Square } from '../../../core/icons';
import { notesApi } from '../api';
import { pageTitle } from '../lib/tree';
import type { NotesActions } from './NotesPanel';

/** Adds tasks without opening a page. */
function AddTask({ onAdd }: { onAdd: (text: string) => Promise<boolean> }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);

  const add = async () => {
    const task = text.trim();
    if (!task || busy) return;
    setBusy(true);
    if (await onAdd(task)) setText('');
    setBusy(false);
  };
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void add();
      }}
      className="mx-3 mb-2 flex items-center gap-2 rounded-md border border-(--c-2b303b) bg-(--c-111318) px-2 focus-within:border-blue-500"
    >
      <input
        value={text}
        readOnly={busy}
        maxLength={2000}
        onChange={(event) => setText(event.target.value)}
        placeholder="Add a task"
        aria-label="Add a task"
        title='New tasks go to the page "Tasks"'
        className="h-7 min-w-0 flex-1 bg-transparent text-xs text-(--c-d5d8df) outline-none placeholder:text-(--c-4b5563)"
      />
      <button type="submit" disabled={!text.trim() || busy} title="Add" aria-label="Add" className="shrink-0 text-(--c-9ca3af) hover:text-white disabled:opacity-40">
        <Plus size={14} />
      </button>
    </form>
  );
}

/** Unchecked tasks of every page, by page, to add to and check off. A click on a task opens its page. */
export default function TasksList({ tree, actions }: { tree: NotesTree | null; actions: NotesActions }) {
  const [checked, setChecked] = useState<NoteTask | null>(null);
  const [tasks, setTasks] = useState<NoteTask[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The tree changes with every save, and so may the tasks.
  useEffect(() => {
    let live = true;
    notesApi.tasks().then(
      (loaded) => {
        if (!live) return;
        setTasks(loaded);
        setError(null);
      },
      (failure: unknown) => live && setError(errorMessage(failure, 'The tasks could not be loaded.')),
    );
    return () => {
      live = false;
    };
  }, [tree]);

  const check = async (task: NoteTask) => {
    if (await actions.checkTask(task, true)) setChecked(task);
  };
  const undo = async (task: NoteTask) => {
    setChecked(null);
    await actions.checkTask(task, false);
  };

  if (error) return <p className="px-4 py-6 text-center text-xs text-red-300">{error}</p>;
  if (!tasks) return null;

  const pages = [...new Set(tasks.map((task) => task.pageId))];
  return (
    <>
      <AddTask onAdd={actions.addTask} />
      {checked && (
        <div role="status" className="mx-3 mb-2 flex items-center gap-2 text-[11px] text-(--c-737d8d)">
          <span className="min-w-0 flex-1 truncate line-through">{checked.text}</span>
          <button type="button" onClick={() => void undo(checked)} className="shrink-0 underline hover:text-white">
            Undo
          </button>
        </div>
      )}
      {!tasks.length && (
        <p className="px-4 py-6 text-center text-xs leading-relaxed text-(--c-626b7a)">No open tasks. Add one above, or type &quot;[ ] &quot; in any page.</p>
      )}
      <ul aria-label="Open tasks">
        {pages.map((pageId) => {
          const items = tasks.filter((task) => task.pageId === pageId);
          const title = items[0].pageTitle;
          const open = () => actions.openId(pageId, title);
          return (
            <li key={pageId} className="mb-2">
              <button type="button" onClick={open} className="flex w-full items-center gap-2 px-3 py-1 text-left text-[11px] font-medium text-(--c-9ca3af) hover:text-white">
                <FileText size={12} className="shrink-0" />
                <span className="truncate">{pageTitle(title)}</span>
              </button>
              {items.map((task) => (
                <div key={task.index} className="flex items-start pl-5 pr-3 text-xs text-(--c-d1d5db) hover:bg-(--c-202530)">
                  <button
                    type="button"
                    role="checkbox"
                    aria-checked={false}
                    aria-label={`Done: ${task.text}`}
                    title="Mark as done"
                    onClick={() => void check(task)}
                    className="shrink-0 px-1 py-1.5 text-(--c-626b7a) hover:text-blue-400"
                  >
                    <Square size={13} />
                  </button>
                  <button type="button" onClick={open} className="min-w-0 flex-1 py-1 pl-1 text-left">
                    <span className="line-clamp-2">{task.text}</span>
                  </button>
                </div>
              ))}
            </li>
          );
        })}
      </ul>
    </>
  );
}
