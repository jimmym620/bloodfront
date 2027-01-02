// Keeps the newest version of each open map in the browser, so that a reload or a crash loses nothing.
// It writes at most every few seconds, only after a change, and its failures never reach the editing.

import { MAP_VERSION, type MapDocument } from './map_document';
import { decodeMap, encodeMap } from './map_file';

export const AUTOSAVE_MS = 3000;

export interface Draft {
  key: string;
  /** The map's name, for the list of what can be brought back. */
  name: string;
  /** `Date.now()` of the write. */
  at: number;
  version: number;
  /** Stored as it is: copying a document is far cheaper than writing it out as a file. */
  document: MapDocument;
}

export interface DraftStorage {
  put(draft: Draft): Promise<void>;
  delete(key: string): Promise<void>;
  all(): Promise<Draft[]>;
}

const done = <T>(request: IDBRequest<T>): Promise<T> => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

/** Drafts in IndexedDB: `new IndexedDbDrafts(indexedDB)`. */
export class IndexedDbDrafts implements DraftStorage {
  private db: Promise<IDBDatabase> | null = null;

  constructor(private readonly factory: IDBFactory, private readonly name = 'bloodfront-editor') {}

  put(draft: Draft): Promise<void> {
    return this.run('readwrite', (store) => store.put(draft));
  }

  delete(key: string): Promise<void> {
    return this.run('readwrite', (store) => store.delete(key));
  }

  async all(): Promise<Draft[]> {
    let request: IDBRequest<Draft[]> | null = null;
    await this.run('readonly', (store) => (request = store.getAll() as IDBRequest<Draft[]>));
    return request!.result;
  }

  private open(): Promise<IDBDatabase> {
    this.db ??= (async () => {
      const request = this.factory.open(this.name, 1);
      request.onupgradeneeded = () => request.result.createObjectStore('drafts', { keyPath: 'key' });
      return done(request);
    })();
    // A browser that refused once (a private window, a full disk) is asked again next time
    this.db.catch(() => (this.db = null));
    return this.db;
  }

  /** Resolves once the transaction is on disk: a full store fails only then. */
  private async run(mode: IDBTransactionMode, use: (store: IDBObjectStore) => unknown): Promise<void> {
    const transaction = (await this.open()).transaction('drafts', mode);
    const finished = new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onerror = transaction.onabort = () => reject(transaction.error);
    });
    use(transaction.objectStore('drafts'));
    await finished;
  }
}

export interface AutosaveOptions {
  delayMs?: number;
  /** After a draft was written, with `Date.now()` of it. */
  onSaved?: (at: number) => void;
  onError?: (error: unknown) => void;
}

export class Autosave {
  /** The newest version of each map that is not in the store yet. */
  private readonly pending = new Map<string, MapDocument>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** Writes and deletes run one after another, so that an older one never lands after a newer one. */
  private queue: Promise<void> = Promise.resolve();

  constructor(private readonly storage: DraftStorage, private readonly options: AutosaveOptions = {}) {}

  /** Call after every change of the map that `key` stands for. */
  changed(key: string, document: MapDocument): void {
    this.pending.set(key, document);
    // Not restarted by later changes, so that steady editing is still written every few seconds
    this.timer ??= setTimeout(() => void this.flush(), this.options.delayMs ?? AUTOSAVE_MS);
  }

  /** Writes what is waiting now, e.g. when the page is hidden. Never rejects. */
  flush(): Promise<void> {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    for (const [key, document] of this.pending) {
      this.then(async () => {
        const at = Date.now();
        await this.storage.put({ key, name: document.name, at, version: MAP_VERSION, document });
        // A change made while it was being written still waits
        if (this.pending.get(key) === document) this.pending.delete(key);
        this.options.onSaved?.(at);
      });
    }
    return this.queue;
  }

  /** The map was saved to its file, or its draft is not wanted: forgets it. */
  discard(key: string): Promise<void> {
    this.pending.delete(key);
    this.then(() => this.storage.delete(key));
    return this.queue;
  }

  /** What was not saved, newest first. An unreadable store offers nothing. */
  async drafts(): Promise<Draft[]> {
    try {
      return (await this.storage.all()).sort((a, b) => b.at - a.at);
    } catch (error) {
      this.options.onError?.(error);
      return [];
    }
  }

  /** The document of a draft, checked as a file would be: it may be from another version of the editor. */
  recover(draft: Draft): MapDocument {
    if (draft.version > MAP_VERSION) throw new Error('This draft was made by a newer editor.');
    return decodeMap(encodeMap(draft.document));
  }

  private then(task: () => Promise<void>): void {
    this.queue = this.queue.then(task).catch((error) => this.options.onError?.(error));
  }
}
