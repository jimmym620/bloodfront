// The one rule of a lockstep match: nothing changes the shared battle except a committed turn.
// `SimClient` enforces it for every sim call, and UI actions ask the same guard before acting.

import type { SimMethod } from './sim_worker';

/**
 * Sim calls that change the ground battle, with the name the player knows them by. Selection,
 * camera-side faction choice, readbacks and the galaxy map stay local: the ground battle never
 * reads them.
 */
export const SHARED_STATE_CALLS: Partial<Record<SimMethod, string>> = {
  reset: 'RESET',
  loadSnapshot: 'LOADING A SNAPSHOT',
  loadMap: 'LOADING A MAP',
  setHeights: 'THE MAP EDITOR',
  setCosts: 'THE MAP EDITOR',
  setFogOfWar: 'THE FOG TOGGLE',
  setParam: 'LIVE PARAMETER OVERRIDES',
  sculptTerrain: 'THE MAP EDITOR',
  addObstacle: 'THE MAP EDITOR',
  spawnUnit: 'THE MAP EDITOR',
  spawnStressWave: 'THE STRESS TEST',
  spaceStep: 'THE SPACE THEATER',
  spaceOrderMove: 'THE SPACE THEATER',
  spaceOrderAttack: 'THE SPACE THEATER',
  orderMove: 'DIRECT ORDERS',
  orderFocus: 'DIRECT ORDERS',
  orderFacing: 'DIRECT ORDERS',
  orderStop: 'DIRECT ORDERS',
  orderContext: 'DIRECT ORDERS',
  orderMoveUnits: 'DIRECT ORDERS',
  orderFocusUnits: 'DIRECT ORDERS',
  orderFacingUnits: 'DIRECT ORDERS',
  orderStopUnits: 'DIRECT ORDERS',
  setStance: 'DIRECT ORDERS',
  setStanceUnits: 'DIRECT ORDERS',
  orderMoveUnitsFor: 'DIRECT ORDERS',
  orderFocusUnitsFor: 'DIRECT ORDERS',
  orderFacingUnitsFor: 'DIRECT ORDERS',
  orderStopUnitsFor: 'DIRECT ORDERS',
  setStanceUnitsFor: 'DIRECT ORDERS',
  callSupport: 'DIRECT ORDERS',
  callSupportFor: 'DIRECT ORDERS',
  placeStructure: 'DIRECT ORDERS',
  placeStructureFor: 'DIRECT ORDERS',
  queueTrain: 'DIRECT ORDERS',
  queueTrainFor: 'DIRECT ORDERS',
  startResearch: 'DIRECT ORDERS',
  startResearchFor: 'DIRECT ORDERS',
  gameCommandFor: 'DIRECT ORDERS',
  callExport: 'CHANGING THE BATTLE FROM GAME CODE',
};

export class MatchGuard {
  /** True for the whole of a lockstep session, connected or not. */
  public locked = false;
  private committing = 0;

  constructor(private readonly onBlocked: (what: string) => void = () => {}) {}

  /** Whether the shared battle may change now. */
  public get open(): boolean {
    return !this.locked || this.committing > 0;
  }

  /** `open`, telling the player that `what` was refused when it is not. */
  public allow(what: string): boolean {
    if (this.open) return true;
    this.onBlocked(what);
    return false;
  }

  /**
   * Runs the lockstep layer's own changes (committed turns, join and resync). Only calls issued
   * before `fn` returns are let through, not ones after an `await` inside it.
   */
  public commit<T>(fn: () => T): T {
    this.committing++;
    try {
      return fn();
    } finally {
      this.committing--;
    }
  }
}
