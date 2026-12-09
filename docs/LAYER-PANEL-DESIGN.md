# The layer panel: one contract for every chain (#1805)

Status: **approved by the user on 2026-12-03.** S0 (as S0a `f70f116c` and S0b `1188b118`) and S1
(`e39f1fa4`) are on main. S2 and S3 are built on `feat/1894-layer-contract`.

- **S2:** quiet rows, the toolbar on the selected row, a duplicate edit, and gates G3–G5. The
  Constraints card starts open on every type (user, 2026-12-03), so a step picked outside the stack
  frame keeps its toolbar on screen.
- **S3:** the mix bar under the list, read by `mixOf` and written by the planner's `mix` edit, plus
  the mix half of G5 and G6. A step's influence now lives only there: the Influence row the step's
  own section used to draw is retired, its diamond and its I-key moved into the bar. The Image lane
  offers the Image Layer's four blend modes, and registration checks that an `own` mix names a
  number amount and a mode taking every mode its lane offers (G1 for `own`). A pose layer declares
  no chain, so it shows no bar yet: that is #1927's, on these rows.
- **S4:** the "What changes this" section (built as #1940) already listed every lane on the object
  with a count, and each row opened the editor it is edited in. What it lacked was opening a whole
  stack: each lane's header is now a button that turns the frame to that stack on the object, or
  opens its drawer tab, with no row chosen. Drivers have no stack on the object, so their header
  opens the top driver.

All slices of this run are built. §2 below records the code as measured when this note was
written (2026-11-13), before those slices landed. The rules it builds on were decided by the user on
2026-11-12 and 2026-11-13 and are recorded in #1805, "The panel: one layer contract". This note
settles what those rules leave open: **where a layer's wrapper lives in the graph**, how the panel
reads it, and the tests that hold the code to the design.

## 1. What is decided already (not reopened here)

- A layer is a node (or node group) from T to T. A stack is layers chained on T, top row applied
  last (#1805; flip committed as `9f8742a7`).
- Every layer gets a wrapper: on/off, mix, amount, mask. T decides what mix and mask mean.
- The graph is what is saved. The panel is a view of it and edits it only through
  `planStackEdit`.
- Constraint influence is small nodes in the graph (Polar Split, three Mix, Combine, Multiply),
  absent while the influence is 1 (#1811; `src/core/dag/chainEdit.ts` header).
- The animation fold (`foldChannel`, `layeredChannels`) is untouched.

## 2. What the code holds today (measured 2026-11-13, `feat/1818-stack-cards` `9f8742a7`)

Measured through the registry (`listNodeTypes`, `mainInputOfType`, `operatorLaneOf`) by a
throwaway probe, over all **103** node types:

- **27** types take T on their main input and give T back on some output. **13** of them declare
  an operator chain (`ChainDeclaration`: spine, scope, bypass, section): 8 in section `modifier`
  (Armature, Array, Bevel, Capture, Component Group, Mask, Mirror, UV Project), 2 in `material`
  (Set Material, Material Override), Color Correct in `effect`, and `Transform` and
  `MaterialOverride` in `none`.
- **Constraint steps are a second, separate chain mechanism.** `TrackTo` and `FollowPath` declare
  no `ChainDeclaration`. They are `worldStep` nodes on the `constraints` chain, edited by
  `chainEdit.ts`, and their mute is a plain `muted` param.
- **The wrapper has three forms today, none declared:**
  - on/off: declared and read in one place for operators (`chain.bypass`, `chainBypass.ts`), but
    only by convention for constraint steps;
  - amount as **graph nodes**: constraint influence (`setInfluenceOps`, `StepBlend`);
  - amount as **params on the node**: on the composite branch `feat/1879-composite-chain`
    (`f97e0c40`), the Layer node's `opacity` and `blendMode`. (`MaterialOverrideOp.opacity` is
    not one: it is the material's own transparency, a value the override sets.)
  - "unset is not zero" already exists once: `MaterialOverrideOp.overridden`, the sparse set of
    the values an override actually authors (`MaterialOverriddenSet`).
- **The panel already branches on kinds.** `stackPanelModel.rowView` reads `def.worldStep` for
  its "constraint" tag and `row.blend` for influence: constraint-only knowledge inside the
  generic view.

So the generic panel exists, but what makes something a layer, and what its amount is, is spelled
three ways, and only one of them (bypass) is declared and checked.

## 3. The decision this note proposes

### 3.1 A layer is a node whose type declares a chain

One definition, in the registry: **a layer is a node type with a `ChainDeclaration`.** Its lane
(`operatorLaneOf`) is T. The constraint steps join it: `TrackTo` and `FollowPath` declare
`chain: { input: 'in', bypass: { kind: 'passthrough', param: 'muted' }, section: 'constraint', … }`.
This is a declaration only. How a chain evaluates (`chainBypass`, the world-step fold) does not
change.

### 3.2 The wrapper is declared, as bypass already is

The bypass precedent (`types.ts`, `BypassKind`): the declaration **names its own param**, and
registration checks it against the schema. The mix follows the same pattern:

```ts
type MixKind =
  // The layer's work is itself the blend: a Layer composites its picture over what is below, so
  // its opacity and blend mode are its own params (Photoshop, BlendShop, Ucupaint all keep them
  // on the layer: GROUND_TRUTH_LAYER_PANELS Stage 2).
  | { kind: 'own'; amount: string; mode?: string }
  // The lane wraps the step in small nodes the first time the amount leaves its default, and
  // removes nothing until asked (constraint influence, #1811). The panel edits the factor's
  // Value node, so a key or a wire on it works as on any number.
  | { kind: 'wrap' }
  // Nothing to mix: half of this step means nothing (a step that changes topology has no
  // "half way" between its input and output). The panel shows the amount dimmed, `why` as tooltip.
  | { kind: 'none'; why: string };
```

and one table per **lane**, the only place T-specific behaviour lives:

```ts
LAYER_LANES: Record<
  Lane,
  {
    modes: readonly string[]; // what the mix bar offers (Image: normal, add, …)
    wrap?: WrapBuilder; // builds the small nodes for kind 'wrap' (Matrix4: the polar blend)
    mask?: MaskKind; // #1892; absent = no mask column for this lane
  }
>;
```

**Why this and not one form for everything:**

- _All params_ reverses the #1811 decision, and a param cannot be fed by any node that outputs a
  number the way the factor socket can.
- _All wrapper nodes_ would empty the Image Layer: compositing its picture over what is below
  **is** its blend, so taking opacity out would leave a node that does nothing.
- The two forms are not two systems. Both name graph things, both are declared and checked at
  registration, and the panel reads them through one function (`mixOf`, §3.3).

### 3.3 The panel reads declarations, never kinds

A new pure module, `layerView.ts`, replaces the kind-specific parts of `rowView`:

```ts
layerOf(state, row) → {
  lane, muted, canMute,
  mix: { amount: number | 'wired', mode?: string, modes, dimmed?: why },
  badge: string | null,              // only when amount/mode/mute is not the default
}
```

`StackPanel` draws rows, the toolbar, the mix bar and the settings from `layerOf` alone. It
never names a node type and never reads `worldStep`, `blend` or a lane by name.

## 4. The tests that hold the code to this design

Each is written before the code it guards, and each is shown to fail by a mutation.

| #   | Gate                                                                                                                                                                            | Fails when                                                      |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| G1  | Every `ChainDeclaration` declares a `mix`; registration refuses a missing one or one naming a param the schema lacks (as for `bypass`)                                          | a new operator lands with no mix, or names `opacty`             |
| G2  | `LAYER_LANES` covers every lane any chain declarer stands on                                                                                                                    | an operator lands on a lane with no entry                       |
| G3  | `StackPanel.tsx` and `layerView.ts` name no registered node type and read no `worldStep` / `blend` / lane literal                                                               | a kind-specific branch comes back into the panel                |
| G4  | `StackPanel.tsx` changes the graph only through `planStackEdit`: its one `dispatchAtomic` call carries a plan's ops                                                             | the panel writes the graph its own way                          |
| G5  | Census: every chain declarer, placed in a chain fixture, draws one row with the toolbar and a mix bar matching its declaration (`own` editable, `wrap` editable, `none` dimmed) | a layer kind renders differently from the contract              |
| G6  | The order and blend controls exist only in `StackPanel`; every component that mounts it passes a chain lane                                                                     | a set, tree or timeline panel grows order arrows or a blend bar |

## 5. Slices (each its own commit, each gated: unit tier + its touched e2e one spec at a time)

| #   | Commit                                                                                                                                                                                  | Gates                             |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- |
| S0  | `MixKind` on `ChainDeclaration` + `LAYER_LANES`; every declarer declares its mix; constraint steps gain a `ChainDeclaration`                                                            | G1, G2; operator censuses updated |
| S1  | `layerView.ts`; `rowView` loses its `worldStep` / `blend` branches                                                                                                                      | G3                                |
| S2  | Layout: quiet rows (icon, name, eye), toolbar column on the selected row (up, down, add, delete, duplicate), the selected layer's settings under the list, badges only for non-defaults | G4, G5 (rows/toolbar)             |
| S3  | Mix bar: the selected layer's mode and amount, from `mixOf`                                                                                                                             | G5 (mix), G6                      |
| S4  | "What changes this object": read-only stage row with counts, opening each stack                                                                                                         | —                                 |

Not in this run, each needing its own issue: mask (#1892), presets, solo, use-baked, groups,
multi-channel layers.

## 6. Coordination

- **S0 touches the operator censuses** (chainSpine, operatorChainDeclaration, operatorLane,
  operatorBypass, operatorBypassHonouring, operatorScopeHonouring, idRefCensus), which
  `feat/1879-composite-chain` also changes (Layer, 13 → 14). Whichever branch merges second
  re-reads those diffs. The Layer declares `mix: { kind: 'own', amount: 'opacity', mode:
'blendMode' }`.
- **StackPanel's props have one owner.** The Video panel (#1879 step 3) builds on `9f8742a7`;
  props are agreed before either side adds one.

## 7. Decided (2026-12-03)

1. The wrapper form in §3.2, declared, with `own` / `wrap` / `none`: approved.
2. Constraint steps joining `ChainDeclaration` (§3.1): approved, and already landed as S0b.
3. Merge order: this work lands before the rest of the composite branch (#1879), which re-reads
   the operator-census diffs when it rebases.
