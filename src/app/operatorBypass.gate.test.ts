// ns-2 step 3 — THE BYPASS AND THE MEMBERSHIP LISTS, pinned exactly, each figure carrying
// the population it was counted over.
//
// ── WHY EVERY NUMBER HERE NAMES ITS POPULATION ────────────────────────────────────────
//
// The bypass concept is genuinely spelled across three unrelated categories — operators,
// constraints/drivers, and the timeline — in two vocabularies (`mute` and `muted`). A
// repo-wide count of the CONCEPT is therefore never wrong about the concept and is easy to
// be wrong about the SUBJECT: it lands in a document whose scope is one category, nothing
// in the number carries its category, and it survives every review because it is a real
// count of a real thing. That already happened to this phase's own plan, which carried
// "three unchecked casts" for the operator lane when three is the constraint/driver lane's
// number and the operator lane's is one. The same mis-scoped census also HID a member: it
// looked for casts, so it never saw the TYPED read of the same field one module over.
//
// So each assertion below states its population in its own name, and the out-of-scope
// lanes are pinned too — not because this phase touches them, but because a number that
// can only be read next to its neighbours is the number that cannot be quietly re-scoped.
//
// ── THE THREE FIGURES THIS FILE CORRECTS ──────────────────────────────────────────────
//
//   the plan said              measured here (552 non-test source files)
//   ─────────────────────────  ────────────────────────────────────────────────────────
//   "the 7 `muted:`"           7 in source — right, and it is THREE different populations:
//                              7 declared in source, 6 of them on registered node types
//                              (the 7th is the shared f-curve modifier base, which is the
//                              GOOD one this phase cites as its counter-example), and 5
//                              inside the operator category.
//   "the 11 `mute:`"           12 in source; 11 on registered node types. The 12th is an
//                              agent mutator's INPUT schema — a consumer, not a
//                              declaration.
//   "the 3 casts"              1 in the operator lane, plus 1 typed read the census that
//                              produced "3" could not see. The 3 are constraint/driver;
//                              2 more are the timeline. Both lanes are out of scope, and
//                              are pinned here so that stays visible.
//
// 🔄 THE THREE FIGURES ABOVE ARE STEP 3's, AND ONE OF THEM HAS SINCE MOVED. Step 5
// migrated the operator lane's honouring: the one unchecked cast and the one typed read
// are now a single checked read in `src/core/dag/chainBypass.ts`, and the five per-operator
// `evaluate` guards are gone. The constraint/driver and timeline lanes are untouched and
// their counts are unchanged, which is what the cast assertion below now says. The table
// above is left as written because it records what was measured and when — but nothing in
// it should be read as describing the tree today.
//
// ── WHAT THE LAST ASSERTION IS FOR ────────────────────────────────────────────────────
//
// `chainInput`-declarers minus `muted`-declarers is the whole defect in one line. Being an
// operator and being bypassable are the same claim about the same category, and today they
// are two independent acts of remembering — so the difference is not empty, and the two
// nodes in it are bypassable-by-accident rather than by declaration. When the base lands,
// that difference becomes a DECLARED answer instead of a missing one.
//
// REF: `.anvi/…/phases/ns-2-component-groups/PLAN.md` §8 step 3 + §17 (the corrections);
//      `CONTRACT-CENSUS.md` §3 #2 and #3; src/app/operatorChain.ts (four of the lists);
//      src/nodes/channelModifiers.ts (the shared base, one lane over);
//      tools/gates/sourceFiles.ts (the shared enumeration); issues #607, #660, #673.

import { beforeAll, describe, expect, it } from 'vitest';
import {
  __resetRegistryForTests,
  getNodeType,
  listNodeTypes,
  paramFieldsOf,
} from '../core/dag/registry';
import { registerAllNodes } from '../nodes/registerAll';
import { stripComments } from '../test-utils/sourceScan';
import { operatorTypesInSection } from './operatorChain';
import { sourceFiles } from '../../tools/gates/sourceFiles';

/** Every non-test source file, comment-stripped. Prose that QUOTES a pattern is not a use. */
const FILES: readonly (readonly [string, string])[] = sourceFiles().map(
  ([path, src]) => [path, stripComments(src)] as const,
);

