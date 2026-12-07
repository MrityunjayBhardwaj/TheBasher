// Node-type registry. Agent-introspectable: every registered type's schema
// is reachable as JSON for tool-surface generation (P2.5).
//
// REF: THESIS.md §6 ("Eighty percent of Basher is node definitions"), §20
// (tool surface).

import type {
  InputDescriptor,
  LayerLane,
  NodeDefinition,
  NodeTypeId,
  OperatorSection,
  SocketId,
  SocketTypeName,
} from './types';
import { z } from 'zod';
import { operatorLaneOf } from './operatorLane';
import { acceptedTypes, inputAccepts } from './socketMembership';

const registry = new Map<NodeTypeId, NodeDefinition>();

/**
 * Reject a degenerate accepted-type SET at the moment of registration (#614).
 *
 * `AcceptedTypeSet` already makes an empty or one-element set a compile error, so this
 * looks redundant and is not: EVERY synthetic definition in the suite reaches
 * `registerNodeType` through an `as never` cast, which erases the tuple constraint
 * entirely. The type covers the ~80 hand-written production declarations; this covers
 * everything the tests mint, which is where a malformed set is actually likely to appear.
 *
 * Distinctness is checked HERE and nowhere else, because it cannot be said in a type at
 * all. A duplicate is harmless to `inputAccepts` and shows up only in a rejection message
 * reading `Number|Number`, which is precisely the kind of defect that survives forever.
 *
 * Throwing at registration rather than gating in a test is deliberate: registration runs
 * once per type at boot, the author is present, and a node that cannot describe what it
 * accepts should not enter the registry at all.
 */
function assertInputDescriptors(def: NodeDefinition): void {
  for (const [socket, desc] of Object.entries(def.inputs)) {
    // #1716 — still-or-frames is a fact about images; on any other input nothing would read it.
    if (desc.takes !== undefined && !inputAccepts(desc, 'Image')) {
      throw new Error(
        `registerNodeType(${def.type}): input '${socket}' declares \`takes\` (still or frames) ` +
          `but does not accept Image. Only an Image input has a still or a run of frames to take.`,
      );
    }
    if (!Array.isArray(desc.type)) continue;
    const set = desc.type as readonly string[];
    if (set.length < 2) {
      throw new Error(
        `registerNodeType(${def.type}): input '${socket}' declares a set of ${set.length} ` +
          `type(s). A set needs at least two members — write \`type: '<T>'\` for a single type.`,
      );
    }
    const dupes = set.filter((t, i) => set.indexOf(t) !== i);
    if (dupes.length > 0) {
      throw new Error(
        `registerNodeType(${def.type}): input '${socket}' repeats ${[...new Set(dupes)].join(', ')} ` +
          `in its accepted-type set (${set.join('|')}).`,
      );
    }
  }
}

/**
 * Refuse a partial or unbacked chain declaration at the moment of registration (ns-2).
 *
 * ── WHY AT RUNTIME, WHEN THE FIELDS ARE ALREADY REQUIRED BY THE TYPE ──────────────────
 *
 * Measured, and it has bitten twice in two consecutive steps of one earlier wave: a
 * required parameter closes the omission only in PRODUCTION. `npm run typecheck` excludes
 * `*.test.ts`, vitest strips types without checking them, and every synthetic definition
 * in the suite reaches this function through an `as never` that erases the interface
 * entirely. So the ~80 hand-written declarations are covered by the type and everything
 * the tests mint — which is where a malformed declaration is actually likely to appear —
 * is covered by nothing at all unless it is refused here.
 *
 * ── THE SECOND REFUSAL IS THE ONE THAT MAKES `bypass.param` MEAN ANYTHING ─────────────
 *
 * A `passthrough` naming a param no schema declares is precisely the failure this phase
 * exists to end, one level up: a declaration that reads correctly and is honoured by
 * nobody, because the read of `params[name]` comes back `undefined` and `undefined` is
 * falsy, so the operator is simply never bypassed and nothing anywhere says so. Checking
 * the name against the schema at registration is what lets the single application site
 * downstream read the field as a CHECKED read rather than an unchecked cast.
 */
