<!-- Written by scripts/gen-reference.ts from the source. Do not edit. -->

# `bfcore`

Vectors, matrices, boxes, seeded random numbers, hashing, entity ids, state machines, behaviour trees, events and triggers. Source: [`engine/core`](../../../engine/core). [All packages](../README.md).

## Types

### Aabb

```blood
pub struct Aabb {
    pub min: Vec3
    pub max: Vec3
}
```

Axis-aligned box in world space.

#### Aabb.contains

```blood
pub fn bfcore.Aabb.contains(b: Aabb, p: Vec3) -> bool
```

#### Aabb.segment_hit

```blood
pub fn bfcore.Aabb.segment_hit(b: Aabb, from: Vec3, to: Vec3) -> Option<f32>
```

Where the segment `a -> b` first touches the box, as a fraction in `[0, 1]` of the way along.

### Blackboard

```blood
pub struct Blackboard {
    // and fields of its own
}
```

One agent's memory for one tree, plus values the caller stores by key.

#### Blackboard.get

```blood
pub fn bfcore.Blackboard.get(bb: Blackboard, key: u32) -> Option<u64>
```

#### Blackboard.hash

```blood
pub fn bfcore.Blackboard.hash(bb: Blackboard, seed: u64) -> u64
```

Folds the agent's tree progress, cooldowns and stored values into `seed`.

#### Blackboard.new

```blood
pub fn bfcore.Blackboard.new() -> Blackboard
```

#### Blackboard.set

```blood
pub fn bfcore.Blackboard.set(mut bb: Blackboard, key: u32, value: u64)
```

### BtNode

```blood
pub enum BtNode {
    /// Runs children in order until one does not fail.
    Selector { children: Vec<u32> }
    /// Runs children in order until one does not succeed.
    Sequence { children: Vec<u32> }
    /// Swaps success and failure.
    Inverter { child: u32 }
    /// Fails for `ticks` ticks after its child finishes.
    Cooldown { child: u32, ticks: u32 }
    /// Asks the caller to run action `action_id`.
    Leaf { action_id: u32 }
}
```

One behavior tree node. Children are indices returned by `BtTree.add`.

### BtStatus

```blood
pub enum BtStatus { Running, Success, Failure }
```

### BtTree

```blood
pub struct BtTree {
    // and fields of its own
}
```

An immutable tree many agents can share: everything an agent remembers is in its `Blackboard`.

#### BtTree.add

```blood
pub fn bfcore.BtTree.add(mut t: BtTree, move node: BtNode) -> u32
```

Adds a node and returns its index. Children go in before their parent, and the last node
added is the root. A reference to a node not added yet always evaluates to `Failure`.

#### BtTree.new

```blood
pub fn bfcore.BtTree.new() -> BtTree
```

#### BtTree.tick

```blood
pub fn bfcore.BtTree.tick(
    t: BtTree,
    tick: u64,
    mut bb: Blackboard,
    eval_leaf: u32 -> BtStatus,
) -> BtStatus
```

Runs the tree once for the agent `bb` belongs to. `eval_leaf` performs an action by id and
says how it went. A running selector or sequence resumes at the child that was running.
An empty tree fails.

### EntityId

```blood
pub struct EntityId {
    pub index: u32
    pub generation: u32
}
```

Generational entity handle: a slot index plus the generation that slot had when the entity
was created. A handle to a removed entity never matches the slot's next occupant.

#### EntityId.from_raw

```blood
pub fn bfcore.EntityId.from_raw(raw: u64) -> EntityId
```

#### EntityId.is_none

```blood
pub fn bfcore.EntityId.is_none(id: EntityId) -> bool
```

#### EntityId.none

```blood
pub fn bfcore.EntityId.none() -> EntityId
```

A handle that never names a live entity.

#### EntityId.raw

```blood
pub fn bfcore.EntityId.raw(id: EntityId) -> u64
```

