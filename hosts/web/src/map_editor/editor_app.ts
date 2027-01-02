// The editor on the page of a running game: the panels over it, its canvas in their middle, and the
// mouse and keys between them. Loaded on first use by `attachEditor`.

import { type EditorGame, type EditorOptions } from '../attach_editor';
import { factionHex } from '../hud';
import { IndexedDbDrafts } from './autosave';
import { DATA_FIELDS } from './checks';
import { browserFiles } from './files';
import { createLiveSession, type EditorView } from './live_session';
import { type MapDocument } from './map_document';
import { type MapHost } from './map_host';
import { marchGround } from './picking';
import { createEditorShell, type EditorShell } from './ui/shell';
import { createViewportTools } from './viewport_tools';

/** Moves `element` into `into`; calling the result puts it back where it was, styled as it was. */
function borrow(element: HTMLElement, into: HTMLElement): () => void {
  const { parentNode, nextSibling } = element;
  const style = element.getAttribute('style');
  into.appendChild(element);
  return () => {
    if (style === null) element.removeAttribute('style');
    else element.setAttribute('style', style);
    if (parentNode) parentNode.insertBefore(element, nextSibling?.parentNode === parentNode ? nextSibling : null);
    else element.remove();
  };
}

const isTyping = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));

const isLetter = (e: KeyboardEvent): boolean => /^Key[A-Z]$/.test(e.code) && !isTyping(e.target);