/**
 * The LANE each offered stack runs on. `'none'` is absent deliberately: it means no stack
 * offers this operator, which constrains nothing about the type flowing through it — the
 * two scene-lane wrappers declare it and stand on `SceneObject`, and a future unoffered
 * operator could stand anywhere. Constraining `'none'` would be inventing a rule to make a
 * table look complete.
 */
const SECTION_LANE: Readonly<Partial<Record<OperatorSection, SocketTypeName>>> = {
  modifier: 'ObjectData',
  material: 'ObjectData',
  effect: 'Image',
  layer: 'Image',
  // #1894 S0b — the constraint stack runs on the `Matrix4` lane: a Track-To / Follow-Path step's
  // spine (`in`) carries the world transform coming up the chain. The step still RENDERS through
  // `worldStepFold` (it keeps `worldStep: true`); this entry only lets the shared panel find it.
  constraint: 'Matrix4',
};

/**
 * #1894 — what each LANE offers a layer that stands on it: the blend modes, and whether the lane
 * wraps a step in small nodes for influence. One entry per lane a chain declarer stands on today
 * (`operatorLane.gate.test.ts`'s `laneMap`): the three current lanes offer no modes and do not
 * wrap, because none of their declarers blends — the wrap builder belongs to the constraint lane
 * (S0b adds `Matrix4`), and offered modes to an `own`-mix layer (the Image Layer, #1879).
 *
 * #1894 S0b — G2 COMPLETE. The constraint `Matrix4` lane joins here in the same commit that makes
 * Track To / Follow Path chain declarers on it, so `LAYER_LANES` now covers every lane a chain
 * declarer stands on. It `wraps: true` — the constraint-influence blend lives in small nodes
 * around the step (#1811, `stackTree.ts`), which is exactly what `wrap` names; it offers no modes
 * because influence is a scalar, not a choice of blend mode.
 *
 * #1927 — the `PosedSkeleton` pose lane. A `PoseLayer` declares a chain on its `pose` spine
 * (`PosedSkeleton` in, `PosedSkeleton` out); at P0 it stood here by its main input instead, before
 * it declared one. It is the OPPOSITE of the constraint lane on both axes, and that is not a
 * coincidence: it `wraps: false` because a pose layer's weight is NOT built into small graph nodes around a step —
 * it is the layer's OWN `weight` param overlaid by its in-node keyed `weight` channel, folded
 * inside `PoseLayer.evaluate` (`poseLayerWeightOf`/`weightOf`), so `row.blend` is null and there is
 * nothing to wrap. For the same reason it DOES offer `modes` (`override`/`additive`/`ik`, mirroring
 * `POSE_LAYER_MODES`): an `own`-mix layer names its mode in its own params, which is exactly the
 * kind of lane the comment above says offered modes. Pinned against `POSE_LAYER_MODES` by the gate.
 */
export const LAYER_LANES: Readonly<Partial<Record<SocketTypeName, LayerLane>>> = {
  ObjectData: { modes: [], wraps: false },
  SceneObject: { modes: [], wraps: false },
  // #1894 S3 — the Image Layer is the lane's `own`-mix layer: the modes it composites with
  // (`LAYER_BLEND_MODES` in `nodes/Layer.ts`; registration checks each parses as its `blendMode`).
  Image: { modes: ['normal', 'add', 'multiply', 'screen'], wraps: false },
  Matrix4: { modes: [], wraps: true },
  PosedSkeleton: { modes: ['override', 'additive', 'ik'], wraps: false },
};

/**
 * #1894 S3 (G1) — an `own` mix names params, as a passthrough bypass does, so registration holds
 * them to the schema: the amount is a number param, the mode a param, and every mode the lane
 * offers parses as that param. Otherwise the mix bar would offer a mode the layer refuses, or
 * edit an amount nothing reads — silently, the way a misspelled bypass never bypassed.
 */
