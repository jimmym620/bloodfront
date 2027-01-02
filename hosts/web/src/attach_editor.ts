// Puts the map editor on a game, next to `attachTacticalHud`. This file is all a game pays for until
// it opens the editor: the rest is loaded then.

import { type Game } from './game';
import { type DraftStorage } from './map_editor/autosave';
import { type EditorApp } from './map_editor/editor_app';
import { type EditorFiles } from './map_editor/files';
import { type MapDocument } from './map_editor/map_document';
import { type MapHost } from './map_editor/map_host';
import { type Workspace } from './map_editor/session';

/** What the editor uses of `createGame`'s game. */
export type EditorGame = Pick<
  Game,
  'canvas' | 'camera' | 'sim' | 'ground' | 'guard' | 'on' | 'paused' | 'speed' | 'setPaused' | 'setSpeed' | 'step'
  | 'sampleHeight' | 'worldToClient'
> & Partial<MapHost & Pick<Game, 'hud'>>;

export interface EditorOptions {
  /** The FX editor and the rigging tool: elements of the page that the inspector shows. */
  slots?: { fx?: HTMLElement; rigging?: HTMLElement };
  /** Elements of the page's own HUD to show over the map while playing; the editor covers the rest. */
  playHud?: readonly HTMLElement[];
  /** Told which workspace shows, and `null` when the editor closes: to start and stop the slots. */
  onWorkspace?: (workspace: Workspace | null) => void;
  /** Where map files are read and written; the browser's by default. */
  files?: EditorFiles;
  /** Where unsaved maps are kept; IndexedDB by default, `null` for nowhere. */
  drafts?: DraftStorage | null;
}

export function attachEditor(game: EditorGame, options: EditorOptions = {}) {
  let loading: Promise<EditorApp> | null = null;
  let app: EditorApp | null = null;

  const load = (): Promise<EditorApp> => {
    loading ??= import('./map_editor/editor_app').then((m) => (app = m.createEditorApp(game, options)));
    // A page that could not fetch the editor may try again
    loading.catch(() => (loading = null));
    return loading;
  };

  return {
    /**
     * Opens the editor on `map`, or without one on the running battle, which is paused. Rejects, and
     * leaves the page as it was, if the map is refused or this build cannot load maps.
     */
    async open(map?: MapDocument | string): Promise<void> {
      await (await load()).open(map);
    },
    async close(): Promise<void> {
      await app?.close();
    },
    get isOpen(): boolean {
      return app?.isOpen ?? false;
    },
    /** The editor's state; `null` before it was first opened. */
    get session(): EditorApp['session'] | null {
      return app?.session ?? null;
    },
  };
}
