// DAG type spine. Every node, every op, every project file goes through these.
//
// Discipline: ALL types ship with a zod schema. Loose `unknown` payloads are
// validated at the boundary they enter (op dispatch, project load, agent tool
// call) — never trusted past it.
//
// REF: THESIS.md §6-10 (the primitive), §50 (Op system is the only mutation
// path), App. A (glossary), App. B (Op shapes).

import { z } from 'zod';
// ns-2 step 9b — the FIRST reference from `src/core/dag/**` into `src/nodes/**`, and it is
// `import type`, which the compiler erases: the emitted module pulls in nothing. Measured
// at step 9: `src/core/dag/**` is 14 production files with ZERO imports of `src/app` or
// `src/nodes`. This one, and the VALUE import the evaluator adds beside it, are the two
// that road was extracted for (`modifierDataSource` became a leaf in the same wave so the
// edge does not close a cycle). Pinned by `componentScopeChannel.gate.test.ts`.
import type { ComponentSelection, ScopeDomain } from '../../nodes/componentSelection';

// ---------------------------------------------------------------------------
// Identifiers
// ---------------------------------------------------------------------------

export type NodeId = string;
export type SocketId = string;
export type NodeTypeId = string;

export const NodeIdSchema = z.string().min(1);
export const SocketIdSchema = z.string().min(1);
export const NodeTypeIdSchema = z.string().min(1);

// A reference to (node, socket). Used for both inputs and outputs.
export const NodeRefSchema = z.object({
  node: NodeIdSchema,
  socket: SocketIdSchema,
});
export type NodeRef = z.infer<typeof NodeRefSchema>;

// An input slot may carry either a single ref or a list (for sockets like
// Scene.children). The node-type's input schema declares which.
export const InputBindingSchema = z.union([NodeRefSchema, z.array(NodeRefSchema)]);
export type InputBinding = z.infer<typeof InputBindingSchema>;

// ---------------------------------------------------------------------------
// Type system across sockets (THESIS.md §8)
// ---------------------------------------------------------------------------

// An input takes the types it declares (`inputAccepts`), plus any type that converts on the
// way in: a Number into a Vector3 input, as Blender's implicit conversion does (#1549,
// `socketConversion.ts`). Everything else is refused at `connect` with what would make it work.
export type SocketTypeName =
  | 'Number'
  | 'Vector2'
  | 'Vector3'
  | 'Quaternion'
  | 'Matrix4'
  | 'Color'
  | 'Boolean'
  | 'String'
  | 'Time'
  // #231 — the UNIFIED scene-object socket. Every node that produces a thing
  // that can live in a scene (mesh, light, camera, group) outputs 'SceneObject',
  // and every scene-graph consumer (Scene/Group `children`, `lights`, `camera`,
  // Transform/MaterialOverride/modifier `target`, …) accepts it. This mirrors
  // Blender's "everything is an Object": lights & cameras become groupable /
  // parentable through the same `children` socket as meshes (V44 index-corr by
  // node id; renderer/outliner switch on `value.kind`). 'Mesh'/'Light'/'Camera'
  // below are SUPERSEDED by this (no node decl uses them after #231 Inc 1); kept
  // until a cleanup pass confirms zero references (Chesterton).
  | 'SceneObject'
  // #361 (object↔data split, Phase 1) — the typed `data` socket. An `Object`
  // owns the transform and points, through this socket, at a data node that owns
  // geometry (later: camera/light data). Distinct from 'SceneObject': an
  // 'ObjectData' value carries NO transform and is not itself a scene child —
  // it is what an Object POINTS AT. See docs/OBJECT-DATA-SPLIT-DESIGN.md §3.1.
  | 'ObjectData'
  | 'Mesh'
  | 'Material'
  | 'Texture'
  | 'Image'
  | 'Camera'
  | 'Light'
  | 'Scene'
  | 'Group'
  | 'Transform'
  | 'RenderOutput'
  | 'NodeRef'
  // P2 — Character + Move (THESIS.md §40)
  | 'Character'
  | 'Skeleton'
  | 'PosedSkeleton'
  | 'AnimationClip'
  // P7.5 — glTF TRS animation extraction (THESIS §42, issue #81)
  | 'TransformClip'
  | 'Navmesh'
  | 'WalkPath'
  | 'LocomotionState'
  // P3 — Timeline = animation nodes (THESIS §42)
  | 'KeyframeChannel'
  // NLA / Action Strips — motion-space layering (epic #283, docs/NLA-DESIGN.md).
  // Three EDGE-LESS sidecar kinds (like KeyframeChannel/Constraint): an `Action`
  // is a target-less relative-path channel bundle (author a "walk" once); a
  // `Strip` binds it to a concrete target with retime/blend/influence; a `Track`
  // is an ordered mute/solo container of strips. Outputs exist for introspection,
  // but they are enumerated + folded by the resolver scan, never wired by edge
  // (V57 pattern). REF: docs/NLA-DESIGN.md §3.3; vyapti V88 D2.
  | 'Action'
  | 'Strip'
  | 'Track'
  // Operator substrate — CHOP/constraints (epic #201, V58). Edge-less driver
  // type (like KeyframeChannel): the output exists for introspection, but a
  // constraint is enumerated + scene-layer resolved, never wired into the graph.
  | 'Constraint'
  // Studio lighting — a named, switchable lighting setup (epic #201, slice #208,
  // V58/V62). A `LightRig` groups its lights + owns the shared aim centre/radius;
  // a `LightProfileSelect` picks one rig by name (the ClipSelect pattern) to feed
  // the scene. All profiles stay co-resident in the DAG (V34); switching is one
  // param → keyframeable (V57).
  | 'LightRig'
  // #1451 (Collections, #397) — a named set of scene Objects: membership, never a transform. The
  // Scene holds its collections as Blender's scene collection holds its children.
  | 'Collection'
  // The Compositor (After Effects-style layer timeline) — docs/COMPOSITOR-DESIGN.md.
  // A `Composition` holds an ordered list of `Layer`s (composite z-order); a Layer's
  // `source` input is the existing `Image` socket (any time-varying Image producer:
  // a MediaClip, a scene-render, a ComfyWorkflow, or a nested Composition). The
  // node-graph view is a deferred projection of these nodes (V34).
  | 'Composition'
  | 'Layer'
  // P3.1 — Animation import + retargeting (THESIS §42.1)
  | 'BoneNameMap'
  // #901 — the retarget as an operator: source pose wire (#1225) + boneMap + target rig -> clip,
  // pure and TIME-FREE, so it recomputes per graph change rather than per frame.
  | 'RetargetClip'
  // P4 — Render graph = render nodes (THESIS §43)
  | 'JobResult'
  // P5 — AI Render Bridge (THESIS §28, §44)
  | 'Prompt'
  | 'Video';
// #389 — `'GltfChild'` used to trail this union, registering a NAME that no socket ever
// declared: the fused kind had `inputs: {}` and `outputs: {}` and reached the render
// graph only through the renderer's by-name lookup. The split retires it, and its data
// half needs nothing added here — a `GltfData` node's `out` is an ordinary `ObjectData`,
// which is the socket type every other data kind already speaks.

export type Cardinality = 'single' | 'list';

/**
 * #608 — the ROLE a render pass plays, as distinct from the TYPE it emits. All
 * four passes emit `Image`; what separates them is what the image is OF.
 *
 * `'stylized'` is deliberately absent: it names an image that came out of a
 * workflow, not a pass rendered from the scene, and the one reader that cares
 * (`agent.render.summarizeStylized`) already asks a different question.
 */
export type PassRole = 'beauty' | 'depth' | 'normal' | 'id';