Packs the handle into one integer: generation in the high 32 bits.

### EventBus

```blood
pub struct EventBus {
    // and fields of its own
}
```

Named topics, each with a queue of signals kept in the order they were emitted.

#### EventBus.clear

```blood
pub fn bfcore.EventBus.clear(mut bus: EventBus)
```

Drops every queued signal. Topics stay.

#### EventBus.drain

```blood
pub fn bfcore.EventBus.drain(mut bus: EventBus, topic: TopicId) -> Vec<SignalPayload>
```

Takes every queued signal of one topic, oldest first.

#### EventBus.emit

```blood
pub fn bfcore.EventBus.emit(mut bus: EventBus, topic: TopicId, payload: SignalPayload) -> bool
```

Queues a signal. Returns false when the topic does not exist.

#### EventBus.hash

```blood
pub fn bfcore.EventBus.hash(bus: EventBus, seed: u64) -> u64
```

Folds every queue into `seed`.

#### EventBus.new

```blood
pub fn bfcore.EventBus.new() -> EventBus
```

#### EventBus.pending_count

```blood
pub fn bfcore.EventBus.pending_count(bus: EventBus, topic: TopicId) -> u64
```

#### EventBus.topic

```blood
pub fn bfcore.EventBus.topic(mut bus: EventBus, name: str) -> TopicId
```

The topic called `name`, created on first use. Ids follow creation order.

### Mat4

```blood
pub struct Mat4 {
    pub m: [f32; 16]
}
```

Column-major 4x4 matrix (`m[col * 4 + row]`), matching WGSL `mat4x4<f32>`.

#### Mat4.identity

```blood
pub fn bfcore.Mat4.identity() -> Mat4
```

#### Mat4.inverse

```blood
pub fn bfcore.Mat4.inverse(mat: Mat4) -> Option<Mat4>
```

Inverse of a general 4x4 matrix, or `.None` when singular.

#### Mat4.look_at

```blood
pub fn bfcore.Mat4.look_at(eye: Vec3, target: Vec3, up: Vec3) -> Mat4
```

Right-handed view matrix looking from `eye` toward `target` with `up`.

#### Mat4.mul

```blood
pub fn bfcore.Mat4.mul(a: Mat4, b: Mat4) -> Mat4
```

#### Mat4.perspective_zo

```blood
pub fn bfcore.Mat4.perspective_zo(fov_y: f32, aspect: f32, near: f32, far: f32) -> Mat4
```

Right-handed perspective projection mapped to WebGPU NDC Z in `[0, 1]`.

#### Mat4.scale

```blood
pub fn bfcore.Mat4.scale(s: Vec3) -> Mat4
```

#### Mat4.transform_point

```blood
pub fn bfcore.Mat4.transform_point(mat: Mat4, p: Vec3) -> Vec3
```

Transforms a 3D point `(p, 1)` and performs perspective division when `w != 0`.

#### Mat4.transform_vec

```blood
pub fn bfcore.Mat4.transform_vec(mat: Mat4, v: Vec3) -> Vec3
```

Transforms a 3D direction `(v, 0)` (no translation).

#### Mat4.translation

```blood
pub fn bfcore.Mat4.translation(t: Vec3) -> Mat4
```

### NodeId

```blood
pub struct NodeId { pub entity: EntityId }
```

Generational handle of a scene node; a destroyed node's handle never matches a later one.

### Prefab

```blood
pub struct Prefab {
    // and fields of its own
}
```

A reusable copy of a node and everything under it, independent of the graph it came from.

#### Prefab.node_count

```blood
pub fn bfcore.Prefab.node_count(p: Prefab) -> u64
```

### Quat

```blood
pub struct Quat {
    pub x: f32
    pub y: f32
    pub z: f32
    pub w: f32
}
```

Unit quaternion `(x, y, z, w)` representing a 3D rotation.

#### Quat.conjugate