function assertOwnMix(def: NodeDefinition): void {
  const mix = def.chain?.mix;
  if (mix?.kind !== 'own') return;
  type Field = { safeParse?: (v: unknown) => { success: boolean } } | undefined;
  const shape = paramFieldsOf(def) as Record<string, Field> | null;
  const amount = shape?.[mix.amount];
  if (typeof amount?.safeParse !== 'function' || !amount.safeParse(0.5).success) {
    throw new Error(
      `registerNodeType(${def.type}): chain.mix names amount '${mix.amount}', which this node's ` +
        `paramSchema does not declare as a number. The mix bar would edit a value nothing reads.`,
    );
  }
  const mode = shape?.[mix.mode];
  const lane = operatorLaneOf(def);
  const offered = (lane ? LAYER_LANES[lane]?.modes : undefined) ?? [];
  const refused = offered.filter(
    (m) => typeof mode?.safeParse !== 'function' || !mode.safeParse(m).success,
  );
  if (mode === undefined || offered.length === 0 || refused.length > 0) {
    throw new Error(
      `registerNodeType(${def.type}): chain.mix names mode '${mix.mode}', but ` +
        (mode === undefined
          ? `this node's paramSchema does not declare it.`
          : offered.length === 0
            ? `its lane '${lane}' offers no modes (LAYER_LANES).`
            : `it refuses the lane's mode(s) ${refused.join(', ')}.`) +
        ` The mix bar offers the lane's modes, so each must be one the layer takes.`,
    );
  }
}