/**
 * What a PRODUCER emits on an output socket: exactly one type. A producer that
 * could emit either of two types is a different node, not a wider socket.
 *
 * #608 — `role` states, ON THE DECLARATION, which render pass this socket
 * produces. It is optional because most sockets have no role: absence means
 * "this output plays no part in the pass lane", which is a fact, not a gap.
 *
 * WHY IT LIVES HERE AND NOT ON THE BINDING. The role belongs to the PRODUCER: a
 * DepthPass is a depth pass wherever it is wired, so an edge-level role would be
 * able to express a contradiction (bound as depth here, normal there) that has no
 * meaning. One owner, one place it is stated.
 *
 * WHY IT IS FREE. A descriptor is CODE — recompiled from source on every load and
 * present in no save file. The alternative designs both moved a SocketId, which is
 * DATA: a producer's output socket id is persisted verbatim inside every binding
 * that points at it (`{"node":"n_beauty","socket":"out"}`), so renaming outputs by
 * role would have been a project-format migration. Measured, not assumed.
 *
 * ⚠️ THE ROLE IS NOT THE VALUE'S TAG. `ImageValue.passKind` still exists and still
 * drives renderer dispatch, output-path naming and the content hash. This field is
 * the GRAPH's answer to "which socket is the depth pass", readable without
 * evaluating anything; that one is the VALUE's answer. They agree today on every
 * producer, which is exactly why a test asserting agreement over the registry alone
 * would prove nothing (#608 step 3 mints the disagreement).
 */
export interface OutputDescriptor {
  type: SocketTypeName;
  cardinality: Cardinality;
  role?: PassRole;
  /** #1801 — when this output exists, by the node's params. See {@link SocketAvailability}. */
  available?: SocketAvailability;
  /**
   * #1810 — the WORLD output of an object: the parent input's world (identity when nothing is
   * wired) times the object's own transform as drawn (its keys, drivers and held edits folded).
   * Not part of the node's value: the evaluator produces it through the registered world fold
   * (`setWorldFold`), because the fold reads channels that live off the graph.
   */
  world?: true;
}

/**
 * #1801 — a socket that exists only in some of its node's modes: available while the param
 * `param` holds one of `in`. A socket's TYPE never changes; a node that works on several types
 * declares one socket per type and lets a mode param pick which are available. That is Blender's
 * own mechanism (its Mix declares `A_Float`, `A_Vector`, `A_Rotation`, … and its `data_type`
 * toggles their availability, `node_shader_mix.cc`), and it keeps every reader of a socket's
 * declared type correct.
 *
 * A wire on a socket that is not available is KEPT and IGNORED, as Blender keeps it and marks it
 * invalid (`node_tree_update.cc`): the evaluator reads that input as unconnected, and switching
 * the mode back brings the wire back into use. `connect` refuses to make a new one.
 *
 * Declarative, not a function, so it can be printed (the agent's node catalogue) and compared.
 * Read through `socketAvailability.ts`, never off the descriptor.
 */
export interface SocketAvailability {
  readonly param: string;
  readonly in: readonly string[];
}

/**
 * What a CONSUMER accepts on an input socket: one type, or a SET of them (#609).
 *
 * WHY THE TWO DESCRIPTORS ARE NOT ONE. They were the same interface, so the
 * connect gate was a SYMMETRIC comparison (`inputDesc.type !== outputDesc.type`)
 * for a relation that is not symmetric. An output HAS a type; an input ACCEPTS
 * types. Once that asymmetry is stated, "one role, several accepted types"
 * becomes sayable and the gate becomes a membership test.
 *
 * ⚠️ A SET IS NOT COERCION. `Number | Vector3` means the role receives whichever
 * was wired, UNCONVERTED — the consumer still discriminates at read time. It does
 * NOT mean a Number is broadcast to a Vector3. Conflating the two is how a type
 * system starts lying in a second way, and #609 ruled it out of scope. Conversion exists
 * since #1549, and it keeps this rule: it is consulted only for a type the socket does NOT
 * accept, so a socket that takes both never converts one into the other.
 *
 * THAT RULING NOW HAS A REASON FROM SOURCE (#616). Blender declares exactly ONE
 * type per socket (`SocketDeclaration.socket_type`, a scalar enum) and solves this
 * same problem — one role, several incoming types — by IMPLICIT CONVERSION at the
 * link, with `float → float3` registered in its conversion table. So a set-valued
 * socket has no Blender precedent and our divergence is deliberate: their
 * conversions are lossy and directional (`float_to_bool`, `float_to_int`), and a
 * driver that broadcast a Number to `[n, n, n]` would silently drive all three axes
 * of a Vector3 target. We need to KNOW which type arrived. That is acceptance.
 * ⚠️ `is_multi_input` in Blender is multiple LINKS, not multiple types — it is our
 * `cardinality: 'list'`, and it is the thing a reader mistakes for a union.
 * Houdini stays OPAQUE (no public source); any claim about it here is recall.
 * Full trace with file:line: `ref/GROUND_TRUTH_BLENDER_NODE_SOCKET_TYPING.md`.
 *
 * ⚠️ READ THIS THROUGH `inputAccepts`/`acceptedTypes`, NEVER `desc.type ===`.
 * This is the one hazard the widening introduces and the compiler does NOT catch:
 * `desc.type === 'ObjectData'` still type-checks against the union — the two sides
 * overlap — and silently reads FALSE for a set-valued socket. Every predicate that
 * asked the question that way has been folded onto these helpers, with one residual
 * that is deliberate: three test assertions (`materialLink`, `ParamDriver` ×2) still
 * compare `.type` directly, because their job IS to pin a specific declared type. They
 * should fail loudly if the socket they name ever becomes a set.
 *
 * `test-utils/splitKinds.ts` used to be a second residual, re-spelling the membership
 * test inline because a gate in its own spec forbids a VALUE import of `core/dag` there.
 * It now CALLS `inputAccepts` (#612), which was possible without touching that rule —
 * the import ban was never about the path, it was about dragging the module graph into
 * Playwright, and `socketMembership.ts` drags nothing. The rule stays exactly as
 * load-bearing as it was; what changed is that one module can now satisfy it honestly.
 */
/**
 * Two or more accepted types (#614). The TUPLE shape is the point: a set of one is a
 * second spelling of the scalar form — identical behaviour, two ways to say it, which is
 * how a declaration comes to be read one way and written the other — and a set of none is
 * a socket nothing can ever wire, whose rejection message names no types at all. Both are
 * COMPILE errors at the declaration site rather than a gate failing somewhere else.
 *
 * DISTINCTNESS cannot be said in the type, so it is checked at registration instead; see
 * `assertInputDescriptors` in `registry.ts`. That check is not redundant with this type:
 * every synthetic node definition in the suite is registered through an `as never` cast,
 * which erases exactly this constraint, so the runtime check is what covers them.
 */
export type AcceptedTypeSet = readonly [SocketTypeName, SocketTypeName, ...SocketTypeName[]];

