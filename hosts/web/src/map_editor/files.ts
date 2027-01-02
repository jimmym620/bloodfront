// Map files on the user's machine: the File System Access API where the browser has it, else a file
// input and a download. Behind an interface, so that the session needs no browser.

export interface FileRef {
  name: string;
  /** What the browser writes back to; absent where it can only download. */
  handle?: unknown;
}

export interface EditorFiles {
  /** Asks for a file; `null` when the user backed out. */
  open(): Promise<{ text: string; ref: FileRef } | null>;
  /**
   * Writes `text` to `ref`, or with `null` asks where (offering `suggested`). Answers what it wrote
   * to, or `null` when the user backed out.
   */
  save(text: string, ref: FileRef | null, suggested: string): Promise<FileRef | null>;
}

interface Writable {
  write(text: string): Promise<void>;
  close(): Promise<void>;
}
interface Handle {
  name: string;
  getFile(): Promise<{ text(): Promise<string> }>;
  createWritable(): Promise<Writable>;
}
interface Pickers {
  showOpenFilePicker?: (options: object) => Promise<Handle[]>;
  showSaveFilePicker?: (options: object) => Promise<Handle>;
}

const TYPES = [{ description: 'Bloodfront map', accept: { 'application/json': ['.json'] } }];

/** `null` for the user closing a picker; anything else is a real failure. */
async function unlessAborted<T>(run: () => Promise<T>): Promise<T | null> {
  try {
    return await run();
  } catch (error) {
    if ((error as Error).name === 'AbortError') return null;
    throw error;
  }
}

export function browserFiles(page: Window & typeof globalThis = window): EditorFiles {
  const pickers = page as unknown as Pickers;

  const pickWithInput = (): Promise<File | null> => new Promise((resolve) => {
    const input = page.document.createElement('input');
    input.type = 'file';
    input.accept = '.json,application/json';
    input.addEventListener('change', () => resolve(input.files?.[0] ?? null));
    input.addEventListener('cancel', () => resolve(null));
    input.click();
  });

  return {
    async open() {
      if (pickers.showOpenFilePicker) {
        const handles = await unlessAborted(() => pickers.showOpenFilePicker!({ types: TYPES }));
        const handle = handles?.[0];
        return handle ? { text: await (await handle.getFile()).text(), ref: { name: handle.name, handle } } : null;
      }
      const file = await pickWithInput();
      return file ? { text: await file.text(), ref: { name: file.name } } : null;
    },

    async save(text, ref, suggested) {
      if (pickers.showSaveFilePicker) {
        const handle = (ref?.handle as Handle | undefined)
          ?? await unlessAborted(() => pickers.showSaveFilePicker!({ types: TYPES, suggestedName: suggested }));
        if (!handle) return null;
        const writable = await handle.createWritable();
        await writable.write(text);
        await writable.close();
        return { name: handle.name, handle };
      }
      const name = ref?.name ?? suggested;
      const url = page.URL.createObjectURL(new page.Blob([text], { type: 'application/json' }));
      const link = page.document.createElement('a');
      link.href = url;
      link.download = name;
      page.document.body.appendChild(link);
      link.click();
      link.remove();
      page.setTimeout(() => page.URL.revokeObjectURL(url), 1000);
      return { name };
    },
  };
}