```blood
pub fn bfcore.Quat.conjugate(q: Quat) -> Quat
```

#### Quat.dot

```blood
pub fn bfcore.Quat.dot(a: Quat, b: Quat) -> f32
```

#### Quat.from_axis_angle

```blood
pub fn bfcore.Quat.from_axis_angle(axis: Vec3, angle: f32) -> Quat
```

Rotation by `angle` radians about unit axis `axis`.

#### Quat.from_yaw

```blood
pub fn bfcore.Quat.from_yaw(yaw: f32) -> Quat
```

Rotation about +Y matching `bfcore.forward(yaw)`: yaw 0 faces +Z, positive yaw turns +X.

#### Quat.identity

```blood
pub fn bfcore.Quat.identity() -> Quat
```

#### Quat.mul

```blood
pub fn bfcore.Quat.mul(a: Quat, b: Quat) -> Quat
```

#### Quat.norm_sq

```blood
pub fn bfcore.Quat.norm_sq(q: Quat) -> f32
```

#### Quat.normalized

```blood
pub fn bfcore.Quat.normalized(q: Quat) -> Quat
```

#### Quat.rotate

```blood
pub fn bfcore.Quat.rotate(q: Quat, v: Vec3) -> Vec3
```

Rotates `v` by unit quaternion `q`.

#### Quat.slerp

```blood
pub fn bfcore.Quat.slerp(a: Quat, b: Quat, t: f32) -> Quat
```

Spherical linear interpolation between two unit quaternions along the short arc.

#### Quat.to_mat4

```blood
pub fn bfcore.Quat.to_mat4(q: Quat) -> Mat4
```

### Rng

```blood
pub struct Rng {
    // and fields of its own
}
```

Seeded splitmix64 stream. The same seed yields the same sequence on every target.

#### Rng.from_raw_state

```blood
pub fn bfcore.Rng.from_raw_state(state: u64) -> Rng
```

Restores an `Rng` from a previously saved `raw_state()`.

#### Rng.new

```blood
pub fn bfcore.Rng.new(seed: u64) -> Rng
```

#### Rng.next_f32

```blood
pub fn bfcore.Rng.next_f32(mut r: Rng) -> f32
```

Uniform in `[0, 1)`.

#### Rng.next_u64

```blood
pub fn bfcore.Rng.next_u64(mut r: Rng) -> u64
```

#### Rng.range_f32

```blood
pub fn bfcore.Rng.range_f32(mut r: Rng, lo: f32, hi: f32) -> f32
```

Uniform in `[lo, hi)`.

#### Rng.raw_state

```blood
pub fn bfcore.Rng.raw_state(r: Rng) -> u64
```

Exposes the raw 64-bit internal state for exact binary save/load snapshots.

### SceneGraph

```blood
pub struct SceneGraph {
    // and fields of its own
}
```

Transform hierarchy with tags. The same calls always give the same ids, orders and matrices.

#### SceneGraph.add_tag

```blood
pub fn bfcore.SceneGraph.add_tag(mut g: SceneGraph, id: NodeId, tag: str) -> bool
```

Puts the node in the group `tag`. Returns false when the node is gone.

#### SceneGraph.children

```blood
pub fn bfcore.SceneGraph.children(g: SceneGraph, id: NodeId) -> Vec<NodeId>
```

Children in the order they were attached; empty for a node that is gone.

#### SceneGraph.create_child

```blood
pub fn bfcore.SceneGraph.create_child(mut g: SceneGraph, parent: NodeId) -> Option<NodeId>
```

Adds a node under `parent`, or returns `.None` when the parent is gone.

#### SceneGraph.create_node

```blood
pub fn bfcore.SceneGraph.create_node(mut g: SceneGraph) -> NodeId
```

Adds a root node with an identity transform. Use `reparent` or `create_child` to nest it.

#### SceneGraph.destroy_node