export function createEditorApp(game: EditorGame, options: EditorOptions) {
  if (!game.loadMap || !game.updateMap || !game.saveMap || !game.setMapHeights) {
    throw new Error('This build of the engine cannot load maps, so it cannot edit them.');
  }
  const host = game as EditorGame & MapHost;

  const marquee = document.createElement('div');
  marquee.style.cssText = 'position:fixed;display:none;border:1px solid #4cc9f0;background:rgba(76,201,240,0.14);'
    + 'box-shadow:0 0 0 1px rgba(10,16,23,0.6);pointer-events:none;z-index:1001';

  const view: EditorView = {
    rayAt: (x, y) => game.camera.screenToRay(x, y),
    groundAt: (x, y) => marchGround(game.sampleHeight, game.camera.screenToRay(x, y)),
    toPage: (x, y, z) => game.worldToClient(x, y, z),
    marquee(box) {
      marquee.style.display = box ? 'block' : 'none';
      if (box) {
        Object.assign(marquee.style, {
          left: `${box.x0}px`, top: `${box.y0}px`, width: `${box.x1 - box.x0}px`, height: `${box.y1 - box.y0}px`,
        });
      }
    },
    focus: (x, y, z) => game.camera.focusWorld(x, y, z, 45),
    reset: () => {
      const { width, depth, cellSize, originX, originZ } = session.document.terrain;
      const [w, d] = [(width - 1) * cellSize, (depth - 1) * cellSize];
      game.camera.showArea(originX + w / 2, 0, originZ + d / 2, w, d);
    },
  };

  const drafts = options.drafts === undefined
    ? (typeof indexedDB === 'undefined' ? undefined : new IndexedDbDrafts(indexedDB))
    : options.drafts ?? undefined;
  const session = createLiveSession(host, view, options.files ?? browserFiles(), {
    controls: {
      get tick() {
        return game.sim.tick;
      },
      setPaused: (paused) => game.setPaused(paused),
      setSpeed: (speed) => game.setSpeed(speed),
      step: () => game.step(),
    },
    ground: game.ground,
    factionColor: (index) => factionHex(game.hud?.factions, index),
    drafts,
  });
  const tools = createViewportTools(session);

  /** What `close` undoes; `null` while closed. */
  let mounted: (() => void) | null = null;
  let busy = false;
  let offeredDrafts = false;
  /** The battle the editor was opened on, to go on with if nothing was done to it. */
  let interrupted: { battle: Uint8Array; document: MapDocument } | null = null;

  /** `paused` and `speed` are how the game was before, to be put back. */
  const mount = (paused: boolean, speed: number): void => {
    const overlay = document.createElement('div');
    overlay.style.cssText = 'position:fixed;inset:0;z-index:1000';
    document.body.append(overlay, marquee);
    const returns: (() => void)[] = [];

    /** Lets the camera see all of the map at once, which a game's own limits may not. */
    let sized: MapDocument['terrain'] | null = null;
    const ownLimits = game.camera.setLimits({});
    const reach = (): void => {
      const { terrain } = session.document;
      if (sized && sized.width === terrain.width && sized.depth === terrain.depth && sized.cellSize === terrain.cellSize) return;
      sized = terrain;
      const span = Math.hypot(terrain.width, terrain.depth) * terrain.cellSize;
      const limits = { maxDistance: Math.max(310, span * 1.6), far: Math.max(950, span * 3), pickDistance: Math.max(600, span * 3), minDistance: 6 };
      const before = game.camera.setLimits(limits);
      Object.assign(ownLimits, { ...before, ...ownLimits });
    };
    reach();
    returns.push(() => game.camera.setLimits(ownLimits));

    // The slots leave the page for the inspector, and go back before the shell is taken down
    const slot = (element: HTMLElement | undefined): HTMLElement | undefined => {
      if (!element) return undefined;
      const holder = document.createElement('div');
      returns.push(borrow(element, holder));
      return holder;
    };
    const shell: EditorShell = createEditorShell(
      overlay, session, { fx: slot(options.slots?.fx), rigging: slot(options.slots?.rigging) }, DATA_FIELDS,
      { onClose: () => void app.close().catch((error) => console.warn('[editor] closing', error)) },
    );
    const { viewport } = shell;
    returns.push(borrow(game.canvas, viewport));
    // The page's own styles place it for the page; here it fills the viewport
    game.canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block;touch-action:none';

    let playReturns: (() => void)[] = [];
    let shownWorkspace: string | null = null;
    const follow = (): void => {
      const playing = session.play !== 'editing';
      if (playing && !playReturns.length) playReturns = (options.playHud ?? []).map((element) => borrow(element, viewport));
      if (!playing && playReturns.length) {
        for (const giveBack of playReturns.reverse()) giveBack();
        playReturns = [];
      }
      if (session.workspace !== shownWorkspace) {
        shownWorkspace = session.workspace;
        options.onWorkspace?.(session.workspace);
      }
    };
    follow();
    const unsubscribe = session.subscribe((changes) => {
      if (session.play !== 'editing' || session.document !== interrupted?.document) interrupted = null;
      if (changes.has('play') || changes.has('workspace')) follow();
      if (changes.has('document')) reach();
    });

    const editing = (): boolean => session.play === 'editing';
    const onPointerDown = (e: PointerEvent): void => {
      // The middle button and Alt+left stay the camera's
      if (!editing() || e.button === 1 || (e.button === 0 && e.altKey)) return;
      e.stopPropagation();
      e.preventDefault();
      // Taking the press away also takes away the focus change, which is what commits a field
      (document.activeElement as HTMLElement | null)?.blur?.();
      // A right drag turns the camera, for hands without a middle button
      if (e.button === 2) return game.camera.startDrag(e.shiftKey ? 'pan' : 'orbit', e);
      if (e.button !== 0) return;
      viewport.setPointerCapture(e.pointerId);
      tools.pointerDown(e);
    };
    const onPointerMove = (e: PointerEvent): void => {
      if (editing() && session.workspace === 'map') tools.pointerMove(e);
    };
    const onPointerUp = (e: PointerEvent): void => {
      if (!editing() || e.button === 1 || e.button === 2) return;
      e.stopPropagation();
      tools.pointerUp(e);
    };
    const onLost = (): void => tools.end();
    const onLeave = (): void => tools.leave();
    const onWheel = (e: WheelEvent): void => {
      if (e.ctrlKey || e.altKey || !tools.wheel(e.deltaY)) return;
      e.preventDefault();
      e.stopPropagation();
    };
    viewport.addEventListener('pointerdown', onPointerDown, true);
    viewport.addEventListener('pointermove', onPointerMove, true);
    viewport.addEventListener('pointerup', onPointerUp, true);
    viewport.addEventListener('pointercancel', onLost);
    viewport.addEventListener('lostpointercapture', onLost);
    viewport.addEventListener('pointerleave', onLeave);
    viewport.addEventListener('wheel', onWheel, { capture: true, passive: false });

    const onKeyDown = (e: KeyboardEvent): void => {
      const dialog = overlay.querySelector('.bfe-dialog-backdrop');
      if (e.key === 'F5' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        // Here, before the game's own shortcuts see it
        e.preventDefault();
        e.stopImmediatePropagation();
        if (dialog) return;
        const done = e.shiftKey ? session.stop() : session.start();
        done.catch((error) => shell.dialogs.open({
          title: e.shiftKey ? 'Could not stop playtest' : 'Cannot play map',
          body: (error as Error).message,
          buttons: [{ label: 'Close', variant: 'primary', onClick: () => shell.dialogs.close() }],
        }));
        return;
      }
      if (e.key === 'Escape' && !dialog && !isTyping(e.target) && editing() && tools.escape()) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
      // While the camera is held, letters fly it as in the game and choose no tool
      if (isLetter(e) && editing() && game.camera.isDragging()) {
        e.stopImmediatePropagation();
        game.camera.onKeyDown(e);
      }
    };
    // Letters choose tools, and the arrows pan. macOS sends no key-up while Cmd is held, which would
    // leave the camera panning after Cmd+D
    const { ignoreKey } = game.camera;
    game.camera.ignoreKey = (e) => e.metaKey || e.ctrlKey || (isLetter(e) && editing() && !game.camera.isDragging());
    returns.push(() => (game.camera.ignoreKey = ignoreKey));
    const onHidden = (): void => void session.flushDraft();
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('blur', onLost);
    window.addEventListener('pagehide', onHidden);

    const unhook = game.on({
      onDraw: ({ shapes }) => {
        tools.update();
        tools.draw(shapes);
      },
      onPacket: () => session.notifyTick(),
      // The shortcuts of the engine and the game would pause, reset or load a save. In Play they are
      // the game's again, except for those of the editor's own bar.
      onKeyDown: (e) => editing() || e.metaKey || e.ctrlKey || e.code === 'Space' || e.code === 'Period',
      pointerBlocked: editing,
    }, { first: true });

    mounted = () => {
      tools.end();
      unhook();
      unsubscribe();
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('blur', onLost);
      window.removeEventListener('pagehide', onHidden);
      for (const giveBack of playReturns.reverse()) giveBack();
      for (const giveBack of returns.reverse()) giveBack();
      shell.destroy();
      overlay.remove();
      marquee.remove();
      options.onWorkspace?.(null);
      game.setSpeed(speed);
      game.setPaused(paused);
    };

    if (!offeredDrafts) {
      offeredDrafts = true;
      void offerDrafts(shell);
    }
  };

  /** Offers the newest map that was not saved before the page was last left. */
  const offerDrafts = async (shell: EditorShell): Promise<void> => {
    const [draft] = await session.drafts();
    if (!draft) return;
    const fail = (error: unknown): void => shell.dialogs.open({
      title: 'Could not recover the map',
      body: (error as Error).message,
      buttons: [{ label: 'Close', variant: 'primary', onClick: () => shell.dialogs.close() }],
    });
    shell.dialogs.open({
      title: 'Recover unsaved map?',
      body: `"${draft.name}" was not saved. Autosaved ${new Date(draft.at).toLocaleString()}.`,
      buttons: [
        { label: 'Later', onClick: () => shell.dialogs.close() },
        {
          label: 'Discard draft',
          variant: 'danger',
          onClick: () => {
            shell.dialogs.close();
            void session.discardDraft(draft);
          },
        },
        {
          label: 'Recover',
          variant: 'primary',
          onClick: () => {
            shell.dialogs.close();
            session.recoverDraft(draft).catch(fail);
          },
        },
      ],
    });
  };

  const app = {
    session,
    get isOpen(): boolean {
      return mounted !== null;
    },
    /** Opens on `map`, or on what was being edited, or on the battle as it runs. */
    async open(map?: MapDocument | string): Promise<void> {
      if (busy) return;
      if (mounted) {
        if (map !== undefined) await session.openMap(map);
        return;
      }
      if (!game.guard.allow('THE MAP EDITOR')) return;
      busy = true;
      const { paused, speed } = game;
      try {
        game.setPaused(true);
        if (map !== undefined) await session.openMap(map);
        // Work that was not saved stays, and is shown in the battle again
        else if (session.save.dirty) await session.reload();
        else {
          const battle = await game.sim.saveSnapshot();
          await session.openBattle();
          interrupted = battle && { battle: battle.bytes, document: session.document };
        }
        mount(paused, speed);
      } catch (error) {
        game.setPaused(paused);
        throw error;
      } finally {
        busy = false;
      }
    },
    async close(): Promise<void> {
      if (!mounted || busy) return;
      busy = true;
      try {
        if (session.play !== 'editing') await session.stop();
        await session.flushDraft();
        if (interrupted) await game.sim.loadSnapshot(interrupted.battle);
      } finally {
        interrupted = null;
        const unmount = mounted;
        mounted = null;
        busy = false;
        unmount?.();
      }
    },
  };
  return app;
}

export type EditorApp = ReturnType<typeof createEditorApp>;
