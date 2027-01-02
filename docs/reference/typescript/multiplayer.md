<!-- Written by scripts/gen-reference.ts from the source. Do not edit. -->

# Multiplayer

From `import ... from 'bloodfront'`. [All subjects](../README.md).

[`CommandSim`](#commandsim) · [`CommittedNetCommand`](#committednetcommand) · [`LockstepClient`](#lockstepclient) · [`NetCommand`](#netcommand) · [`applyNetCommand`](#applynetcommand) · [`base64ToBytes`](#base64tobytes) · [`bytesToBase64`](#bytestobase64)

## CommandSim

```ts
type CommandSim = Pick<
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
```

## CommittedNetCommand

```ts
type CommittedNetCommand = NetCommand & { player: number };
```

## LockstepClient

```ts
class LockstepClient {
  player: number;
  connected: boolean;
  currentTurn: number;
  constructor(
    url: string,
    room: string,
    seed: number,
    handlers: LockstepHandlers,
    options: LockstepOptions = {},
  );
  /**
   * Reconnects when a retry is due. Driven by the caller's clock rather than a timer, which a
   * hidden page would throttle.
   */
  poll(): void;
  static maybeConnect(seed: number, handlers: LockstepHandlers): LockstepClient | null;
  queueCommand(cmd: NetCommand): void;
  submitTurn(turn: number, stateHash: string): void;
  /** Requests a mid-match binary snapshot from the host/authoritative peer for catch-up. */
  requestSnapshot(): void;
  /** Sends a base64-encoded binary battle snapshot to a late-joining or desynced peer. */
  sendSnapshot(
    targetPlayer: number,
    turn: number,
    stateHash: string,
    snapshotBase64: string,
  ): void;
  /** Returns true when at least one synchronized `turn_commit` is buffered and ready to execute. */
  readyForNextTurn(): boolean;
  /** Peeks at the next buffered committed turn without removing it from the queue. */
  pendingCommittedTurn(): CommittedTurn | null;
  /** Consumes and returns the next buffered committed turn in strict FIFO turn order. */
  consumeTurn(): CommittedTurn | null;
  getStats(): LockstepStats;
  destroy(): void;
}
```

Connection to a lockstep relay. `createGame({ lockstep })` uses one for you.

## NetCommand

```ts
interface NetCommand {
  kind: NetCommandKind;
  entityIds?: string[];
  faction?: number;
  x?: number;
  z?: number;
  yaw?: number;
  /** For `Move` and `AttackMove`: the bridge or tunnel meant (see `MapLayers.decks`), or the ground if left out. */
  level?: number;
  asset?: number;
  slot?: number;
  target?: string;
  structureKind?: number | string;
  unitKind?: number | string;
  techId?: number | string;
  stance?: number | string;
  /** For `Game`: the game's own command number. Its units are `entityIds`; without any, it is for no unit. */
  code?: number;
  /** For `Game`: a whole number of the game's choosing, such as a unit handle. */
  arg?: string;
}
```

An order as `game.dispatch` takes it. `kind` says which other fields count.

## applyNetCommand

```ts
function applyNetCommand(sim: CommandSim, cmd: NetCommand | CommittedNetCommand): void
```

Fire-and-forget: the sim runs these in order, before any tick requested afterwards.

A committed command (one carrying `player`) acts only for the faction of the player the relay
names, whatever `faction` it claims, and only on the units it lists: the local selection differs
between peers.

## base64ToBytes

```ts
function base64ToBytes(b64: string): Uint8Array
```

The bytes `bytesToBase64` wrote.

## bytesToBase64

```ts
function bytesToBase64(bytes: Uint8Array): string
```

Bytes as text, for a save in `localStorage` or a message.