```blood
pub fn bfcore.SceneGraph.destroy_node(mut g: SceneGraph, id: NodeId) -> bool
```

Removes a node and everything under it.

#### SceneGraph.has_tag

```blood
pub fn bfcore.SceneGraph.has_tag(g: SceneGraph, id: NodeId, tag: str) -> bool
```

#### SceneGraph.hash

```blood
pub fn bfcore.SceneGraph.hash(g: SceneGraph, seed: u64) -> u64
```

Folds every live node's place, transform and tags into `seed`, in slot order.

#### SceneGraph.instantiate

```blood
pub fn bfcore.SceneGraph.instantiate(
    mut g: SceneGraph,
    prefab: Prefab,
    parent: Option<NodeId>,
) -> Option<NodeId>
```

Adds a fresh copy of the template under `parent` (or at the root for `.None`) and returns
its top node. Returns `.None` when the parent is gone.

#### SceneGraph.is_live

```blood
pub fn bfcore.SceneGraph.is_live(g: SceneGraph, id: NodeId) -> bool
```

#### SceneGraph.local_transform

```blood
pub fn bfcore.SceneGraph.local_transform(g: SceneGraph, id: NodeId) -> Option<Transform>
```

#### SceneGraph.mask

```blood
pub fn bfcore.SceneGraph.mask(g: SceneGraph, id: NodeId) -> u64
```

#### SceneGraph.new

```blood
pub fn bfcore.SceneGraph.new() -> SceneGraph
```

#### SceneGraph.node_count

```blood
pub fn bfcore.SceneGraph.node_count(g: SceneGraph) -> u64
```

#### SceneGraph.nodes_with_mask

```blood
pub fn bfcore.SceneGraph.nodes_with_mask(g: SceneGraph, mask: u64) -> Vec<NodeId>
```

Live nodes that have every bit of `mask` set, in slot order.

#### SceneGraph.nodes_with_tag

```blood
pub fn bfcore.SceneGraph.nodes_with_tag(g: SceneGraph, tag: str) -> Vec<NodeId>
```

Live nodes in the group, in slot order.

#### SceneGraph.parent

```blood
pub fn bfcore.SceneGraph.parent(g: SceneGraph, id: NodeId) -> Option<NodeId>
```

#### SceneGraph.reparent

```blood
pub fn bfcore.SceneGraph.reparent(mut g: SceneGraph, id: NodeId, parent: Option<NodeId>) -> bool
```

Moves a node, with everything under it, below `parent` (or to the root for `.None`). Its
local transform is kept. Returns false when either node is gone or the move would form a loop.

#### SceneGraph.set_local_transform

```blood
pub fn bfcore.SceneGraph.set_local_transform(
    mut g: SceneGraph,
    id: NodeId,
    pos: Vec3,
    rot: Quat,
    scale: Vec3,
) -> bool
```

Returns false, changing nothing, when the node is gone or a value is not finite.

#### SceneGraph.set_mask

```blood
pub fn bfcore.SceneGraph.set_mask(mut g: SceneGraph, id: NodeId, mask: u64) -> bool
```

Sets the node's 64 caller-defined flag bits: cheaper to test than string tags.

#### SceneGraph.to_prefab

```blood
pub fn bfcore.SceneGraph.to_prefab(g: SceneGraph, root: NodeId) -> Option<Prefab>
```

Copies a node and everything under it into a template.

#### SceneGraph.update_world_transforms

```blood
pub fn bfcore.SceneGraph.update_world_transforms(mut g: SceneGraph)
```

Recomputes the world matrix of every node that changed, and of everything under it.

#### SceneGraph.world_matrix

```blood
pub fn bfcore.SceneGraph.world_matrix(g: SceneGraph, id: NodeId) -> Option<Mat4>
```

World matrix as of the last `update_world_transforms`; identity for a node added since.

#### SceneGraph.world_position

```blood
pub fn bfcore.SceneGraph.world_position(g: SceneGraph, id: NodeId) -> Option<Vec3>
```

