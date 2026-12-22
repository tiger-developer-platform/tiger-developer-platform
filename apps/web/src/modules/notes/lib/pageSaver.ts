import type { NotePage, SaveNotePagePayload } from '@tiger-developer-platform/contracts';

type Content = Record<string, unknown>;

/** `conflict`: the page was changed elsewhere; nothing is saved until the user chooses. */
export type SaveState = 'saved' | 'pending' | 'saving' | 'error' | 'conflict';

export interface SaveStatus {
  state: SaveState;
  error: string | null;
}

export interface PageSaverOptions {
  revision: number;
  save: (payload: SaveNotePagePayload) => Promise<NotePage>;
  isConflict: (error: unknown) => boolean;
  delayMs?: number;
  retryMs?: number;
}

/**
 * Saves the changes of a page a moment after the last one, one save at a
 * time, and tries again after an error. The content is read only when it is
 * saved: reading it on every key would be slow for long pages.
 */
export class PageSaver {
  private readonly options: PageSaverOptions;
  private readonly delayMs: number;
  private readonly retryMs: number;
  private readonly listeners = new Set<() => void>();
  private currentRevision: number;
  private title: string | undefined;
  private readContent: (() => Content) | undefined;
  private onSaved: ((page: NotePage) => void) | undefined;
  private overwriting = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private running: Promise<boolean> | null = null;
  private current: SaveStatus = { state: 'saved', error: null };

  constructor(options: PageSaverOptions) {
    this.options = options;
    this.currentRevision = options.revision;
    this.delayMs = options.delayMs ?? 700;
    this.retryMs = options.retryMs ?? 5000;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  readonly status = (): SaveStatus => this.current;

  /** Called after each save (the last one can end after the page is closed). */
  setOnSaved(onSaved: (page: NotePage) => void): void {
    this.onSaved = onSaved;
  }

  get revision(): number {
    return this.currentRevision;
  }

  get dirty(): boolean {
    return this.title !== undefined || this.readContent !== undefined || this.running !== null;
  }

  private set(state: SaveState, error: string | null = null): void {
    if (this.current.state === state && this.current.error === error) return;
    this.current = { state, error };
    for (const listener of this.listeners) listener();
  }

  private schedule(delay: number): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.flush(), delay);
  }

  private changed(): void {
    if (this.current.state === 'conflict') return;
    if (!this.running) this.set('pending');
    this.schedule(this.delayMs);
  }

  changeTitle(title: string): void {
    this.title = title;
    this.changed();
  }

  changeContent(read: () => Content): void {
    this.readContent = read;
    this.changed();
  }

  /** What is not saved yet, to keep it when the window closes. */
  unsaved(): SaveNotePagePayload | null {
    if (this.title === undefined && !this.readContent) return null;
    return { title: this.title, content: this.readContent?.(), revision: this.currentRevision };
  }

  /** Saves now; false when the changes could not be saved. */
  async flush(): Promise<boolean> {
    clearTimeout(this.timer);
    if (this.running) {
      // The editor may be gone when the save going on ends: read it now.
      if (this.readContent) {
        const content = this.readContent();
        this.readContent = () => content;
      }
      await this.running;
      return this.flush();
    }
    if (this.current.state === 'conflict' && !this.overwriting) return false;
    if (this.title === undefined && !this.readContent) return true;
    this.running = this.send();
    const saved = await this.running;
    return saved && (this.title === undefined && !this.readContent ? true : this.flush());
  }

  /** Saves the content whatever the service has (it keeps what is replaced as a version). */
  overwrite(read: () => Content): Promise<boolean> {
    this.readContent = read;
    this.overwriting = true;
    return this.flush();
  }

  private async send(): Promise<boolean> {
    const { title, readContent: read, overwriting } = this;
    const content = read?.();
    this.title = undefined;
    this.readContent = undefined;
    this.overwriting = false;
    this.set('saving');
    try {
      const page = await this.options.save({ title, content, revision: content && !overwriting ? this.currentRevision : undefined });
      // A save of the title alone did not see the content: it keeps the revision this page started from.
      if (content) this.currentRevision = page.revision;
      this.running = null;
      this.set(this.title !== undefined || this.readContent ? 'pending' : 'saved');
      this.onSaved?.(page);
      return true;
    } catch (error) {
      this.running = null;
      // What failed is saved again, unless it was changed meanwhile.
      this.title ??= title;
      this.readContent ??= content ? () => content : undefined;
      if (this.options.isConflict(error)) {
        clearTimeout(this.timer);
        this.set('conflict');
      } else {
        this.overwriting ||= overwriting;
        this.set('error', error instanceof Error ? error.message : String(error));
        this.schedule(this.retryMs);
      }
      return false;
    }
  }

  /** Forgets the unsaved changes (the page is loaded again). */
  discard(): void {
    clearTimeout(this.timer);
    this.title = undefined;
    this.readContent = undefined;
    this.set('saved');
  }

  /** Stops saving later (the page is closed). */
  dispose(): void {
    clearTimeout(this.timer);
  }
}