export interface InputDescriptor {
  type: SocketTypeName | AcceptedTypeSet;
  cardinality: Cardinality;
  /**
   * #1547 — a BODY socket: what is wired here is the output of a sub-network this node
   * owns (the Solver's `body`/`bodies`). The dependency closure behind every body socket of
   * a node is that node's sub-network, and a node inside it may feed nothing outside it
   * but the owner's body sockets (`subnetworks.ts`).
   */
  body?: true;
  /**
   * #1560 — what happens to the node wired here when the node holding this socket goes, and
   * what a duplicate does with it. The wire-side twin of an `idRefs` row's `owns`.
   *
   *  - `'always'`: this node owns its producer. Deleting this node takes the producer too when
   *    nothing else reads it; a deep duplicate copies it. An Object's `data`, `pose` and
   *    `children`; a driver's `in`.
   *  - `'stack'`: the producer is the REST OF THE STACK this node sits on. Deleted on its own,
   *    this node is spliced out and the producer is handed to whoever read this node. Reached
   *    as owned (the Object at the top is going), it takes the producer with it. A pose layer's
   *    `pose`. An operator's `chain.input` reads as `'stack'` without saying so here.
   *  - absent: shared. The producer is left alone (a Material, a camera a pass renders).
   *
   * A `body` socket needs neither: its whole sub-network goes with the owner.
   * Read through `wireOwnership` (src/core/dag/idRefSweep.ts), never off the descriptor.
   */
  owns?: 'always' | 'stack';
  /**
   * #1668 — a `list` socket whose node picks among its elements BY WHICH NODE EACH ONE IS, not by
   * where it sits in the list. The evaluator then also hands `evaluate` the id of the node behind
   * each element, in wire order, read with {@link inputSourceIds}. The camera switch needs it: a
   * cut names its camera, and a value alone does not say which camera it came from. The cache key
   * already carries each producer's id (its hash is of a key that starts with it), so this adds no
   * input the key does not see.
   */
  sourceIds?: true;
  /** #1801 — when this input exists, by the node's params. See {@link SocketAvailability}. */
  available?: SocketAvailability;
  /**
   * #1810 — the PARENT input of an object: what is wired here is the world transform the object
   * hangs from (a Matrix4), as Houdini's object-level parent input. It feeds only this node's
   * `world` output (an output marked {@link OutputDescriptor.world}), never its value: the
   * object's value is its own transform, and its world is that value placed under the parent.
   */
  world?: true;
  /**
   * #1811 — an input of a constraint chain. It feeds the node's world output only, never its value.
   * `'step'`: a chain node reads it (the transform coming up the chain, an aim target's world).
   * `'end'`: the object's input where its chain ends. Wired, what arrives is the object's world.
   */
  chain?: 'step' | 'end';
  /**
   * #1824 — a list input that also GATHERS this node's children: every node whose parent input
   * (an input marked {@link InputDescriptor.world}) reads this node's world output arrives here
   * after the wires, in node-table order, as if wired. So a parent draws what hangs from it
   * without holding a wire to each child, as a Blender object's children point at it and not
   * the other way round. Read through `worldChildrenOf` (`core/dag/worldChildren.ts`).
   */
  gathersChildren?: true;
  /**
   * #1716 — what an Image input does with time: `'still'` reads one image, `'frames'` steps
   * through a run of them. Absent: the input takes whatever arrives and passes it on (an effect).
   * A function when the node's own params decide (a ComfyUI workflow node is a still or a
   * video workflow by how it is set up). Allowed on an input that accepts `Image` only.
   *
   * The value says which it carries ({@link ImageExtent}); the evaluator reconciles the two where
   * the value enters the input, read through `imageTakeOf` (`imageExtent.ts`):
   *  - a still into `'frames'` holds for the whole range. Nothing to do: a still's value does
   *    not change with time, which every still producer keeps (it reads no time).
   *  - frames into `'still'` picks a frame: the first of the run. The producer is evaluated at
   *    that frame and the value arrives as a still that names the frame it was picked from.
   */
  takes?: ImageTake | ((params: unknown) => ImageTake);
}

/** #1715 — the sockets a node has by its params ({@link NodeDefinition.instanceSockets}). */
export interface InstanceSockets {
  readonly inputs: Readonly<Record<SocketId, InputDescriptor>>;
  readonly outputs: Readonly<Record<SocketId, OutputDescriptor>>;
}

/** #1716 — see {@link InputDescriptor.takes}. */
export type ImageTake = 'still' | 'frames';

/**
 * #1716 — the frames a run of images covers, inclusive, at `fps` (so a frame turns into a time).
 * In the producer's own frames: a video file's are its source frames, a ComfyUI workflow's are
 * the timeline frames it renders.
 */
export interface ImageFrameRange {
  readonly start: number;
  readonly end: number;
  readonly fps: number;
}

/**
 * #1716 — whether an Image value is one picture or a run of frames. Lives on the value
 * (`ImageValue.extent`, `src/nodes/types.ts`) because the socket is one type for both: the
 * producer knows, the wire does not.
 *
 *  - `still`: one image, the same at every time. `pickedFrame` is set when the still was picked
 *    out of a run of frames on its way into a still input, and names that frame.
 *  - `frames`: the value at time t is the frame at t. `range` is the run it covers, or null when
 *    the producer renders whatever time it is asked for (a render pass) and has no end of its own.
 *
 * Read it through `matchImageExtent` so a new arm is a compile error at every reader.
 */
export type ImageExtent =
  | { readonly kind: 'still'; readonly pickedFrame?: number }
  | { readonly kind: 'frames'; readonly range: ImageFrameRange | null };

/**
 * #1548 — one NAMED input of a sub-network, declared by the node that owns it (the Solver's
 * `prev`, `input`, `prevVec`, `inputVec`). Inside the sub-network a body-input leaf reads it by
 * name (`BodyInput`, `BodyInputVec`); the owner binds a value to each name every time it cooks
 * the sub-network (`bindBodyInputs`, `subnetworks.ts`). A `list` input is read one element at a
 * time, by the leaf's `slot`.
 *
 * This is the word the evaluator was missing for "instantiate this sub-network with these
 * bindings" (docs/OBJECT-DATA-SPLIT-DESIGN.md §12): before it, each live input was a leaf type
 * of its own that the Solver's seam looked up by type name.
 */
export interface BodyInputDescriptor {
  type: SocketTypeName;
  cardinality: Cardinality;
  /**
   * #1574 — for a `list` input, the owner's own list socket whose wires say how many elements
   * it has: element `i` exists exactly when that socket has a wire `i`. The Solver's `prevVec`
   * is `sizedBy: 'bodies'`, because slot `i` of the previous state is what `bodies[i]` computed.
   * Required for a list, so a leaf's `slot` can be checked against something: a slot past the end
   * binds nothing and the leaf reads its default (`bindBodyInputs`).
   */
  sizedBy?: string;
}

// The two membership readers live in `socketMembership.ts` (#612) and are re-exported
// here so every existing caller is unchanged. They were moved for ONE reason: that file
// has no value imports, so a Playwright-reachable module can call them without dragging
// the DAG module graph into a browser run — which is what forced `splitKinds.ts` to
// re-spell the test inline. See that file's header for why the exemption is derived from
// its leaf-ness rather than granted to its path.
export { acceptedTypes, inputAccepts } from './socketMembership';

// ---------------------------------------------------------------------------
// Node definition (the contract every node-type implements)
// ---------------------------------------------------------------------------

export type NodeCost = 'cheap' | 'medium' | 'expensive';

// ---------------------------------------------------------------------------
// THE DETERMINISM CONTRACT — three clauses, because the one-line version is false
//
// The sentence usually quoted is *same (inputs, params, time) → same output*. It is
// true for the pure lane and FALSE for the other two, so stating it alone gets it
// relied on where it does not hold. All three clauses:
//
//   1. PURE nodes (`pure: true`) — same (inputs, params, time) → same output.
//      Time is an explicit term of the cook, not something excluded from it: it
//      arrives as a typed `Time` socket value from TimeSource, so a pure consumer
//      stays bit-exact given its arguments.
//
//   2. STATEFUL nodes (`stateful: true` — Lag, Solver) — deterministic given a SEED
//      and an INTERVAL, not point-in-time. A single-frame evaluation of a lag is
//      the wrong answer, not an imprecise one; the real value needs the previous
//      output, produced by the replay seam, which the evaluator asks whenever a walk
//      reaches such a node (#1558). Determinism here is by contract, not
//      by purity. (The reference substrate's stateful channel operators behave the
//      same way, so this is a property of the problem, not of our implementation.)
//
//   3. GENERATIVE nodes (ComfyUIWorkflow) — deterministic given a PINNED SEED.
//      ⚠️ NOT ACHIEVABLE TODAY: ComfyUIWorkflow carries no seed param, so the same
//      tuple can produce different pixels. Stated as a known limitation rather than
//      implied to hold. Giving it a seed is its own slice.
//
// WHY `EvalCtx` CARRIES ONLY `time`, and why that is load-bearing.
// This is the one channel by which a nondeterministic term could reach a pure
// evaluator without going through params or inputs — i.e. without entering the
// cache key. Two fields were removed here (#576) precisely because they could:
//   • `realTime` — wall-clock. Present since the original DAG core commit, never
//     read by anything. Reading it would break clause 1 silently.
//   • `seed` — worse than redundant. A pure node's cache key contains NO ctx term
//     (see `evaluator.ts`, where `timePart` is added for impure nodes only), so a
//     seed passed through the context would never enter the key and two different
//     seeds would collide on one cache entry. A seed belongs in PARAMS, where it is
//     hashed, saved and undoable — `ScatterNode` already does this correctly with
//     `mulberry32(params.seed)`.
// Adding a field here re-opens that hole, so the shape is pinned by
// `determinismContract.gate.test.ts`.
// ---------------------------------------------------------------------------