World position as of the last `update_world_transforms`.

### SignalPayload

```blood
pub struct SignalPayload {
    pub tag: u32
    pub a: u64
    pub b: u64
    pub x: f32
    pub y: f32
}
```

What a signal carries. The caller decides what each field means per topic and `tag`.

### Slots

```blood
pub struct Slots {
    // and fields of its own
}
```

Allocates slot indices with generations. Freed slots are reused last-freed-first, so the
same sequence of calls always hands out the same handles.

#### Slots.alloc

```blood
pub fn bfcore.Slots.alloc(mut s: Slots) -> EntityId
```

#### Slots.capacity

```blood
pub fn bfcore.Slots.capacity(s: Slots) -> u64
```

Slots ever created, live or not: the length every per-slot column must have.

#### Slots.export_generations

```blood
pub fn bfcore.Slots.export_generations(s: Slots) -> (Vec<u32>, Vec<bool>, Vec<u32>)
```

Everything needed to rebuild the allocator with `from_raw`: every slot's generation, its live
flag, and the stack of free slots (next one to be reused last).

#### Slots.from_raw

```blood
pub fn bfcore.Slots.from_raw(
    move generations: Vec<u32>,
    move live: Vec<bool>,
    move free: Vec<u32>,
) -> Slots
```

Rebuilds an allocator from `export_generations`: it hands out the same handles from then on.
Damaged input stays memory-safe: missing live flags read as dead, and free entries that are
out of range, live or repeated are dropped.

#### Slots.id_at

```blood
pub fn bfcore.Slots.id_at(s: Slots, index: u64) -> EntityId
```

The handle of the entity now in slot `index`; meaningful only while that slot is live.

#### Slots.is_live

```blood
pub fn bfcore.Slots.is_live(s: Slots, id: EntityId) -> bool
```

#### Slots.is_live_at

```blood
pub fn bfcore.Slots.is_live_at(s: Slots, index: u64) -> bool
```

#### Slots.live_count

```blood
pub fn bfcore.Slots.live_count(s: Slots) -> u64
```

#### Slots.new

```blood
pub fn bfcore.Slots.new() -> Slots
```

#### Slots.release

```blood
pub fn bfcore.Slots.release(mut s: Slots, id: EntityId) -> bool
```

Frees the slot. Returns false when `id` is stale or already freed.

### StateMachine

```blood
pub struct StateMachine {
    // and fields of its own
}
```

Table-driven state machine. States and events are numbers the caller gives meaning to.

#### StateMachine.advance

```blood
pub fn bfcore.StateMachine.advance(mut m: StateMachine)
```

Counts one tick spent in the current state. Call it once per simulation tick.

#### StateMachine.current

```blood
pub fn bfcore.StateMachine.current(m: StateMachine) -> u32
```

#### StateMachine.hash

```blood
pub fn bfcore.StateMachine.hash(m: StateMachine, seed: u64) -> u64
```

Folds the current state and its age into `seed`.

#### StateMachine.new

```blood
pub fn bfcore.StateMachine.new(initial: u32, move transitions: Vec<Transition>) -> StateMachine
```

When two transitions share a `from` and `event`, the earlier one wins.

#### StateMachine.step

```blood
pub fn bfcore.StateMachine.step(mut m: StateMachine, event: u32) -> bool
```

Feeds one event. Returns false, changing nothing, when the current state ignores it.
A transition back to the same state restarts `ticks_in_state`.

#### StateMachine.ticks_in_state

```blood
pub fn bfcore.StateMachine.ticks_in_state(m: StateMachine) -> u64
```

Ticks counted by `advance` since the current state was entered.

### TopicId

```blood
pub struct TopicId { pub index: u32 }
```

### Transform

```blood
pub struct Transform {
    pub pos: Vec3
    pub rot: Quat
    pub scale: Vec3
}
```