beforeAll(() => {
  __resetRegistryForTests();
  registerAllNodes();
});

/**
 * Files declaring `<field>: z.…` in a schema, with a count each.
 *
 * Sorted with a plain `.sort()` and not `localeCompare`, deliberately: collation is
 * locale- and ICU-dependent, so a gate that pins an ORDER through `localeCompare` can pass
 * here and red on a runner with different collation data. Plain lexicographic order is a
 * property of the strings.
 */
function zodDeclarations(field: string): [string, number][] {
  const re = new RegExp(`\\b${field}:\\s*z\\.`, 'g');
  return FILES.map(([path, src]) => [path, (src.match(re) ?? []).length] as [string, number])
    .filter(([, count]) => count > 0)
    .sort();
}

/** The registered node types whose param schema declares `field`. */
function registeredDeclaring(field: string): string[] {
  return listNodeTypes()
    .filter((type) => {
      const shape = paramFieldsOf(getNodeType(type));
      return shape !== null && Object.prototype.hasOwnProperty.call(shape, field);
    })
    .sort();
}

/** Registered types whose schema could not be read at all — must be empty before any count. */
function unreadableSchemas(): string[] {
  return listNodeTypes()
    .filter((type) => paramFieldsOf(getNodeType(type)) === null)
    .sort();
}

/** The registered types declaring a chain spine — the operator category, as it stands today. */
function chainInputDeclarers(): string[] {
  return listNodeTypes()
    .filter((type) => getNodeType(type)?.chain?.input !== undefined)
    .sort();
}

/** The literal body of a list declaration, whitespace-collapsed, or `UNREADABLE`. */
function listBody(path: string, re: RegExp): string {
  const src = FILES.find(([p]) => p === path)?.[1];
  if (src === undefined) return 'UNREADABLE';
  const match = re.exec(src);
  return match ? match[1].replace(/\s+/g, ' ').trim() : 'UNREADABLE';
}