export interface EvalCtx {
  time: { frame: number; seconds: number; normalized: number };
}

export interface ResolvedInputs {
  [socket: string]: unknown;
}

/** Where the evaluator puts a {@link InputDescriptor.sourceIds} socket's ids. `#` cannot start
 *  or sit in a socket name, so this never collides with a socket. */
export function sourceIdsKey(socket: string): string {
  return `${socket}#sourceIds`;
}

/** #1950 — where the evaluator puts a {@link NodeDefinition.filmsCamera} node's camera on screen.
 *  `#` cannot start or sit in a socket name, so this never collides with a socket. */
export const FILMED_CAMERA_KEY = '#filmedCamera';

/**
 * #1950 — the camera on screen at the time being evaluated, as the evaluator handed it to a
 * {@link NodeDefinition.filmsCamera} node: `undefined` when none was handed over (no read
 * registered, or `evaluate` called by hand), `null` when the read found no camera to film with.
 */
export function filmedCameraOf(inputs: ResolvedInputs): unknown {
  return inputs[FILMED_CAMERA_KEY];
}

/**
 * #1668 — the id of the node behind each element of list socket `socket`, in wire order, when the
 * socket declared {@link InputDescriptor.sourceIds}; otherwise (not declared, or `evaluate` called
 * by hand without them) null, so a caller can tell "no ids" from "no elements".
 */
export function inputSourceIds(inputs: ResolvedInputs, socket: string): readonly string[] | null {
  const ids = inputs[sourceIdsKey(socket)];
  return Array.isArray(ids) ? (ids as string[]) : null;
}

/**
 * How an operator is SCOPED — whether a resolved component selection reaches it, and what
 * the selection names when it does. ns-2 (#607, #660).
 *
 * ── THE MEANINGS LIVE HERE, NOT IN A PLANNING DOCUMENT ────────────────────────────────
 *
 * A closed union whose members' meanings live only in a research document is the shape
 * this repo has already paid for three times: a label that reads correctly, is honoured
 * by nobody, and passes every behavioural test because nothing downstream disagrees with
 * a name. The table below is the contract; if a member's meaning is not stated here it
 * does not have one.
 *
 * ── WHY THREE MEMBERS AND NOT FOUR ────────────────────────────────────────────────────
 *
 * An earlier shape had `'passthrough'` and `'none'` as separate members and they were
 * observationally identical — both meant "no selection reaches this operator". Two states
 * that need a rule relating them are one state with two spellings, so the pair collapsed
 * into `'unscoped'` and the DIFFERENCE that actually matters moved into `why`, where it
 * is carried by the type instead of by prose.
 */
/**
 * WHAT a selection names, and — on the two arms that have one — WHICH ATOM CLASS it names
 * them from (#714).
 *
 * 🔴 `domain` SITS ON THE SCOPED ARMS AND NOT ON {@link ChainDeclaration}, so an unscoped
 * operator has no domain to answer for rather than a domain that means nothing. It used to
 * be a module-private constant in `componentSelection.ts` that every resolution silently
 * agreed with, which meant an operator could not state its atom class even if its author had
 * decided one. Declaring it here puts the answer beside `input`, `bypass` and `section` —
 * the other three things that are true of a node BECAUSE it is an operator.
 *
 * Typed {@link ScopeDomain} and not `KnownDomain`: the set is `'face'` alone today, so
 * `domain: 'point'` fails to compile at the operator's own declaration instead of
 * registering cleanly and quietly behaving as face. See that type for what widening it
 * reds.
 */
export type ScopeKind =
  /**
   * The selection names which components the operator READS. A generator preserves its
   * whole input and generates from the subset — a scoped Mirror reflects the selected
   * faces and keeps the original, which is Houdini's Mirror SOP with Keep Original on.
   */
  | { readonly kind: 'source'; readonly domain: ScopeDomain }
  /**
   * The selection names which components RECEIVE the write. A scoped Set Material
   * assigns to the selected faces and leaves the rest as they were.
   */
  | { readonly kind: 'target'; readonly domain: ScopeDomain }
  /**
   * No selection reaches this operator, and `why` says whether that is a fact or a
   * decision — the distinction an escape hatch has to carry to stay honest:
   *
   *   `'no-component-domain'` — the spine value HAS no components (the scene lane carries
   *                             a SceneObject, the image lane an Image), so there is
   *                             nothing to resolve a selection against. Not a choice.
   *   `'declined'`            — this operator could be scoped and is not, YET. A real
   *                             deferral, declared where a reader will meet it.
   */
  | { readonly kind: 'unscoped'; readonly why: 'no-component-domain' | 'declined' };

/**
 * How an operator is BYPASSED — the stack's mute.
 *
 * `passthrough` NAMES the boolean param carrying the state, rather than assuming every
 * operator spells it `muted`. That is the whole repair: the field was spelled per member
 * in two vocabularies with nothing relating them, and read back through a cast that could
 * not tell "declared and set false" from "never declared at all". A declaration that
 * names its own param can be checked against the schema at registration, which is what
 * makes the difference between those two states expressible.
 *
 * `none` is a DECLARED answer — "this operator has nothing to bypass" — and not the
 * accidental `false` a missing field used to produce.
 */
export type BypassKind =
  | { readonly kind: 'passthrough'; readonly param: string }
  | { readonly kind: 'none' };

/**
 * Which operator STACK an operator belongs to — the substrate membership claim that is
 * currently spelled as seven hand-maintained type lists with no gate relating any of them.
 *
 * `'none'` is a real member, not a filler: the scene-lane wrappers are operators (they
 * declare a spine and a stack walks past them) and belong to no offered stack. Giving one
 * of them a section that a stack actually reads would make that stack offer a member it
 * does not have — a lying label with a one-commit fuse.
 *
 * `'layer'` (#1879): a composition's layer stack, on the Image lane. Its door is Add Layer, which
 * wraps a source as a layer, so no "+ Add" menu lists the bare type.
 *
 * `'constraint'` is the constraint stack (#1894 S0b): Track To / Follow Path, the two
 * `worldStep` steps, declare it so the shared layer panel can SEE them. It is additive
 * metadata only — the step's world transform still renders through `worldStepFold`
 * (`evaluator.ts`), never through the operator fold, because `worldStep: true` stays on
 * both and the world-path dispatch keys on it alone.
 *
 * `'pose'` (#1927) is a character's pose-layer stack, on the `PosedSkeleton` lane: Pose Layer,
 * added from the Anim Layers tab's "+ Add Layer" or the stack panel on that lane.
 */
export type OperatorSection =
  | 'modifier'
  | 'material'
  | 'effect'
  | 'constraint'
  | 'layer'
  | 'pose'
  | 'none';

/**
 * Why a `none` mix has no amount to blend — the reason the panel shows DIMMED beside the
 * (absent) amount bar (#1894). An enum, like `ScopeKind`'s `why`, so it is checkable and the
 * day a new reason is needed it is said out loud in the declaration rather than in a free string.
 *
 * - `no-blend`: the operator edits or replaces what flows down its spine; there is no separate
 *   amount to blend over the stack. Every modifier, the two scene-lane wrappers, the image
 *   effect, and the material/component writers are this.
 * - `material-transparency`: the operator HAS an amount-looking param (`opacity`), but it is the
 *   material's own transparency, NOT a layer blend over the stack. Named apart from `no-blend`
 *   because the distinction is exactly the "three forms of a layer's amount, only one of them a
 *   real blend" the issue calls out — Material Override's `opacity` is the trap.
 */