function assertChainDeclaration(def: NodeDefinition): void {
  const chain = def.chain;
  if (chain === undefined) return; // not an operator — the one legal way to say nothing

  const missing = (['input', 'scope', 'bypass', 'section', 'mix'] as const).filter(
    (field) => chain[field] === undefined,
  );
  if (missing.length > 0) {
    throw new Error(
      `registerNodeType(${def.type}): chain declaration is missing ${missing.join(', ')}. ` +
        `A chain is optional to declare and TOTAL once declared — being an operator is one ` +
        `claim, not five independent ones.`,
    );
  }

  // THE THIRD REFUSAL (ns-2 step 5) — the spine must name a declared input of SINGLE
  // cardinality. A bypass hands back "the value that arrived on the spine", so a spine
  // naming a socket the node does not declare has no value to hand back, and one of list
  // cardinality would hand back an ARRAY where the output socket promises one value. Both
  // are silent: the first passes `undefined` downstream, the second a shape nothing
  // branches on. This is the precondition the single application site rests on, so it is
  // enforced here rather than assumed there.
  const spine = (def.inputs as Record<string, { cardinality?: string } | undefined> | undefined)?.[
    chain.input
  ];
  if (spine === undefined) {
    throw new Error(
      `registerNodeType(${def.type}): chain.input names socket '${chain.input}', which this ` +
        `node does not declare as an input. A stack walking that spine finds nothing.`,
    );
  }
  if (spine.cardinality !== 'single') {
    throw new Error(
      `registerNodeType(${def.type}): chain.input names socket '${chain.input}', which has ` +
        `'${spine.cardinality}' cardinality. A spine carries ONE value — it is what a bypass ` +
        `hands back and what a stack walks down — so it cannot be a list socket.`,
    );
  }

  // THE SIXTH REFUSAL (ns-2 step 9b) — a SCOPED spine must carry `ObjectData`, and only
  // `ObjectData`.
  //
  // The evaluator resolves a component selection from the spine value and hands it to
  // `evaluate`, and the resolver takes an `ObjectData` because components are a property of
  // mesh data. That is a premise the hand-off rests on, so it is enforced where the author
  // is present rather than asserted by a cast at the single call site ([[V201]]: enforce the
  // READER's premises at registration).
  //
  // Membership is not enough — a UNION socket accepting `ObjectData | Image` would satisfy
  // "accepts ObjectData" and still deliver an `Image` at runtime, which is the silent half.
  // The declaration has to be exact. Scene- and image-lane operators are unaffected: their
  // honest answer is `scope: {kind:'unscoped', why:'no-component-domain'}`, which is the
  // member that exists for precisely this.
  if (chain.scope.kind === 'source' || chain.scope.kind === 'target') {
    const spineDesc = (def.inputs as Record<string, InputDescriptor | undefined> | undefined)?.[
      chain.input
    ];
    const accepted = spineDesc === undefined ? [] : acceptedTypes(spineDesc);
    if (accepted.length !== 1 || accepted[0] !== 'ObjectData') {
      throw new Error(
        `registerNodeType(${def.type}): chain.scope is '${chain.scope.kind}', so the evaluator ` +
          `resolves a component selection from the spine — but spine socket '${chain.input}' ` +
          `accepts ${accepted.join('|')}, not ObjectData alone. Components are a property of ` +
          `mesh DATA; declare scope {kind:'unscoped', why:'no-component-domain'} if this ` +
          `operator's spine carries something else.`,
      );
    }
  }

  // THE FIFTH REFUSAL (ns-2 step 7) — an offered SECTION must match the operator's LANE.
  //
  // This is what lets `section` be the SOLE membership claim. Step 7 deletes
  // `MODIFIER_NODE_TYPES`, `EFFECT_NODE_TYPES` and both "+ Add" menus and derives all four
  // from this one field, so the field now decides which stack offers an operator — and a
  // stack that offers a member it cannot actually carry is the lying label this project has
  // paid for three times. `EFFECT_NODE_TYPES`'s own comment already asserted the rule in
  // prose (*"a typed `target: Image` / `out: Image` operator"*); nothing enforced it.
  //
  // 🔴 IT IS A REFUSAL AND NOT A CONJUNCT ON THE PREDICATE, AND THAT IS THE WHOLE POINT.
  // Writing `section === 'effect' && lane === 'Image'` into `isEffectNode` would make a
  // mis-declared operator fall silently out of its own stack — the same silent omission,
  // moved one file over, which is exactly what disqualified deriving membership from
  // `inspectorSections`. Refused here, the author is told at the one moment they are
  // present, and every reader downstream may trust the field alone.
  const expectedLane = SECTION_LANE[chain.section];
  if (expectedLane !== undefined) {
    const lane = operatorLaneOf(def);
    if (lane !== expectedLane) {
      throw new Error(
        `registerNodeType(${def.type}): chain.section is '${chain.section}', which is offered ` +
          `by a stack that carries '${expectedLane}', but this operator's lane is ` +
          `${lane === null ? 'undefined (its spine and its `out` socket disagree)' : `'${lane}'`}. ` +
          `A stack cannot offer a member it cannot carry — declare the matching sockets, or ` +
          `declare section 'none' if no stack should offer it.`,
      );
    }
  }

  assertOwnMix(def);

  if (chain.bypass.kind !== 'passthrough') return;
  const param = chain.bypass.param;
  const shape = paramFieldsOf(def);
  if (shape === null) {
    throw new Error(
      `registerNodeType(${def.type}): chain.bypass names param '${param}', but this node's ` +
        `paramSchema is not an object schema, so nothing can carry it.`,
    );
  }
  if (!Object.prototype.hasOwnProperty.call(shape, param)) {
    throw new Error(
      `registerNodeType(${def.type}): chain.bypass names param '${param}', which this node's ` +
        `paramSchema does not declare. A bypass reading an absent param reads undefined, ` +
        `which is falsy — the operator would simply never bypass, silently.`,
    );
  }
  // AND IT MUST BE A BOOLEAN (ns-2 step 5). Step 4 checked only that the NAME exists,
  // while step 5's single application site reads it strictly (`=== true`) — so a param
  // declared under the right name holding, say, a string would type-check, register
  // cleanly, and never bypass. The same silent failure the name check closed, one field
  // over. Asked BEHAVIOURALLY rather than by reading zod's internals, which are a private
  // shape that changes between versions: does this field accept both booleans and reject
  // something that is not one?
  const field = shape[param] as { safeParse?: (v: unknown) => { success: boolean } } | undefined;
  const boolean =
    typeof field?.safeParse === 'function' &&
    field.safeParse(true).success &&
    field.safeParse(false).success &&
    !field.safeParse('not-a-boolean').success;
  if (!boolean) {
    throw new Error(
      `registerNodeType(${def.type}): chain.bypass names param '${param}', which this node's ` +
        `paramSchema does not declare as a boolean. The bypass is read strictly, so a ` +
        `non-boolean param would register cleanly and never bypass, silently.`,
    );
  }
}