describe('ns-2 step 3 — the bypass, censused with its category attached', () => {
  it('THE INSTRUMENT CONTROL: the census sees a member whose file was read by hand', () => {
    // `src/nodes/ArrayModifier.ts` declares `muted: z.boolean().default(false)` — read, not
    // inferred. A census that cannot find this one is reporting about itself.
    const arrayModifier = FILES.find(([p]) => p === 'src/nodes/ArrayModifier.ts')?.[1];
    expect(arrayModifier).toBeDefined();
    expect(arrayModifier).toContain('muted: z.boolean()');
    expect(zodDeclarations('muted').map(([p]) => p)).toContain('src/nodes/ArrayModifier.ts');

    // The population is 552 non-test source files as of this commit, recorded in the header
    // rather than pinned to the digit. What IS pinned is that the corpus has not silently
    // shrunk: the failure this guards against is an enumeration that stops descending into a
    // directory and reports a clean, closed set over a smaller world. A tripwire on the exact
    // count would instead fire on every unrelated file this phase adds, and a gate that gets
    // its number bumped by reflex every few commits is one nobody reads.
    expect(FILES.length).toBeGreaterThan(500);
  });

  it('THE INSTRUMENT CONTROL: every registered schema could be read', () => {
    // A probe reaching through a field name it guessed reports a clean zero, and a zero
    // here would agree with this phase's own thesis — the most expensive kind.
    expect(unreadableSchemas()).toEqual([]);
    // 82 -> 83 at #901 (RetargetClip), 83 -> 84 at #902 (MotionGenerate), then 84 -> 86 by two
    // independent arrivals: #974 (PoseOverride) and #994 (UVProjectModifier). Stated exactly,
    // not floored: the count is
    // the instrument's denominator, and a floor would not catch an over-deletion.
    // 86 -> 87 at #1027 (ComponentGroupOp), which is also an OPERATOR, so the operator
    // census next door moves with it rather than independently.
    // 87 -> 88 at #1049 (PolyMeshData), a data kind and NOT an operator.
    // 88 -> 89 at #393 (ArmatureModifier), an OPERATOR, so the operator census moves with it.
    // 89 -> 90 at #1240 (PoseLayer), a pose-wire layer and NOT an operator (no chain spine).
    // 90 -> 89 at #1243 (PoseOverride retired, absorbed by PoseLayer), NOT an operator.
    // 89 -> 90 at #1451 (Collection), membership and NOT an operator.
    // 90 -> 88 at #1548 (the Solver's four input leaves became BodyInput and BodyInputVec), NOT an operator.
    // 88 -> 90 at #1357 (Rig and its pose leaf BodyInputPose), NOT operators.
    // 90 -> 91 at #1353 (CaptureModifier), an OPERATOR, so the operator census moves with it.
    // 91 -> 92 at #1557 (TemplateDefinition, a template held in the graph), NOT an operator.
    // 92 -> 90 at #1666 (Shot and Cut retired), neither an operator.
    // 90 -> 98 at #1784 (the eight Transform nodes), NOT operators.
    // 98 -> 100 at #1826 (BodyInputRotation and BodyInputTransform, Solver leaves), NOT operators.
    // 100 -> 101 -> 102 at #1811 (PolarSplit, OwnWorld). 102 -> 103 at #1811 (Value).
    // 103 -> 104 at #1720 (ModelGenerate, no operator).
    expect(listNodeTypes()).toHaveLength(104);
  });

  it('`muted` is declared ELEVEN times in source, and that is three different populations', () => {
    expect(zodDeclarations('muted')).toEqual([
      // #393 — the seventh geometry modifier, joining as every one before it did: by declaring
      // the field its own `chain.bypass` names. The first whose effect is a function of time.
      ['src/nodes/ArmatureModifier.ts', 1],
      ['src/nodes/ArrayModifier.ts', 1],
      // #818 — the fourth geometry modifier. It joins this census by declaring the field,
      // not by being added to a list, which is the whole property this row measures.
      ['src/nodes/BevelModifier.ts', 1],
      // #1353 — the eighth geometry modifier, joining the same way: by declaring the field.
      ['src/nodes/CaptureModifier.ts', 1],
      ['src/nodes/ColorCorrect.ts', 1],
      // #1027 — the sixth geometry modifier, joining the same way the fourth and fifth did:
      // by declaring the field, never by being added here.
      ['src/nodes/ComponentGroupOp.ts', 1],
      // #1879 — a composition's layer: hiding it is the stack mute, so it names `muted` because
      // its own `chain.bypass` names it (it was `enabled`, true = shown, before).
      ['src/nodes/Layer.ts', 1],
      ['src/nodes/MaskModifier.ts', 1],
      ['src/nodes/MaterialOverrideOp.ts', 1],
      ['src/nodes/MirrorModifier.ts', 1],
      ['src/nodes/SetMaterialOp.ts', 1],
      // A video strip. Bypassable, and not an operator — it declares no chain spine.
      ['src/nodes/Strip.ts', 1],
      // #994 — the fifth geometry modifier, joining exactly as the fourth did: by declaring
      // the field. It is the first member of this census that reshapes no geometry, which
      // changes nothing about the row — bypass is a property of standing in a stack.
      ['src/nodes/UVProjectModifier.ts', 1],
      // NOT a node type: the shared f-curve modifier base, one lane over. It is the
      // working counter-example this phase exists to carry back — a category that
      // declares its shared fields ONCE — and it has been sitting there since July.
      ['src/nodes/channelModifiers.ts', 1],
    ]);

    // Ten of the eleven are on registered node types; the eleventh is that shared base.
    expect(registeredDeclaring('muted')).toEqual([
      'ArmatureModifier',
      'ArrayModifier',
      'BevelModifier',
      'CaptureModifier', // #1353
      'ColorCorrect',
      'ComponentGroupOp',
      'Layer', // #1879
      'MaskModifier',
      'MaterialOverrideOp',
      'MirrorModifier',
      'SetMaterialOp',
      'Strip',
      'UVProjectModifier',
    ]);

    // Ten are inside the operator category (#393 is the tenth), and that number is DERIVED — the category is
    // "declares a chain spine", not a list someone maintains. `Strip` drops out on its own.
    const operatorsDeclaringMuted = chainInputDeclarers().filter((t) =>
      registeredDeclaring('muted').includes(t),
    );
    expect(operatorsDeclaringMuted).toEqual([
      'ArmatureModifier',
      'ArrayModifier',
      'BevelModifier',
      'CaptureModifier', // #1353
      'ColorCorrect',
      'ComponentGroupOp',
      'Layer', // #1879
      'MaskModifier',
      'MaterialOverrideOp',
      'MirrorModifier',
      'SetMaterialOp',
      'UVProjectModifier',
    ]);
  });

  it('`mute` — the SECOND vocabulary — is declared fourteen times in source, twelve on node types', () => {
    // Two spellings of one concept, and nothing anywhere relates them. A new operator that
    // picks the wrong one gets a mute button that does nothing.
    expect(zodDeclarations('mute').map(([path]) => path)).toEqual([
      // NOT node declarations: agent mutators' INPUT schemas — consumers of the field.
      // #1927 — setPoseLayerState sets a PoseLayer's weight/mute/solo; it takes the animation
      // layer's word `mute` (PoseLayer's own vocabulary), not the operators' `muted`.
      'src/agent/mutators/builders/setPoseLayerState.ts',
      'src/agent/mutators/builders/setTrackState.ts',
      'src/nodes/FollowPath.ts',
      'src/nodes/KeyframeChannelColor.ts',
      'src/nodes/KeyframeChannelImage.ts',
      'src/nodes/KeyframeChannelNumber.ts',
      'src/nodes/KeyframeChannelQuat.ts',
      'src/nodes/KeyframeChannelText.ts',
      'src/nodes/KeyframeChannelVec2.ts',
      'src/nodes/KeyframeChannelVec3.ts',
      'src/nodes/ParamDriver.ts',
      // #1240 — an animation LAYER, so it takes the animation lane's word, as `Track` (the NLA
      // track, its nearest counterpart) and every keyframe channel do; APEX layers mute. It
      // declares no chain spine, so `muted` (the operators' word, named by `chain.bypass`) is
      // not its vocabulary.
      'src/nodes/PoseLayer.ts',
      'src/nodes/Track.ts',
      'src/nodes/TrackTo.ts',
    ]);
    expect(registeredDeclaring('mute')).toHaveLength(12);

    // 22 declarations of one concept across 85 node types, in two vocabularies, and no
    // node declares both. The pair moves together at #818 — `BevelModifier` picked `muted`,
    // and it picked it because `chain.bypass` NAMES the param and registration refuses a
    // declaration whose named param the schema does not declare, which is exactly the relation
    // this row measures the absence of for everything that predates it. It moves the same way
    // again at #994, for the same reason and with no second mechanism: 21 -> 22, all on the
    // `muted` side, because `UVProjectModifier` names the param its own `chain.bypass` names.
    // 22 -> 23 at #1027, by the same mechanism and no second one: `ComponentGroupOp` names
    // `muted` because its own `chain.bypass` names it, and registration refuses a declaration
    // whose named param the schema does not declare.
    // 23 -> 24 at #393, the same mechanism a third time: `ArmatureModifier` names `muted`.
    // 24 -> 25 at #1240, on the `mute` side: `PoseLayer` is an animation layer, not an operator.
    // 25 -> 26 at #1353, on the `muted` side: `CaptureModifier` names the param its bypass names.
    // 26 -> 27 at #1879, on the `muted` side: `Layer` names the param its bypass names.
    // 27 -> 28 at #1927, on the `mute` side: `setPoseLayerState`, an agent mutator consuming a
    // PoseLayer's `mute` — NOT a node type, so `registeredDeclaring('mute')` is unchanged.
    expect(zodDeclarations('muted').length + zodDeclarations('mute').length).toBe(28);
    expect(
      registeredDeclaring('muted').filter((t) => registeredDeclaring('mute').includes(t)),
    ).toEqual([]);
  });

  it('the bypass is READ BACK per lane, and this phase has now migrated exactly one of them', () => {
    // The unchecked cast — `(node.params as {muted?: unknown}).muted === true` — which
    // cannot tell "declared and false" from "never declared".
    const casts = FILES.filter(([, src]) => /as\s*\{[^}]*mute[dD]?\??:[^}]*\}/.test(src))
      .map(([path, src]) => [path, (src.match(/as\s*\{[^}]*mute[dD]?\??:[^}]*\}/g) ?? []).length])
      .sort();
    // 🔄 ns-2 step 5: `src/app/operatorStack.ts` LEFT this list. It is the operator lane's
    // only cast and it is now one checked read through `chain.bypass`. The three lanes
    // that remain are the ones §11 scopes out, and they stay pinned here for the reason
    // they always were — a count that can only be read next to its neighbours is the count
    // nobody can quietly re-scope. Their numbers are UNCHANGED across step 5, which is
    // itself the assertion that this step stayed inside its lane.
    expect(casts).toEqual([
      ['src/app/constraintChain.ts', 1], // constraint / driver lane — OUT of this phase (#673)
      // `src/app/constraintStack.ts` (1) LEFT at #1818: its cast was in the old panel's mute
      // toggle, which went with the panel; the stack panel mutes through `stackEdit.ts`.
      ['src/app/nodeConstraints.ts', 2], // constraint / driver lane — OUT of this phase (#673)
      // `src/timeline/TimelineDrawer.tsx` (2, timeline lane) LEFT at #1215: its Mute/Solo pressed state
      // and toggle read the flag through the row resolver (`rowFlag`, `rowFlagToggleOps`), where the
      // row's curve lives, instead of casting a node's params.
    ]);

    // The second honouring site in this phase's lane, and it was not a cast at all — which
    // is why a syntax census of casts could not see it, and why it would have survived the
    // consolidation reading the raw field after the field stopped being the declaration.
    //
    // Asserted POSITIVELY, on what it does now rather than on what it no longer says. The
    // obvious edit here was to flip the old `toContain('params.muted === true')` to a
    // `not.toContain`, and that assertion would pass on a file that had been emptied, or
    // renamed, or that spelled the raw read one space differently — it examines nothing.
    // Naming the shared predicate reds if the raw read comes back under any spelling.
    const owner = FILES.find(([p]) => p === 'src/app/resolveMaterialFieldOwner.ts')?.[1];
    expect(owner).toBeDefined();
    expect(owner).toContain('isBypassed(');

    // The arithmetic, restated in the open and by the minimum: `3 → 1`, never `3 → 0`.
    // One read survives, in `chainBypass.ts`, and what makes it CHECKED rather than merely
    // fewer is that the field name comes from the declaration and registration has already
    // refused a declaration whose named param the schema does not declare as a boolean.
    const stack = FILES.find(([p]) => p === 'src/app/operatorStack.ts')?.[1];
    expect(stack).toBeDefined();
    expect(stack).toContain('isBypassed(');
    expect(stack).toContain('bypassParamOf(');
  });

  it('THE DEFECT IN ONE LINE: being an operator and being bypassable are remembered separately', () => {
    expect(chainInputDeclarers()).toEqual([
      'ArmatureModifier', // #393
      'ArrayModifier',
      'BevelModifier',
      'CaptureModifier', // #1353
      'ColorCorrect',
      'ComponentGroupOp',
      'FollowPath', // #1894 S0b — the second constraint step, now a chain declarer
      'Layer', // #1879
      'MaskModifier',
      'MaterialOverride',
      'MaterialOverrideOp',
      'MirrorModifier',
      'PoseLayer', // #1927 — a pose layer, now a chain declarer on the pose lane
      'SetMaterialOp',
      'TrackTo', // #1894 S0b — the first constraint step, now a chain declarer
      'Transform',
      'UVProjectModifier',
    ]);

    // Five operators carry no `muted` passthrough bypass: the two scene-lane wrappers, the two
    // constraint steps (#1894 S0b) and the pose layer (#1927). All five declare `bypass: none` — a DECIDED answer,
    // not the omission a missing field used to produce. The constraints are muteable, but their
    // mute is a `mute` param honoured on the WORLD path (`worldStepFold`), not the `chainBypass`
    // machinery this census is about — so they belong here, apart from the `muted` declarers.
    const chainMinusMuted = chainInputDeclarers().filter(
      (t) => !registeredDeclaring('muted').includes(t),
    );
    // #1927 — PoseLayer mutes by `mute`, the animation layer's own word, honoured in its evaluate.
    expect(chainMinusMuted).toEqual([
      'FollowPath',
      'MaterialOverride',
      'PoseLayer',
      'TrackTo',
      'Transform',
    ]);
  });

  it('THREE membership lists remain, each with a reason it cannot be derived', () => {
    // ns-2 step 7 — SEVEN became THREE. What follows is the arithmetic, in the file, with
    // both halves stated: what went, and why what stayed had to.
    //
    // GONE (four), all derived from `chain.section`, which registration refuses to omit:
    //   `MODIFIER_NODE_TYPES` · `EFFECT_NODE_TYPES` · the modifier "+ Add" menu ·
    //   the material "+ Add" menu.
    // Asserted as ABSENT below — and absence is only meaningful next to the derivation
    // being non-empty, otherwise a rename reads exactly like a retirement.
    for (const [file, pattern] of [
      ['src/app/operatorChain.ts', /MODIFIER_NODE_TYPES/],
      ['src/app/operatorChain.ts', /EFFECT_NODE_TYPES/],
      // #1818 — both "+ Add" menus now live on the Modifiers and Material cards.
      ['src/app/DataStackCards.tsx', /const ADDABLE\b/],
    ] as const) {
      const body = FILES.find(([p]) => p === file)?.[1];
      expect(body, `${file} must still be readable`).toBeDefined();
      expect(pattern.test(body as string), `${file} still spells ${pattern}`).toBe(false);
    }
    // The derivation those four now go through, non-empty, so the zeros above are
    // retirements rather than a census that lost its subject.
    expect(operatorTypesInSection('modifier')).toEqual([
      'ArmatureModifier', // #393
      'ArrayModifier',
      'BevelModifier',
      'CaptureModifier', // #1353
      'ComponentGroupOp',
      'MaskModifier',
      'MirrorModifier',
      'UVProjectModifier',
    ]);
    expect(operatorTypesInSection('material')).toEqual(['MaterialOverrideOp', 'SetMaterialOp']);
    expect(operatorTypesInSection('effect')).toEqual(['ColorCorrect']);

    // STAYS (1/3) — the agent's vocabulary. `z.enum` needs a literal tuple to produce a
    // literal union, and the mutator narrows on it to scope each modifier's params. A
    // derived set yields `string` and kills the narrowing.
    expect(
      listBody(
        'src/agent/mutators/builders/addModifier.ts',
        /const ModifierType = z\.enum\(\[([\s\S]*?)\]\)/,
      ),
    ).toBe(
      // ⚠️ THE TRAILING COMMA IS REAL AND IS NOT SLOP. At #994 the tuple stopped fitting on one
      // line, so the formatter breaks it one member per line and adds the comma the style
      // requires. This row extracts SOURCE TEXT, so it sees formatting as well as membership —
      // worth knowing before someone "cleans up" the expectation and reds the gate.
      "'ArrayModifier', 'MirrorModifier', 'MaskModifier', 'BevelModifier', 'UVProjectModifier', 'ComponentGroupOp', 'ArmatureModifier', 'CaptureModifier',",
    );

    // STAYS (2/3) — the material tuple, for the same KIND of reason one level up: it defines
    // `MaterialLaneType`, and the per-field ownership switch closes on a `never` over it. A
    // runtime derivation cannot buy back a compile-time exhaustiveness check.
    expect(listBody('src/app/operatorChain.ts', /MATERIAL_LANE_TYPES[^=]*=\s*\[([\s\S]*?)\]/)).toBe(
      "'SetMaterialOp', 'MaterialOverrideOp'",
    );

    // STAYS (3/3) — `ALL` in `registerAll.ts`. The import door, not a membership claim:
    // something has to name the modules, or nothing registers at all.
    const registerAll = FILES.find(([p]) => p === 'src/nodes/registerAll.ts')?.[1];
    expect(registerAll).toBeDefined();
    expect(registerAll).toContain('const ALL');
  });
});