export type MixNoneReason = 'no-blend' | 'material-transparency';

/**
 * HOW a layer blends onto the stack beneath it — the third cross-cutting operator property,
 * declared once the way `bypass` is, so the panel reads it instead of branching on node kind
 * (#1894). Three kinds, matching the "three forms of a layer's amount, spelled once":
 *
 * - `own`: the operator's own params ARE the blend — it names its amount and its mode, and
 *   registration can check its schema carries them (the Image Layer's `opacity` + `blendMode`).
 * - `wrap`: the lane wraps the step in small nodes the first time the amount leaves its default
 *   (constraint influence, decided on #1811). The blend lives in the graph, not in a param here.
 * - `none`: nothing to mix; the amount bar is shown dimmed with `why`.
 */
export type MixKind =
  | { readonly kind: 'own'; readonly amount: string; readonly mode: string }
  | { readonly kind: 'wrap' }
  | { readonly kind: 'none'; readonly why: MixNoneReason };

/**
 * Everything that is true of a node BECAUSE it is an operator, declared once.
 *
 * TOTAL: a node either declares no chain at all (it is not an operator) or declares all
 * FIVE fields. There is no partial operator, and `registerNodeType` refuses one by name.
 */
export interface ChainDeclaration {
  /** What `chainInput` was: the spine a stack walks down. */
  readonly input: SocketId;
  /** The SPINE's scope. One field, not a per-input-role map — see `ScopeKind`. */
  readonly scope: ScopeKind;
  /** How the stack's mute reaches this operator. */
  readonly bypass: BypassKind;
  /** Which stack offers it. */
  readonly section: OperatorSection;
  /** How this operator blends onto the stack beneath it — see `MixKind`. */
  readonly mix: MixKind;
}

/**
 * What a LANE offers a layer that stands on it, holding what a lane decides rather than a node
 * (#1894): the blend modes it offers, and whether it wraps a step in small nodes for influence.
 * One `LAYER_LANES` entry per lane; the mask (#1892) joins later.
 */
/** #1958 — one param whose curve the node keeps in its own params (`NodeDefinition.ownKeys`). */
export interface OwnKeyedParam {
  /** The curve's keys as the node stores them (muted or not), or null when it has no curve. */
  keysOf(params: unknown): readonly { readonly time: number }[] | null;
  /** The value the node USES at `seconds` — what its own `evaluate` reads, so read == render. */
  valueAt(params: unknown, seconds: number): unknown;
  /** Where the curve lives, in the layer form of a channel address (`channelAddress.ts`). */
  readonly curve: { readonly bone: string; readonly component: string };
}

export interface LayerLane {
  /** The blend modes a layer on this lane may choose. Empty until a lane carries an `own`-mix layer. */
  readonly modes: readonly string[];
  /** Whether this lane wraps a step in small nodes for influence (the constraint lane; #1811). */
  readonly wraps: boolean;
}