/**
 * A node definition's declared parameter FIELDS, or `null` when the schema cannot carry any.
 *
 * ── WHY THIS EXISTS, AND WHY `null` IS NOT `{}` ───────────────────────────────────────
 *
 * This used to be spelled inline, as `(def.paramSchema as unknown as { shape?: ... }).shape`,
 * at eight sites — one in production and seven in gates. The cast never fails. Handed a
 * schema that is not an object schema it yields `undefined`, and a gate that reads that as
 * an empty field map reports a clean answer having examined NOTHING. Seven copies is seven
 * places for that vacuity to appear, and it had already grown by one since it was counted.
 *
 * So the two answers are separated here, once:
 *
 *     `{}`   — readable, and it declares no fields.
 *     `null` — NOT READABLE. The caller must not treat this as "no fields".
 *
 * ── WHAT COUNTS AS READABLE, MEASURED ────────────────────────────────────────────────
 *
 * `instanceof z.ZodObject` rather than a duck-typed `.shape`, and the difference is the
 * whole point. Measured on this repo's zod:
 *
 *     z.object({...})                  instanceof ✓   — the ordinary case
 *     z.object({...}).passthrough()    instanceof ✓   — no registered node does (#1572)
 *     z.object({...}).refine(...)      instanceof ✗   — and `.shape` is `undefined`
 *     z.object({...}).transform(...)   instanceof ✗   — likewise
 *     z.union([...])                   instanceof ✗   — likewise
 *
 * The bottom three are exactly the schemas the old cast answered `undefined` for. They are
 * not hypothetical shapes: an object-wide refinement is the natural way to express a
 * cross-field constraint, so the first node that needs one would have silently emptied
 * every gate that reads it.
 *
 * The same `instanceof` test was already the correct spelling at `src/app/promoteParam.ts`;
 * this is that answer moved somewhere the gates can share it rather than a new one.
 */
export function paramFieldsOf(
  def: Pick<NodeDefinition, 'paramSchema'>,
): Record<string, unknown> | null {
  const schema: unknown = def.paramSchema;
  return schema instanceof z.ZodObject ? (schema.shape as Record<string, unknown>) : null;
}

/**
 * #1570 — refuse a body-input declaration nothing would honour (#1548).
 *
 * `bodyInputs` names the inputs of the sub-network a node owns, and `bodyInputLeaf` marks a
 * type that reads one by name. Each is read far from where it is declared
 * (`bodyInputLeavesOf`, `subnetworks.ts`), and each mistake below fails the same way: the
 * leaf is not bound, it reads its default, and nothing says so. So they are refused here,
 * where the type is named, as `assertChainDeclaration` does for the chain.
 */
function assertBodyInputDeclarations(def: NodeDefinition): void {
  if (def.bodyInputs && !Object.values(def.inputs).some((d) => d.body === true)) {
    throw new Error(
      `registerNodeType(${def.type}): declares bodyInputs (${Object.keys(def.bodyInputs).join(', ')}) ` +
        'but has no input marked `body: true`, so it owns no sub-network to bind them in.',
    );
  }
  // #1574 — a list input says which of the owner's list sockets gives its length, so a leaf's
  // slot can be told apart from one nothing fills. A single input has no length to state.
  for (const [name, want] of Object.entries(def.bodyInputs ?? {})) {
    const sizer = want.sizedBy === undefined ? undefined : def.inputs[want.sizedBy];
    const why =
      want.cardinality !== 'list'
        ? want.sizedBy !== undefined
          ? 'it is a single value, which has no length'
          : null
        : want.sizedBy === undefined
          ? 'a list input must say which input gives its length (`sizedBy`)'
          : !sizer
            ? `it has no input socket "${want.sizedBy}"`
            : sizer.cardinality !== 'list'
              ? `"${want.sizedBy}" carries one value, so it cannot give a length`
              : null;
    if (why) {
      throw new Error(
        `registerNodeType(${def.type}): the sub-network input "${name}" is sized wrongly: ${why}.`,
      );
    }
  }
  // #1357 — a stateless owner has no seam to bind its sub-network: the evaluator binds each
  // named input to the owner's own socket of that name (`evaluator.ts`). So the name must be one
  // of its sockets, outside the body, carrying one value of the declared type.
  if (def.bodyInputs && def.stateful !== true) {
    for (const [name, want] of Object.entries(def.bodyInputs)) {
      const socket = def.inputs[name];
      const why = !socket
        ? 'it has no input socket of that name'
        : socket.body === true
          ? 'that socket is a body socket'
          : socket.type !== want.type
            ? `that socket carries ${String(socket.type)}, not ${want.type}`
            : socket.cardinality !== 'single' || want.cardinality !== 'single'
              ? 'only a single-value input can be bound this way'
              : null;
      if (why) {
        throw new Error(
          `registerNodeType(${def.type}): declares the sub-network input "${name}", which a ` +
            `node that is not stateful reads from its own "${name}" input, but ${why}.`,
        );
      }
    }
  }
  if (!def.bodyInputLeaf) return;
  const outputs = Object.keys(def.outputs);
  if (outputs.length !== 1) {
    throw new Error(
      `registerNodeType(${def.type}): a body-input leaf has exactly one output, whose type is ` +
        `the input type it reads; this declares ${outputs.length} (${outputs.join(', ') || 'none'}).`,
    );
  }
  if (Object.keys(def.inputs).length > 0) {
    throw new Error(
      `registerNodeType(${def.type}): a body-input leaf takes its value from its owner, so it ` +
        `has no inputs of its own; this declares ${Object.keys(def.inputs).join(', ')}.`,
    );
  }
  const fields = paramFieldsOf(def);
  if (!fields || !('input' in fields)) {
    throw new Error(
      `registerNodeType(${def.type}): a body-input leaf names the input it reads in an ` +
        "`input` param, and this type's params have none.",
    );
  }
}