Position, rotation and scale relative to the parent.

#### Transform.identity

```blood
pub fn bfcore.Transform.identity() -> Transform
```

#### Transform.to_mat4

```blood
pub fn bfcore.Transform.to_mat4(t: Transform) -> Mat4
```

Scales, then rotates, then translates.

### Transition

```blood
pub struct Transition {
    pub from: u32
    pub event: u32
    pub to: u32
}
```

Moves the machine from `from` to `to` when `event` arrives.

### TriggerAction

```blood
pub struct TriggerAction {
    pub topic: TopicId
    pub payload: SignalPayload
}
```

What a trigger does: emit `payload` on `topic`.

### TriggerCondition

```blood
pub enum TriggerCondition {
    /// The tick has been reached. A repeating trigger then fires on every step.
    AtTick { tick: u64 }
    /// `start`, and every `period` ticks after it. A period of 0 never fires.
    Every { start: u64, period: u64 }
    /// `count` signals on `topic` since the trigger last fired, only those with `tag` if given.
    Signals { topic: TopicId, tag: Option<u32>, count: u32 }
}
```

What a trigger waits for.

### TriggerId

```blood
pub struct TriggerId { pub index: u32 }
```

### TriggerSystem

```blood
pub struct TriggerSystem {
    // and fields of its own
}
```

Declarative rules evaluated once per tick, in the order they were added.

#### TriggerSystem.add

```blood
pub fn bfcore.TriggerSystem.add(
    mut ts: TriggerSystem,
    condition: TriggerCondition,
    action: TriggerAction,
    repeating: bool,
) -> TriggerId
```

Adds an armed trigger. A one-shot trigger disarms itself after firing.

#### TriggerSystem.hash

```blood
pub fn bfcore.TriggerSystem.hash(ts: TriggerSystem, seed: u64) -> u64
```

Folds each trigger's progress into `seed`.

#### TriggerSystem.is_armed

```blood
pub fn bfcore.TriggerSystem.is_armed(ts: TriggerSystem, id: TriggerId) -> bool
```

#### TriggerSystem.new

```blood
pub fn bfcore.TriggerSystem.new() -> TriggerSystem
```

#### TriggerSystem.set_armed

```blood
pub fn bfcore.TriggerSystem.set_armed(mut ts: TriggerSystem, id: TriggerId, armed: bool) -> bool
```

Arms or disarms a trigger. Signals that pass while it is disarmed are not counted.

#### TriggerSystem.step

```blood
pub fn bfcore.TriggerSystem.step(
    mut ts: TriggerSystem,
    tick: u64,
    mut bus: EventBus,
) -> Vec<TriggerId>
```

Fires every armed trigger whose condition holds, each at most once, and returns them in
firing order. A signal emitted by one trigger can set off others in the same step. Call it
once per tick, before draining the topics triggers listen to: it reads signals without
taking them, and never counts one twice.

### Vec2

```blood
pub struct Vec2 {
    pub x: f32
    pub y: f32
}
```

Ground-plane or 2D vector. In the world, `y` of a ground `Vec2` maps to world Z.

#### Vec2.add

```blood
pub fn bfcore.Vec2.add(a: Vec2, b: Vec2) -> Vec2
```

#### Vec2.dist

```blood
pub fn bfcore.Vec2.dist(a: Vec2, b: Vec2) -> f32
```

#### Vec2.dot

```blood
pub fn bfcore.Vec2.dot(a: Vec2, b: Vec2) -> f32
```

#### Vec2.len

```blood
pub fn bfcore.Vec2.len(a: Vec2) -> f32
```

#### Vec2.len_sq

```blood
pub fn bfcore.Vec2.len_sq(a: Vec2) -> f32
```

#### Vec2.normalized

```blood
pub fn bfcore.Vec2.normalized(a: Vec2) -> Vec2
```

Unit vector along `a`, or zero when `a` is too short to have a direction.