export interface NodeDefinition<P = unknown, O = unknown> {
  type: NodeTypeId;
  version: number;
  pure: boolean;
  /**
   * Epic 2 — the stateful eval-contract. A `stateful` node's output at frame N
   * depends on its output at frame N−1 (a first/second-order recurrence, e.g.
   * Lag/Spring), so its point-in-time `evaluate` CANNOT produce the real value —
   * that requires an interval. The true value is produced by the replay seam
   * (`src/app/statefulOps.ts`), which threads the previous output forward from a
   * known seed over the frame interval [seedFrame, N] and folds a channel value
   * whose `sample(t)` re-integrates deterministically (so a scrub replays the same
   * interval and lands the same value — H40 by contract, not by purity). The
   * node's own `evaluate` is a passthrough of its input (the degenerate value used
   * only if it is ever read point-in-time). Absent/false = the ordinary
   * point-in-time contract. Marker only; the machinery lives in the seam.
   */
  stateful?: boolean;
  /**
   * #1811 — a step of a constraint chain: its world output is the registered step fold
   * (`setWorldStepFold`) on its `chain` inputs, because its settings can be keyed off the graph.
   */
  worldStep?: true;
  /**
   * #1811 — settings of a chain step that name an object whose world the step reads, each by the
   * input it stands in for: a wire on that input wins. A reference, so it may close a loop
   * (docs/GRAPH.md, a loop through a reference is stored and named), and the evaluator answers
   * such a loop rather than throwing on it (`loopedWorldRefs`).
   */
  worldRefs?: Readonly<Record<string, string>>;
  /**
   * #1813 — a chain step's input that reads the world its object hangs from, given here as `socket`
   * and `owner`, the setting naming the object. Read through the object rather than stored as a wire
   * of the step's own, so reparenting the object can't leave it behind. A wire there wins.
   */
  ownerParent?: { readonly socket: string; readonly owner: string };
  /**
   * #575 — this node's cook reads its settings at the time being evaluated, so a key or a driver on
   * one reaches what it outputs. The read lives above the evaluator and is registered
   * (`setKeyedParams`), because keys live off the graph.
   */
  keyedCook?: boolean;
  /**
   * #1950 — this node films through a camera, and what it outputs depends on the camera ON SCREEN
   * at the time being evaluated: the cut a switch's keys put there and that camera's keyed, aimed,
   * parented pose. Keys live off the graph, so the evaluator asks a read registered above it
   * (`setFilmedCamera`) and hands the answer over beside the inputs ({@link filmedCameraOf}), in
   * the node's cache key by its value. The render passes declare it, so their `sourceHash` follows
   * the camera the render draws with rather than the switch's authored one.
   */
  filmsCamera?: true;
  /**
   * #1811 — the bottom of a constraint chain: its world output is the world of the object this
   * param names BEFORE that object's chain (the parent's world times its own transform). A param
   * and not a wire, because the chain ends at that object: a wire would be a loop.
   */
  ownWorldOf?: string;
  cost: NodeCost;
  /**
   * Output type widened to `unknown` for the input shape so zod schemas with
   * `.default()` (input may be undefined, output is filled) still satisfy
   * `z.ZodType<P, _, unknown>` — the boundary parses unknown bytes to a
   * defaulted P.
   */
  paramSchema: z.ZodType<P, z.ZodTypeDef, unknown>;
  inputs: Record<SocketId, InputDescriptor>;
  outputs: Record<SocketId, OutputDescriptor>;
  /**
   * #1715 — sockets a node of this type has by its own params, on top of `inputs`/`outputs`:
   * a ComfyUI workflow node has one per Basher marker in its workflow file. Pure, and the same
   * params give the same sockets. A socket here carries a type, a cardinality and (Image) a
   * `takes`, never the structural flags (body, world, chain, owns, gathersChildren, sourceIds,
   * available), so a reader that only looks for those may keep reading `inputs`. A wire on a
   * socket the params no longer give is kept and read as unconnected, as #1801 keeps a wire on a
   * socket that is not available. Read through `inputsOfNode`/`outputsOfNode`
   * (`instanceSockets.ts`), never by calling this.
   */
  instanceSockets?: (params: unknown) => InstanceSockets;
  /**
   * #1548 — the named inputs of the sub-network this node owns (see `BodyInputDescriptor`).
   * Only a node with `body` sockets declares them.
   */
  bodyInputs?: Record<string, BodyInputDescriptor>;
  /**
   * #1548 — this node type is a body-input leaf: inside a sub-network it stands for the
   * owner's input named by its `input` param (element `slot` of a `list` input), and its one
   * output's type is the type it accepts. Outside a cook it evaluates to its own default.
   */
  bodyInputLeaf?: true;
  /**
   * #396 — WHICH input carries the CHAIN: the spine a stack walks down, as opposed
   * to an ARGUMENT the graph wires and the stack steps past. Absent = this node is
   * not a chain node at all (a leaf producer, a poser, a sink).
   *
   * WHY IT HAS TO BE DECLARED RATHER THAN DERIVED. Basher is a Blender-shaped
   * modifier stack over a Houdini-shaped network, and the two references answer this
   * differently: Houdini makes input 0 the spine POSITIONALLY (inputs are ordered, so
   * no declaration is needed), while Blender's geometry-node graph has no spine at all
   * and its modifier stack is unary by construction — a second operand there is an
   * OBJECT POINTER, never a stack member. Our sockets are a NAMED record, so the
   * positional answer is unavailable, and we need the stack surface anyway. Naming the
   * spine is the one form that serves both: the stack reads it, the graph ignores it.
   *
   * The concept already existed — it was just spelled five times and declared nowhere:
   * `const TARGET = 'target'` in `operatorChain.ts` AND `operatorStack.ts`, a third
   * shape test in `sceneNodeActions.ts` (`'target' in def.inputs && 'out' in
   * def.outputs`), a fourth in `test-utils/splitKinds.ts`, and `exposeParams.ts`'s
   * `CHAIN_SOCKETS`, which names the concept out loud. Each was independently correct
   * while every operator happened to spell its spine `target`. The first operator with
   * a second same-typed input breaks that coincidence silently: it registers, connects
   * and evaluates, and every one of those five walkers keeps addressing whichever
   * socket is called `target` — measured, not predicted (see the spec).
   *
   * The type rule rides on this too. "An operator's output type equals its input type"
   * was only ever true of the SPINE; argument roles carry their own types and are
   * exempt. Stating the spine is what makes that sentence checkable.
   *
   * ── ns-2: THIS FIELD REPLACED `chainInput`, AND WHY IT IS A RECORD ─────────────────
   *
   * `chainInput` said one true thing about the category and left every OTHER property of
   * being an operator spelled per member: the bypass in 19 independent schema
   * declarations across two vocabularies, membership in seven hand-maintained lists,
   * which stack section an operator belongs to nowhere at all. The consolidation that
   * introduced `chainInput` stopped at the socket, and three feet away the next property
   * went on being copy-pasted. Widening the field to a RECORD is what makes the next
   * cross-cutting property a row here instead of an eighth thing to remember — scope, the
   * property this phase adds, is the first to arrive that way rather than by hand.
   *
   * OPTIONAL TO OPT IN, TOTAL ONCE OPTED IN. Absent still means "not a chain node".
   * Present means all four fields are declared, enforced at registration rather than by
   * type alone: every synthetic definition in the suite reaches `registerNodeType`
   * through an `as never`, `npm run typecheck` excludes test files, and vitest checks no
   * types at all — so a required field closes the omission only in production unless
   * something refuses at runtime.
   */
  chain?: ChainDeclaration;
  /**
   * #1814 — the input a STACK VIEW continues flat underneath this node, or `null` for "none":
   * the node is always a group, one route per input. Read it through `mainInputOfType`.
   *
   * THE RULE: the main input is the one socket holding the thing this node's output is a
   * version of, even when the type changes (a render pass of a `scene`). Peer operands (Mix,
   * Math), lists (Scene, a select) and generators with only side inputs (a material on a Box)
   * have none. It is never "the first input": Houdini's Blend CHOP has its weights there.
   *
   * NOT DECLARED BY AN OPERATOR. `chain.input` already answers this, and stating it twice is
   * two claims that can disagree, so `registerNodeType` refuses both. It is not `chain` itself
   * because declaring a chain makes a node an operator, with a lane and a stack section; a Clamp
   * continues a stack without being one.
   *
   * Absent on a node with inputs fails `mainInputDeclaration.gate.test.ts`; it is not required
   * at registration because the suite's synthetic definitions have no stack to be drawn in.
   */
  mainInput?: SocketId | null;
  /**
   * Pure functional evaluator. Must NOT read clocks, randomness, or globals
   * — V2/V3 enforced by lint in src/nodes/**. Time enters via a `Time` input
   * or via ctx for impure nodes only.
   *
   * ── `scope`: THE FOURTH ARGUMENT, AND WHY IT IS NOT IN `EvalCtx` (ns-2 step 9b) ──────
   *
   * The resolved component selection for THIS node, supplied by the evaluator for a node
   * whose {@link ChainDeclaration.scope} is `'source'` or `'target'` — the four scoped
   * operators — and for nobody else. It is `null` when the spine value has no component
   * domain to resolve against, which is a declared answer and not a failure.
   *
   * 🔴 IT IS A POSITIONAL ARGUMENT AND NOT A CONTEXT FIELD, DELIBERATELY. `EvalCtx` is
   * `{time}` and is shared by all 80 node types; widening it would make a PER-NODE datum
   * global, and the comment above it records that two fields were removed from there for
   * exactly that class of reason (#576). A node that declares no scope never receives one,
   * which is a statement a shared bag cannot make.
   *
   * Optional HERE because 76 of the 80 node types are not scoped operators and must not be
   * made to answer for a field that means nothing to them. It is REQUIRED on the four that
   * are, in their own signatures, plus a runtime refusal of `undefined` — because a
   * required parameter closes the omission only in production ([[H327]]: typecheck excludes
   * the test tier and vitest checks no types at all, so both gates are blind to the same
   * call site).
   */
  evaluate(
    params: P,
    inputs: ResolvedInputs,
    ctx: EvalCtx,
    scope?: ComponentSelection | null,
  ): O | Record<string, O>;
  /** Optional migration ladder: version N → N+1. */
  migrations?: Record<number, (oldParams: unknown) => unknown>;
  /**
   * P6 W4 — Inspector section convention (UI-SPEC §5.8 + §7.2). Lists
   * the section ids that apply to this node type, in display order.
   * The first entry is the *primary domain* (expanded by default);
   * subsequent entries default-collapse per §5.8.
   *
   * Loose `string[]` typing here keeps the DAG registry app-agnostic —
   * SectionId narrowing happens at the Inspector layer
   * (`src/app/inspectorSections.ts:isSectionId`). Nodes that omit
   * this field route to the raw-param fallback rendering (D-08 B).
   */
  inspectorSections?: readonly string[];
  /**
   * #1958 — params whose keys live INSIDE this node's own params, not in a `KeyframeChannel*`
   * node aimed at it. A pose layer's weight curve sits in its `channels` list, because a key on
   * an upstream node cannot reach through to the character on its own. Declared here so the
   * generic keying doors (the diamond, I, Auto-Key, the read) find the curve where it lives
   * instead of looking for a channel node that is never there.
   */
  ownKeys?: Readonly<Record<string, OwnKeyedParam>>;
  /**
   * #1927 — what a person reads an enum param's values as, where that differs from the stored
   * value: a pose layer's `additive` mode is Blender's Combine (its fold is Combine's, by type), so
   * it is shown as `combine` while files and the agent keep `additive`. Unlisted values show as
   * stored. Read through `optionLabelOf`, so every select and badge says the same word.
   */
  optionLabels?: Readonly<Record<string, Readonly<Record<string, string>>>>;
  /**
   * #394 (PLAN-3 P6) — where each of this node's params RENDERS: param key →
   * section id. Declared beside the schema, because "which card does this param
   * belong on?" is a property of the node, not of a central table.
   *
   * It replaces a ~190-line if-chain (`paramToSection`) in which every arm was
   * gated on the node's declared sections precisely so that the same key could
   * mean different things on different nodes. Three keys genuinely collide today
   * — `color` (light vs material), `lookAt` (transform vs camera vs light) and
   * `roll` (transform vs camera) — and a per-node table resolves them by
   * construction instead of by ordering the arms correctly.
   *
   * A param with no entry here is UNROUTED: it renders in the raw fallback
   * bucket, which is visible, not hidden. An entry naming a section this node
   * does not declare is also treated as unrouted rather than honoured — the row
   * would otherwise be grouped under a card that never renders and disappear
   * entirely. `paramHome.gate.test.ts` fails on such an entry, so the runtime
   * degradation is a backstop and not the plan.
   *
   * Loose `string` typing for the same reason `inspectorSections` above is
   * loose: it keeps the DAG registry app-agnostic. SectionId narrowing happens
   * at the Inspector layer (`src/app/inspectorSections.ts`).
   */
  home?: Readonly<Record<string, string>>;
  /**
   * #421/#424 — the ID-REFERENCE UNIVERSE: every param on this node type that
   * holds ANOTHER node's id. This is the half of the graph that does NOT travel
   * on edges (V57 edge-less sidecars: channels, constraints, drivers, strips),
   * so the edge walk — and `removeNode`'s "still consumed by" guard
   * (`ops.ts:143`) — is blind to it. Declaring it here gives whole-node ops ONE
   * index to consult instead of each site hand-maintaining a list that goes
   * stale at the next node kind (the trap #421 calls out).
   *
   * DELIBERATELY SEPARATE FROM `refParams` below. That field is an AUTHORING
   * surface: every entry renders an Inspector picker and removes the raw row
   * (NPanel.tsx:2881-2896/2903). "This param holds a node id" and "the user should
   * pick it from a dropdown" are different questions that only coincide on 6 of
   * the 24 id-holding params (counted by `src/nodes/idRefCensus.gate.test.ts`, which
   * also refuses an id-holding param that is not declared here — #1551). Folding them would (a) inject pickers nobody asked
   * for, (b) break `sourceTransform` — NodeRefField writes `{node}` wholesale
   * (NPanel.tsx:707), dropping the required `channel` — and (c) still not express
   * `Track.strips`, an ARRAY. Two concerns, two declarations.
   *
   * `path` is the param path, dot-notation for one level of nesting
   * (`sourceTransform.node`).
   *
   * `shape` is how the id is STORED:
   *   • 'id'     — a plain string param (`target`, `aimNode`, `curve`).
   *   • 'nested' — a string at `path` inside an object param (`sourceSpare.node`).
   *   • 'ref'    — a whole `{ node }` object param (`sourceTransformVec`).
   *   • 'idList' — an array of plain string ids (`Track.strips`).
   *   • 'keyed'  — a list of keys (`keyframes`) whose `value`s are ids exactly when this
   *                channel keys a param its `target` declares as an 'id' (a camera switch's
   *                `active`, whose keys are the film's cuts, #1669). Keyed text is otherwise
   *                text. Clearing a removed referent drops the keys naming it.
   *
   * `role` is what the reference MEANS, which decides what a delete does to it:
   *   • 'subject'  — this node is OWNED BY the referent and is meaningless without
   *                  it (a channel's `target`, a constraint's constrained object).
   *                  Delete the referent → delete THIS node.
   *   • 'argument' — this node merely POINTS AT the referent, which exists
   *                  independently and is usually shared (the curve a Follow-Path
   *                  follows, the Action a Strip plays, a controller Null).
   *                  Delete the referent → CLEAR the ref; this node survives, inert.
   *
   * Getting `role` wrong is destructive in one direction: marking a shared
   * referent 'subject' means deleting ONE library asset cascade-deletes every node
   * that used it. When unsure, 'argument' is the recoverable answer.
   *
   * `owns` is the OTHER DIRECTION. `role` answers "the referent was deleted — what
   * happens to me?"; `owns` answers "I was deleted — what happens to the referent?".
   * A param can need both: `Track.strips` drops a member when that Strip is deleted
   * (role: 'argument') AND takes its strips with it when the Track itself is deleted
   * (owns: true), because `Track.strips` is the only route to a Strip anywhere
   * (layeredChannels.ts:174). Absent = deleting this node leaves the referent alone,
   * which is right for every shared referent (a curve, an Action, a controller).
   */
  idRefs?: readonly {
    path: string;
    shape: 'id' | 'nested' | 'ref' | 'idList' | 'keyed';
    role: 'subject' | 'argument';
    owns?: true;
  }[];
  /**
   * Node-reference params — the general "pick a node" authoring surface (the
   * Blender object-picker / Houdini node-path-param idiom). Each entry names a
   * param that holds a reference to another node (e.g. a SampleGeometry's terrain,
   * a Solver's controller, a Follow-Path's curve). The Inspector renders a
   * `NodeRefField` dropdown for each — candidates filtered by `kind` — so the
   * relationship is authored through ONE general control instead of a bespoke
   * preset/picker per node type. Surfaced even when the ref is unset (an empty
   * picker), since an unset ref is absent (or an empty string) in live `node.params`.
   *
   * `kind` filters the candidate list: 'mesh' (geometry sources), 'transformable'
   * (a Null/scene object whose transform is read), 'curve' (a Curve the arc-length
   * sampler can consume), or 'any'. Loose typing keeps the DAG registry app-agnostic
   * — the Inspector owns the candidate resolution.
   *
   * `shape` is how the param STORES the reference:
   *   • 'ref' (default) — a `{ node: string }` object (SampleGeometry, Solver).
   *   • 'id'            — a plain string id (the constraint family: `TrackTo.aimNode`,
   *                       `FollowPath.curve`). These must stay strings because the
   *                       constraint enumeration compares them directly (`p.target`),
   *                       so the picker drives the raw id rather than wrapping it.
   */
  refParams?: Readonly<
    Record<
      string,
      { label?: string; kind: 'mesh' | 'transformable' | 'curve' | 'any'; shape?: 'id' | 'ref' }
    >
  >;
}