export function registerNodeType<P, O>(def: NodeDefinition<P, O>): void {
  if (registry.has(def.type)) {
    throw new Error(`Node type already registered: ${def.type}`);
  }
  assertDefinition(def as unknown as NodeDefinition);
  registry.set(def.type, def as unknown as NodeDefinition);
  epoch++;
}

function assertDefinition(def: NodeDefinition): void {
  assertInputDescriptors(def);
  assertChainDeclaration(def);
  assertMainInput(def);
  assertBodyInputDeclarations(def);
  assertOwnKeys(def);
  assertOptionLabels(def);
}

/**
 * #1958 — a curve a node keeps for a param must be for a param it has: otherwise the diamond and I
 * would key a curve under a name nothing reads, and the read would show a value nothing renders.
 */
/** #1927 — the word an enum value is shown as (`NodeDefinition.optionLabels`), else the value. */
export function optionLabelOf(type: string | undefined, param: string, value: string): string {
  return (type ? getNodeType(type)?.optionLabels?.[param]?.[value] : undefined) ?? value;
}

/** #1927 — an option label must name a value its param takes, or it labels nothing anyone sees. */
function assertOptionLabels(def: NodeDefinition): void {
  type Field = { safeParse?: (v: unknown) => { success: boolean } } | undefined;
  const shape = paramFieldsOf(def) as Record<string, Field> | null;
  for (const [param, labels] of Object.entries(def.optionLabels ?? {})) {
    const field = shape?.[param];
    const refused = Object.keys(labels).filter(
      (v) => typeof field?.safeParse !== 'function' || !field.safeParse(v).success,
    );
    if (refused.length > 0) {
      throw new Error(
        `registerNodeType(${def.type}): optionLabels.${param} labels ${refused.join(', ')}, which ` +
          `the param does not take. The label would never be shown.`,
      );
    }
  }
}

function assertOwnKeys(def: NodeDefinition): void {
  const own = Object.keys(def.ownKeys ?? {});
  if (own.length === 0) return;
  const shape = paramFieldsOf(def) as Record<string, unknown> | null;
  const missing = own.filter((param) => shape?.[param] === undefined);
  if (missing.length > 0) {
    throw new Error(
      `registerNodeType(${def.type}): ownKeys names ${missing.join(', ')}, which this node's ` +
        `paramSchema does not declare. A key there would be a curve nothing reads.`,
    );
  }
}

