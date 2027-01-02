// @ts-ignore -- bun:test is provided by the Bun test runner at runtime
import { describe, expect, test } from 'bun:test';
import { Autosave, type Draft, type DraftStorage, IndexedDbDrafts } from './autosave';
import { setWater } from './edits';
import { testMap } from './test_map';

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Drafts kept as copies, as a database keeps them; `full` makes writes fail. */
class Memory implements DraftStorage {
  readonly drafts = new Map<string, Draft>();
  writes = 0;
  full = false;
  slow = 0;

  async put(draft: Draft): Promise<void> {
    await sleep(this.slow);
    if (this.full) throw new Error('QuotaExceededError');
    this.writes++;
    this.drafts.set(draft.key, structuredClone(draft));
  }

  async delete(key: string): Promise<void> {
    this.drafts.delete(key);
  }

  async all(): Promise<Draft[]> {
    if (this.full) throw new Error('blocked');
    return [...this.drafts.values()].map((d) => structuredClone(d));
  }
}

const doc = testMap();

describe('autosave', () => {
  test('writes the newest version once after a few changes, and nothing without one', async () => {
    const store = new Memory();
    const saved: number[] = [];
    const autosave = new Autosave(store, { delayMs: 20, onSaved: (at) => saved.push(at) });
    await sleep(40);
    expect(store.writes).toBe(0);
    for (let i = 1; i <= 5; i++) autosave.changed('a', setWater(doc, i));
    expect(store.writes).toBe(0);
    await sleep(60);
    expect(store.writes).toBe(1);
    expect(store.drafts.get('a')!.document.water).toBe(5);
    expect(saved).toHaveLength(1);
    await sleep(40);
    expect(store.writes).toBe(1);
  });

  test('is not put off for ever by steady editing', async () => {
    const store = new Memory();
    const autosave = new Autosave(store, { delayMs: 30 });
    for (let i = 0; i < 12; i++) {
      autosave.changed('a', setWater(doc, i));
      await sleep(10);
    }
    expect(store.writes).toBeGreaterThanOrEqual(2);
    await autosave.flush();
  });

  test('offers what was not saved after a reload, and forgets what was', async () => {
    const store = new Memory();
    const first = new Autosave(store);
    first.changed('a', doc);
    first.changed('b', setWater(doc, 3));
    await first.flush();
    await first.discard('a');

    const reloaded = new Autosave(store);
    const drafts = await reloaded.drafts();
    expect(drafts.map((d) => d.key)).toEqual(['b']);
    expect(drafts[0]!.name).toBe(doc.name);
    expect(reloaded.recover(drafts[0]!)).toEqual(setWater(doc, 3));
    expect(() => reloaded.recover({ ...drafts[0]!, version: 99 })).toThrow('newer');
    expect(() => reloaded.recover({ ...drafts[0]!, document: { ...doc, water: NaN } })).not.toThrow();
    expect(() => reloaded.recover({ ...drafts[0]!, document: { ...doc, name: 4 as never } })).toThrow('map.name');
  });

  test('a save to the file during a write leaves no draft behind', async () => {
    const store = new Memory();
    store.slow = 20;
    const autosave = new Autosave(store);
    autosave.changed('a', doc);
    void autosave.flush();
    await autosave.discard('a');
    expect(store.drafts.size).toBe(0);
  });

  test('a full or broken store loses and blocks nothing', async () => {
    const store = new Memory();
    const errors: unknown[] = [];
    const autosave = new Autosave(store, { onError: (e) => errors.push(e) });
    store.full = true;
    autosave.changed('a', doc);
    await autosave.flush();
    expect(errors).toHaveLength(1);
    expect(await autosave.drafts()).toEqual([]);
    store.full = false;
    await autosave.flush();
    expect(store.drafts.get('a')!.document).toEqual(doc);
  });

  test('a change made while writing is written next', async () => {
    const store = new Memory();
    store.slow = 20;
    const autosave = new Autosave(store);
    autosave.changed('a', doc);
    const writing = autosave.flush();
    await sleep(5);
    autosave.changed('a', setWater(doc, 9));
    await writing;
    await autosave.flush();
    expect(store.drafts.get('a')!.document.water).toBe(9);
  });
});

/** As much of IndexedDB as the store uses, with events that come later as real ones do. */
function fakeIndexedDb(): { factory: IDBFactory; refuse: { open: boolean; commit: boolean } } {
  const rows = new Map<string, unknown>();
  const refuse = { open: false, commit: false };
  const request = (result: unknown): any => ({ result });
  const db = {
    createObjectStore: () => {},
    transaction: () => {
      const transaction: any = { error: new Error('QuotaExceededError') };
      transaction.objectStore = () => ({
        put: (value: any) => {
          queueMicrotask(() => {
            if (!refuse.commit) rows.set(value.key, structuredClone(value));
          });
          return request(value.key);
        },
        delete: (key: string) => (rows.delete(key), request(undefined)),
        getAll: () => request([...rows.values()]),
      });
      setTimeout(() => (refuse.commit ? transaction.onabort() : transaction.oncomplete()), 1);
      return transaction;
    },
  };
  const factory = {
    open: () => {
      const opening: any = { result: db, error: new Error('refused') };
      setTimeout(() => {
        if (refuse.open) return opening.onerror();
        opening.onupgradeneeded();
        opening.onsuccess();
      }, 1);
      return opening;
    },
  };
  return { factory: factory as unknown as IDBFactory, refuse };
}

describe('drafts in IndexedDB', () => {
  test('are written, listed and deleted, and a refusal is an error that passes', async () => {
    const { factory, refuse } = fakeIndexedDb();
    const store = new IndexedDbDrafts(factory);
    const draft: Draft = { key: 'a', name: 'A', at: 1, version: 1, document: doc };
    refuse.open = true;
    await expect(store.put(draft)).rejects.toThrow('refused');
    refuse.open = false;
    await store.put(draft);
    expect(await store.all()).toEqual([draft]);
    refuse.commit = true;
    await expect(store.put({ ...draft, key: 'b' })).rejects.toThrow('Quota');
    refuse.commit = false;
    await store.delete('a');
    expect(await store.all()).toEqual([]);
  });
});