// ---------------------------------------------------------------------------
// In-memory Node (a record in the DAG)
// ---------------------------------------------------------------------------

// #291 (Epic 1 Inc 0) — a spare parameter is an ad-hoc, node-authored param that
// lives OUTSIDE the node's fixed per-type `paramSchema` (the Houdini "spare parms"
// model). Keeping it in a separate collection is deliberate: the fixed schema stays
// STRICT (an undeclared real-param key is still stripped/rejected — typos surface),
// while spare params are validated by this ONE shared schema. The `type` tag drives
// promotion UI (Inc 3) and viewport-handle mapping (Inc 4); `value` is loosely typed
// here and refined per handle/driver at the consumer.
// #294 (Inc 3) — `promoted` surfaces this spare param in the scene-wide Controllers
// dock (decision D-3). Optional so ABSENT = not promoted (the default) → bare/Inc-0
// projects serialize byte-identical, no migration. Toggled through the SAME
// `setSpareParam` op (the whole {type,value,promoted} is re-set), so promote/unpromote
// is undo-safe with the existing inverse — no new op type. The dock is a pure V34 view:
// it scans `node.spare` for `promoted === true` and edits the value back through
// `setSpareParam`; there is NO second store of promoted refs to keep in sync.
// #296 (S4) — the bespoke viewport-handle geometry (the Inc-4 `handle` field) is
// RETIRED in favour of the physical Null controller: a controller is a real scene
// object grabbed with the normal gizmo, and a param is driven from its transform
// channel (Blender's "Transform Channel" driver / Houdini `ch("../null/tx")`, V93).
// One controller idiom, not two. The spare dock + inspector spare authoring stay.
// #394 (PLAN-3 P7) — `home` is where a PROMOTED spare renders as an interface row in
// the inspector of the chain it drives. It is the promote twin of `NodeDefinition.home`
// (the per-node param→section table P6 landed), and it has to live HERE rather than
// there for one structural reason: a spare param is not a declared param of a type. It
// lives in `node.spare`, a bag explicitly disjoint from the fixed schema, so it never
// reaches `paramToSection` and inherits no routing. Promote must therefore say where the
// row goes, per instance, or the row has no home at all.
//
// ABSENT (and an unknown/undeclared section id) = UNROUTED, which is VISIBLE — the raw
// bucket, never a hidden row. Same degradation rule as `NodeDefinition.home`, and for the
// same reason: honouring a section that never renders would make the control VANISH,
// which is the one outcome a promoted interface element must not have.
//
// Optional, so every pre-P7 spare param serializes byte-identical — no migration, exactly
// as `promoted` (#294) was added. Loose `string` for the section, narrowed at the
// inspector layer (`isSectionId`), keeping the DAG registry app-agnostic like the two
// fields above it.
export const SpareParamSchema = z.object({
  type: z.enum(['float', 'int', 'bool', 'string', 'vec2', 'vec3']),
  value: z.unknown(),
  promoted: z.boolean().optional(),
  home: z
    .object({
      section: z.string(),
      order: z.number().optional(),
      label: z.string().optional(),
    })
    .optional(),
});
export type SpareParam = z.infer<typeof SpareParamSchema>;