/** #1814 — a main input is ONE socket that is always there, or a stack has nothing to continue. */
function assertMainInput(def: NodeDefinition): void {
  const main = def.mainInput;
  if (main === undefined) return;
  if (def.chain) {
    throw new Error(
      `registerNodeType(${def.type}): declares both chain and mainInput. An operator's main ` +
        `input IS chain.input; stating it twice is two claims that can disagree.`,
    );
  }
  if (main === null) return;
  const socket = def.inputs?.[main];
  if (socket === undefined) {
    throw new Error(
      `registerNodeType(${def.type}): mainInput names socket '${main}', which this node does ` +
        `not declare as an input.`,
    );
  }
  if (socket.cardinality !== 'single') {
    throw new Error(
      `registerNodeType(${def.type}): mainInput names socket '${main}', which has ` +
        `'${socket.cardinality}' cardinality. A stack continues through one wire; a list is ` +
        `routes, so this node has no main input (null).`,
    );
  }
  if (socket.available !== undefined) {
    throw new Error(
      `registerNodeType(${def.type}): mainInput names socket '${main}', which only exists under ` +
        `some params, so the stack would lose its continuation in the others. Declare null.`,
    );
  }
}

// ── #1647 — a type a project defines can be replaced and removed ────────────────
//
// A template's definition is a node type (#1557), registered from the project's library when
// the project loads. Editing what it declares replaces the type, and opening another project
// removes it. A built-in type is never replaced or removed, so a library can't shadow `Solver`.
// Each moves the epoch, which is how everything worked out from a type and kept beside a graph
// (`subnetworks.ts`, `idRefSweep.ts`, the evaluator's leaf feeds, the Solver's replay history)
// learns that the answer was worked out under another definition.

const defined = new Set<NodeTypeId>();

/** Register `def`, or replace the type of that name if it was itself defined here. */
export function defineNodeType<P, O>(def: NodeDefinition<P, O>): void {
  if (registry.has(def.type) && !defined.has(def.type)) {
    throw new Error(`Node type "${def.type}" is built in, so a definition can't replace it`);
  }
  assertDefinition(def as unknown as NodeDefinition);
  registry.set(def.type, def as unknown as NodeDefinition);
  defined.add(def.type);
  epoch++;
}

/** Remove a type registered with `defineNodeType`. */
export function undefineNodeType(type: NodeTypeId): void {
  if (!defined.has(type)) {
    throw new Error(
      registry.has(type)
        ? `Node type "${type}" is built in, so it can't be removed`
        : `No defined node type "${type}" to remove`,
    );
  }
  registry.delete(type);
  defined.delete(type);
  epoch++;
}

/** Whether `type` was registered with `defineNodeType`. */
export function isDefinedNodeType(type: NodeTypeId): boolean {
  return defined.has(type);
}

/** Changes whenever the set of registered types does, so an answer derived from a node's type
 *  and kept beside a graph (#1583) can tell it was derived under other definitions. */
let epoch = 0;
export function registryEpoch(): number {
  return epoch;
}

export function getNodeType(type: NodeTypeId): NodeDefinition | undefined {
  return registry.get(type);
}

/**
 * #1814 — the socket a stack view continues flat under a node of `type`: its operator spine or
 * its declared `mainInput`. `null` is a declared "none" (or no inputs to continue through);
 * `undefined` is "nobody said", which the gate refuses for a shipped type, and a reader must not
 * guess past.
 */
export function mainInputOfType(type: NodeTypeId): SocketId | null | undefined {
  const def = registry.get(type);
  if (!def) return undefined;
  if (def.chain) return def.chain.input;
  if (def.mainInput !== undefined) return def.mainInput;
  return Object.keys(def.inputs ?? {}).length === 0 ? null : undefined;
}

export function requireNodeType(type: NodeTypeId): NodeDefinition {
  const def = registry.get(type);
  if (!def) throw new Error(`Unknown node type: ${type}`);
  return def;
}

export function listNodeTypes(): NodeTypeId[] {
  return [...registry.keys()].sort();
}

export function snapshotRegistry(): Record<NodeTypeId, NodeDefinition> {
  return Object.fromEntries(registry);
}

/** Test-only: clear and re-seed the registry. Never call from app code. */
export function __resetRegistryForTests(): void {
  registry.clear();
  defined.clear();
  epoch++;
}
