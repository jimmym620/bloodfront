// Applies one RTS command to the sim: the player's own (offline) or a lockstep committed one.

import type { CommittedNetCommand, NetCommand } from './net';
import type { SimClient } from './sim_client';
import { SPECTATOR_FACTION } from './wasm';

export type CommandSim = Pick<
  SimClient,
  | 'orderMove' | 'orderMoveUnits' | 'orderMoveUnitsFor'
  | 'orderStop' | 'orderStopUnits' | 'orderStopUnitsFor'
  | 'orderFacing' | 'orderFacingUnits' | 'orderFacingUnitsFor'
  | 'orderFocus' | 'orderFocusUnits' | 'orderFocusUnitsFor'
  | 'setStance' | 'setStanceUnits' | 'setStanceUnitsFor'
  | 'callSupport' | 'callSupportFor'
  | 'placeStructure' | 'placeStructureFor'
  | 'queueTrain' | 'queueTrainFor'
  | 'startResearch' | 'startResearchFor'
  | 'gameCommandFor'
>;

const parseId = (raw: string): bigint | null => {
  try {
    return BigInt(raw);
  } catch {
    return null;
  }
};

/**
 * Fire-and-forget: the sim runs these in order, before any tick requested afterwards.
 *
 * A committed command (one carrying `player`) acts only for the faction of the player the relay
 * names, whatever `faction` it claims, and only on the units it lists: the local selection differs
 * between peers.
 */
export function applyNetCommand(sim: CommandSim, cmd: NetCommand | CommittedNetCommand): void {
  const committed = 'player' in cmd;
  const faction = committed ? cmd.player : cmd.faction;
  const listed = cmd.entityIds ?? (committed ? [] : undefined);
  const ids = listed === undefined ? null : listed.map(parseId).filter((id) => id !== null);

  if ((cmd.kind === 'Move' || cmd.kind === 'AttackMove') && cmd.x !== undefined && cmd.z !== undefined) {
    const attack = cmd.kind === 'AttackMove';
    if (ids === null) void sim.orderMove(cmd.x, cmd.z, attack, cmd.yaw, cmd.level);
    else if (faction !== undefined) void sim.orderMoveUnitsFor(faction, ids, cmd.x, cmd.z, attack, cmd.yaw, cmd.level);
    else void sim.orderMoveUnits(ids, cmd.x, cmd.z, attack, cmd.yaw, cmd.level);
  } else if (cmd.kind === 'Stop') {
    if (ids === null) void sim.orderStop();
    else if (faction !== undefined) void sim.orderStopUnitsFor(faction, ids);
    else void sim.orderStopUnits(ids);
  } else if (cmd.kind === 'SetFacing' && cmd.yaw !== undefined) {
    if (ids === null) void sim.orderFacing(cmd.yaw);
    else if (faction !== undefined) void sim.orderFacingUnitsFor(faction, ids, cmd.yaw);
    else void sim.orderFacingUnits(ids, cmd.yaw);
  } else if (cmd.kind === 'FocusTarget' && cmd.target !== undefined) {
    const target = parseId(cmd.target);
    if (target === null) return;
    if (ids === null) void sim.orderFocus(target);
    else if (faction !== undefined) void sim.orderFocusUnitsFor(faction, ids, target);
    else void sim.orderFocusUnits(ids, target);
  } else if (cmd.kind === 'CallSupport' && cmd.x !== undefined && cmd.z !== undefined) {
    const asset = cmd.asset ?? 0;
    const slot = cmd.slot ?? 0;
    if (faction !== undefined) void sim.callSupportFor(faction, asset, slot, cmd.x, cmd.z);
    else void sim.callSupport(asset, slot, cmd.x, cmd.z);
  } else if (cmd.kind === 'PlaceStructure' && cmd.x !== undefined && cmd.z !== undefined) {
    const defId = Number(cmd.structureKind ?? 0);
    if (faction !== undefined) void sim.placeStructureFor(faction, defId, cmd.x, cmd.z);
    else void sim.placeStructure(defId, cmd.x, cmd.z);
  } else if (cmd.kind === 'QueueTrain') {
    const structure = Number(cmd.structureKind ?? 0);
    const recipe = Number(cmd.unitKind ?? 0);
    if (faction !== undefined) void sim.queueTrainFor(faction, structure, recipe);
    else void sim.queueTrain(structure, recipe);
  } else if (cmd.kind === 'StartResearch') {
    const tech = Number(cmd.techId ?? 0);
    if (faction !== undefined) void sim.startResearchFor(faction, tech);
    else void sim.startResearch(tech);
  } else if (cmd.kind === 'SetStance') {
    const stance = Number(cmd.stance ?? 0);
    if (ids === null) void sim.setStance(stance);
    else if (faction !== undefined) void sim.setStanceUnitsFor(faction, ids, stance);
    else void sim.setStanceUnits(ids, stance);
  } else if (cmd.kind === 'Game' && cmd.code !== undefined) {
    const arg = parseId(cmd.arg ?? '0');
    const units = ids ?? [];
    // Units that were named but cannot be read must not turn it into a command for no unit.
    if (arg === null || (units.length === 0 && listed !== undefined && listed.length > 0)) return;
    void sim.gameCommandFor(faction ?? SPECTATOR_FACTION, units, cmd.code, arg, cmd.x ?? 0, cmd.z ?? 0);
  }
}