export const NodeSchema = z.object({
  id: NodeIdSchema,
  type: NodeTypeIdSchema,
  version: z.number().int().nonnegative(),
  params: z.unknown(),
  // #291 — optional spare-param collection keyed by name. ABSENT when a node has
  // no spare params (the overwhelming default) so existing projects serialize
  // byte-identical — no migration needed (as `meta.hidden` was, #227 S4, until #1503).
  spare: z.record(z.string(), SpareParamSchema).optional(),
  inputs: z.record(SocketIdSchema, InputBindingSchema),
  meta: z
    .object({
      name: z.string().optional(),
      position: z.tuple([z.number(), z.number()]).optional(),
      // #1503 — no `hidden` here any more: visibility is the `viewport` and `render` params
      // (src/nodes/visibilityParams.ts). A saved `meta.hidden` migrates at load (v20 → v21).
      // #1122 — "this node's name is that node's name". While set, a change to the named
      // node's own name is copied onto `name` in the same state change (`applyOp`), so every
      // reader of `meta.name` stays true without learning about links. A director's rename
      // clears it. Absent (every node before #1122, and every node nobody linked) means the
      // name is fixed, which is what it always meant — so no project needs migrating. It
      // must be DECLARED here: an undeclared key is stripped by the save's own parse.
      nameFrom: NodeIdSchema.optional(),
    })
    .optional(),
});
export type Node = z.infer<typeof NodeSchema>;

// ---------------------------------------------------------------------------
// Op primitives (THESIS.md App. B)
// ---------------------------------------------------------------------------

export const OpAddNodeSchema = z.object({
  type: z.literal('addNode'),
  nodeId: NodeIdSchema,
  nodeType: NodeTypeIdSchema,
  params: z.unknown(),
  inputs: z.record(SocketIdSchema, InputBindingSchema).optional(),
  // #1672 — everything else a node holds, so `removeNode`'s inverse brings the node back whole.
  // Without them, undoing a delete returned the node without its name or user parameters.
  meta: NodeSchema.shape.meta,
  spare: NodeSchema.shape.spare,
});

export const OpRemoveNodeSchema = z.object({
  type: z.literal('removeNode'),
  nodeId: NodeIdSchema,
});

export const OpConnectSchema = z.object({
  type: z.literal('connect'),
  from: NodeRefSchema,
  to: NodeRefSchema,
  /**
   * Optional insertion position for list-cardinality sockets. Default
   * (omitted) appends to the end — preserves the P0 behavior. Drag-reorder
   * (P1, scene tree) sets this to the new sibling index. THESIS.md App. B
   * lists five Op types; this is a parameter on `connect`, not a sixth
   * type.
   */
  index: z.number().int().nonnegative().optional(),
  /**
   * Opt-in to displacing the edge already bound to a `single`-cardinality
   * socket (#759). Omitted, a connect onto an occupied single socket is
   * REFUSED and names the incumbent, because the silent replacement it used
   * to perform is indistinguishable from a connect onto an empty socket —
   * to a director wiring a second producer in, and to an agent proposing a
   * plan. Like `index`, this is a parameter on `connect`, not a sixth Op
   * type. Ignored for `list` sockets, which append.
   */
  replace: z.boolean().optional(),
});

export const OpDisconnectSchema = z.object({
  type: z.literal('disconnect'),
  from: NodeRefSchema,
  to: NodeRefSchema,
});

export const OpSetParamSchema = z.object({
  type: z.literal('setParam'),
  nodeId: NodeIdSchema,
  paramPath: z.string(),
  value: z.unknown(),
});

// #224 — rename. `meta.name` is the canonical user-facing label (what
// `nodeDisplayName`, the inspector header and the a11y summary resolve to:
// meta.name ?? id). It is NOT a param (it lives on `node.meta`, outside the
// per-type paramSchema), so renaming needs its own op rather than setParam.
// `name: undefined` CLEARS the override → the label falls back to the node id.
// #1122 — `nameFrom` links the name to another node's (see `NodeSchema.meta.nameFrom`). A
// setMeta WITHOUT it clears the link, because a name written without one is a name someone
// chose; the inverse carries the prior link back, so undoing a rename resumes following.
// #1562 — `position` places the node in the node view. A setMeta carrying it writes the
// position and nothing else (a name in the same op is refused), `null` clears it, and a setMeta
// without it leaves the position where it was — so every rename keeps meaning what it meant.
export const OpSetMetaSchema = z.object({
  type: z.literal('setMeta'),
  nodeId: NodeIdSchema,
  name: z.string().optional(),
  nameFrom: NodeIdSchema.optional(),
  position: z.tuple([z.number(), z.number()]).nullable().optional(),
});

// #1503 — there is no visibility op. Visibility is two params (`viewport`, `render`,
// src/nodes/visibilityParams.ts) on the node types the eye can hide, written by `setParam`
// (`setShownOp`, src/app/collections.ts). The `setHidden` op and `meta.hidden` it wrote (#227 S4)
// are retired; a project saved with `meta.hidden` migrates at load (format v20 → v21).

// #291 (Epic 1 Inc 0) — spare-param mutation. A dedicated op pair (not `setParam`)
// because spare params are validated by SpareParamSchema, NOT the node's fixed
// per-type paramSchema (which would strip them, the H28 mechanism). `setSpareParam`
// sets the WHOLE {type,value} under `key`; its inverse is either a `setSpareParam`
// back to the prior value (key existed) or a `removeSpareParam` (key was new).
export const OpSetSpareParamSchema = z.object({
  type: z.literal('setSpareParam'),
  nodeId: NodeIdSchema,
  key: z.string().min(1),
  param: SpareParamSchema,
});

export const OpRemoveSpareParamSchema = z.object({
  type: z.literal('removeSpareParam'),
  nodeId: NodeIdSchema,
  key: z.string().min(1),
});

// #1550 — which node the app draws (`scene`) and renders (`render`): Houdini's display and
// render flags. `ref: null` unbinds, which only the inverse of binding a name that was unbound
// needs. The socket must carry the type that output's readers take (`OUTPUT_SOCKET_TYPES`).
export const OpSetOutputSchema = z.object({
  type: z.literal('setOutput'),
  name: z.string(),
  ref: NodeRefSchema.nullable(),
});

/** #1550 — the named outputs a project has, and the socket type each one's readers take. */
export const OUTPUT_SOCKET_TYPES: Readonly<Record<string, string>> = {
  scene: 'Scene',
  render: 'RenderOutput',
};

export const OpSchema = z.discriminatedUnion('type', [
  OpAddNodeSchema,
  OpRemoveNodeSchema,
  OpConnectSchema,
  OpDisconnectSchema,
  OpSetParamSchema,
  OpSetMetaSchema,
  OpSetSpareParamSchema,
  OpRemoveSpareParamSchema,
  OpSetOutputSchema,
]);
export type Op = z.infer<typeof OpSchema>;

// An op paired with the inverse needed to undo it.
export interface InverseOp {
  forward: Op;
  inverse: Op;
}

// A transactional set of ops (Diff system, P2.5; structure ships in P0 so
// the agent surface fits without a refactor later).
export const DiffSchema = z.object({
  id: z.string(),
  description: z.string(),
  ops: z.array(
    z.object({
      forward: OpSchema,
      inverse: OpSchema,
    }),
  ),
  status: z.enum(['proposed', 'previewing', 'applied', 'rejected']),
  source: z.enum(['user', 'agent', 'macro']),
  timestamp: z.number(),
});
export type Diff = z.infer<typeof DiffSchema>;