#### Vec2.rotated

```blood
pub fn bfcore.Vec2.rotated(a: Vec2, yaw: f32) -> Vec2
```

Rotates a local offset (`x` right, `y` forward) into the ground plane for a unit facing `yaw`.

#### Vec2.scale

```blood
pub fn bfcore.Vec2.scale(a: Vec2, s: f32) -> Vec2
```

#### Vec2.sub

```blood
pub fn bfcore.Vec2.sub(a: Vec2, b: Vec2) -> Vec2
```

### Vec3

```blood
pub struct Vec3 {
    pub x: f32
    pub y: f32
    pub z: f32
}
```

World vector: `x` east, `y` up, `z` north.

#### Vec3.add

```blood
pub fn bfcore.Vec3.add(a: Vec3, b: Vec3) -> Vec3
```

#### Vec3.cross

```blood
pub fn bfcore.Vec3.cross(a: Vec3, b: Vec3) -> Vec3
```

#### Vec3.dot

```blood
pub fn bfcore.Vec3.dot(a: Vec3, b: Vec3) -> f32
```

#### Vec3.ground

```blood
pub fn bfcore.Vec3.ground(a: Vec3) -> Vec2
```

The ground-plane part: world `(x, z)`.

#### Vec3.is_finite

```blood
pub fn bfcore.Vec3.is_finite(a: Vec3) -> bool
```

#### Vec3.len

```blood
pub fn bfcore.Vec3.len(a: Vec3) -> f32
```

#### Vec3.lerp

```blood
pub fn bfcore.Vec3.lerp(a: Vec3, b: Vec3, t: f32) -> Vec3
```

#### Vec3.normalized

```blood
pub fn bfcore.Vec3.normalized(a: Vec3) -> Vec3
```

#### Vec3.scale

```blood
pub fn bfcore.Vec3.scale(a: Vec3, s: f32) -> Vec3
```

#### Vec3.sub

```blood
pub fn bfcore.Vec3.sub(a: Vec3, b: Vec3) -> Vec3
```

## Functions

### forward

```blood
pub fn bfcore.forward(yaw: f32) -> Vec2
```

Ground-plane forward of a unit facing `yaw`: yaw 0 faces +Z, positive yaw turns toward +X.

### mix_bool

```blood
pub fn bfcore.mix_bool(hash: u64, value: bool) -> u64
```

### mix_f32

```blood
pub fn bfcore.mix_f32(hash: u64, value: f32) -> u64
```

Hashes the exact bit pattern, so `0.0` and `-0.0` differ.

### mix_u64

```blood
pub fn bfcore.mix_u64(hash: u64, value: u64) -> u64
```

Folds the eight little-endian bytes of `value` into an FNV-1a hash.

### turn_toward

```blood
pub fn bfcore.turn_toward(yaw: f32, target: f32, max_delta: f32) -> f32
```

Rotates `yaw` toward `target` along the short way, by at most `max_delta` radians.

### unproject_ray

```blood
pub fn bfcore.unproject_ray(inv_view_proj: Mat4, ndc_x: f32, ndc_y: f32) -> (Vec3, Vec3)
```

Unprojects normalized device coordinates `(ndc_x, ndc_y)` in `[-1, 1]` through
`inv_view_proj` into a world-space ray `(origin, unit_dir)` using WebGPU `[0, 1]` depth.

### wrap_angle

```blood
pub fn bfcore.wrap_angle(a: f32) -> f32
```

Wraps an angle in radians into `[-PI, PI)`.

### yaw_of

```blood
pub fn bfcore.yaw_of(d: Vec2) -> f32
```

Yaw that faces along ground direction `d`.

## Constants

### FNV_OFFSET

```blood
pub const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325
```

FNV-1a 64-bit offset basis: the starting value of every state hash.

### FNV_PRIME

```blood
const FNV_PRIME: u64 = 0x0000_0100_0000_01b3
```
