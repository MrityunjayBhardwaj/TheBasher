// ns-2 step 17 — DOES AN OPERATOR HONOUR THE SCOPE IT DECLARES? (#607, #660)
//
// ── WHY THIS FILE EXISTS, AND WHY IT IS THE LAST THING THE PHASE BUILDS ───────────────
//
// Every other gate in this phase checks that a DECLARATION is present, total, consistent
// with its siblings and derived from nothing hand-maintained. Not one of them checks that
// the declaration is TRUE. `chain.scope` says what the selection means to this operator:
//
//     'source'    the selection names the components it GENERATES FROM
//     'target'    the selection names the components that RECEIVE the write
//     'unscoped'  there is nothing to scope — the spine value has no component domain
//
// An operator can declare any of those and then ignore its fourth argument entirely. It
// compiles. Every behavioural test passes, because every behavioural test that exists was
// written against the operator's own behaviour. The census that pins the declarations
// passes, because the declaration is there. The discard harness passes, because there is
// nothing to discard. **A lying label passes every behavioural test** — this project has
// paid for that shape three times, and it is strictly worse than an open gap because a
// covered-but-unhonoured grade gets relied on.
//
// So the question this file asks is the one nothing else can:
//
//     run the operator against a PROPER SUBSET of its components, and against the total,
//     and require the two to DIFFER for every operator whose declaration promises they will.
//
// ── WHY IT IS DERIVED, AND WHAT THE EXEMPTIONS ARE ────────────────────────────────────
//
// The population is `chain.scope.kind !== 'unscoped'`, read off the registry. An operator
// registering tomorrow is covered the day it registers, not the day someone remembers this
// file. An `unscoped` operator is exempt because the resolver hands it `null` — there is no
// selection to vary, and that is a property of the value on its spine (a scene object, an
// image), not a favour granted here. The exemption is therefore derived too, and the
// control below requires the population to be non-empty so a probe that lost its subject
// cannot report a serene green ([[H326]]).
//
// ── THE MINTED LIAR ───────────────────────────────────────────────────────────────────
//
// A cross-check that has never been seen to fail is a claim about nothing. `Ns2LyingScope`
// declares `'source'` and hands its input straight back. The check must NAME it. Without
// that row this file would be one more instrument nobody has watched fail.
//
// REF: src/nodes/componentSelection.ts (the resolver and `ScopeKind`);
//      src/app/operatorChainDeclaration.gate.test.ts (the declarations, censused exactly);
//      src/app/operatorBypassHonouring.gate.test.ts (the same shape for the OTHER declared
//      capability — read them together); the ns-2 plan §8 step 17; issues #607, #660.

import { beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { __resetRegistryForTests, getNodeType, listNodeTypes, registerNodeType } from '../core/dag';
import { registerAllNodes } from '../nodes/registerAll';
import { hashValue } from '../core/dag/hash';
import { resolveComponentSelection } from '../nodes/componentSelection';
import { sphereDescriptor, sphereGeometryRef } from './modifierGeometry';
import { mintMeshAttributes } from '../nodes/meshAttributes';
import { hydrateInlineMaterial, openpbrMaterialSchema } from '../nodes/materialSchema';
import type { MeshDataValue } from '../nodes/types';

const ctx = { time: { frame: 0, seconds: 0, normalized: 0 } };

/**
 * sphere(8,6) — 48 faces and 88 edges, so `0-39` is an unambiguous PROPER subset at either
 * class with plenty on both sides of the boundary. A box would do, but twelve faces is the
 * population that lets a hard-coded number pass ([[H374]]).
 *
 * ⚠️ THE FACE FIGURE HERE READ `80` UNTIL #827, AND 80 IS THE TRIANGLE COUNT. #770 made a face
 * an n-gon — this sphere is 16 pole triangles and 32 quads, which fans to 80 triangles — so the
 * sentence was measuring the wrong population to justify the same number. Harmless for `0-39`
 * either way, which is exactly why it survived.
 */
function meshSource(color: string): MeshDataValue {
  const descriptor = sphereDescriptor(1, 8, 6);
  const attributeKey = mintMeshAttributes(descriptor, 'evaluate');
  return {
    kind: 'MeshData',
    geometry: sphereGeometryRef(1, 8, 6, attributeKey),
    material: hydrateInlineMaterial(null, color),
    materialKey: null,
    attributeKey,
  };
}

const WIRED_MATERIAL = {
  kind: 'OpenPBRMaterial',
  spec: openpbrMaterialSchema().parse({ name: 'wired', base: { color: '#00ff00' } }),
};

const TOTAL = '';
const SUBSET = '0-39';

/**
 * A fixture per scoped operator: params that reach the operator's real work, and any
 * second input it needs. Real values, never sentinels — an opaque stand-in makes the
 * operator pass its input through, so both legs return the same thing and the whole table
 * agrees with every hypothesis ([[H328]]).
 *
 * Keyed by type and CHECKED against the derived population below, so an operator arriving
 * without a fixture is a red rather than a silent omission.
 */
const FIXTURES: Record<
  string,
  {
    params: Record<string, unknown>;
    material?: boolean;
    /**
     * A subset for operators the default one cannot serve, with the reason at the entry.
     *
     * 🔴 IT EXISTS BECAUSE A SUBSET IS ONLY MEANINGFUL AT A CLASS, and until #827 every scoped
     * operator named faces so one literal served all of them. An edge scope indexes a different
     * population, and — for a bevel — not every subset of it is even buildable.
     */
    subset?: string;
  }
> = {
  ArrayModifier: { params: { count: 3, offset: [2, 0, 0], muted: false } },
  // #668. `keep: true` is the default polarity, and either would do here: the row asks
  // whether the OUTPUT moves between a total selection and a subset, and a mask moves under
  // both — keeping 6 of 12 faces and keeping 12 differ, and so do dropping 6 and dropping 0.
  MaskModifier: { params: { keep: true, muted: false } },
  MirrorModifier: { params: { axis: 'x', offset: 3, muted: false } },
  // #1027. `name` MUST be non-blank, and that is the whole fixture. A blank name is this
  // operator's unconfigured state and it passes its source straight through — so with `name:
  // ''` BOTH legs would return the identical source object, the row would report a
  // dishonouring operator that in fact honours, and the failure would look like a real
  // finding. Named, the two legs mint memberships over 48 faces and over 40, which key apart.
  ComponentGroupOp: { params: { name: 'arm', muted: false } },
  SetMaterialOp: { params: { muted: false }, material: true },
  // #682. `overridden` is what makes the override non-empty — without a field marked, the
  // composition is the identity and BOTH legs would come back equal, so the row would report
  // a dishonouring operator that is in fact honouring. A fixture that cannot tell the two
  // legs apart is the [[H328]] shape: it inverts the test rather than weakening it.
  MaterialOverrideOp: {
    params: { muted: false, color: '#ff0000', overridden: { color: true } },
  },
  // #827 — the first fixture whose scope names EDGES, and the first that cannot use the shared
  // subset. Two reasons, and both are properties of the operator rather than of this file:
  //
  //   1. `0-39` at edge class leaves points with exactly ONE chamfered edge, which the layout
  //      refuses by name (the terminal case is deferred). Measured: `0-39` refuses at point 21.
  //   2. A bevel's subset has to be a CLOSED LOOP of edges to be buildable at all, and `0-2` is
  //      one — edges are numbered by first encounter over the face order, so this sphere's first
  //      face is a pole triangle and its three edges are a loop. It lays out to 45 points and 51
  //      faces, which is the measured rule exactly: 39 untouched points at one boundary vertex
  //      each, 3 points at two, and no new polygon since none reaches three.
  //
  // A fixture whose bevel REFUSED would still move between the two legs — the scope reaches the
  // descriptor key either way — so it would pass this row for a reason that has nothing to do
  // with the behaviour being checked. That is the [[H328]] shape, and picking a buildable loop
  // is what avoids it.
  BevelModifier: { params: { amount: 0.05, muted: false }, subset: '0-2' },
};

/** The operators whose declaration PROMISES the selection changes what they emit. */
function scopedOperators(): string[] {
  return listNodeTypes()
    .filter((type) => {
      const scope = getNodeType(type)?.chain?.scope;
      return scope !== undefined && scope.kind !== 'unscoped';
    })
    .sort();
}

/**
 * Run one operator twice — total selection, then a proper subset — and report whether its
 * output moved. Both selections come from the ONE resolver, exactly as the evaluator
 * produces them; a hand-built selection would skip the producer's transformation and
 * invert the test ([[H328]]).
 */
function honours(type: string): { moved: boolean; kind: string } {
  const def = getNodeType(type)!;
  const kind = def.chain!.scope.kind;
  const fixture = FIXTURES[type];
  const src = meshSource('#808080');
  const inputs: Record<string, unknown> = { target: src };
  if (fixture.material) inputs.material = [WIRED_MATERIAL];

  // 🔴 THE OPERATOR'S OWN DECLARED CLASS, NOT A LITERAL `'face'` (#827). This read `'face'`,
  // which was right while every scoped operator named faces and silently wrong the moment one
  // did not: a bevel's selection would have been resolved against the source's FACE count and
  // handed to an operator that indexes edges. A box has 6 and 12 of them, a sphere 48 and 88 —
  // both integers, both plausible, and the resulting mesh would simply be the wrong one.
  const domain = def.chain!.scope.kind === 'unscoped' ? 'face' : def.chain!.scope.domain;

  const run = (scope: string): unknown => {
    const params = { ...fixture.params, scope };
    return def.evaluate(
      params as never,
      inputs as never,
      ctx as never,
      resolveComponentSelection(src, params, domain),
    );
  };

  return { moved: hashValue(run(TOTAL)) !== hashValue(run(fixture.subset ?? SUBSET)), kind };
}

beforeEach(() => {
  __resetRegistryForTests();
  registerAllNodes();
});

describe('ns-2 step 17 — a declared scope is HONOURED, not merely declared', () => {
  it('THE INSTRUMENT CONTROL: the population is derived, non-empty, and every member has a fixture', () => {
    // An exact census of the empty set is the strongest form ([[V150]]) — but only once the
    // walk is known to reach anything. A probe that lost its subject reports the same clean
    // answer as a clean repo.
    const population = scopedOperators();
    expect(population.length).toBeGreaterThan(0);
    expect(population.filter((type) => FIXTURES[type] === undefined)).toEqual([]);

    // And the exemptions are derived from the same field rather than listed here, so an
    // operator cannot be excused by being forgotten.
    //
    // 🔴 THE LIST LOST `MaterialOverrideOp` AT #682, WHICH IS THE HANDOVER THE ROW ABOVE IT
    // PREDICTED IN AS MANY WORDS: *"Honouring it is #682, and the day that lands this list
    // loses a member."* It sat here as the one member with a component domain it declined to
    // use; it now composes onto the selected faces and leaves the rest carrying the source's
    // material, so it belongs in the derived population below instead.
    //
    // 🔴 `BevelModifier` WAS THE FOURTH AT #818 AND LEFT AT #827, WHICH IS THE SECOND TIME THIS
    // LIST HAS LOST A `declined` MEMBER TO BUILT BEHAVIOUR. It sat here holding a component
    // domain it declined to use — the slot `MaterialOverrideOp` vacated at #682 — and it now
    // resolves an EDGE selection and lays out a different topology for it, so it belongs in the
    // derived population below with a fixture of its own.
    //
    // 🔑 AND ITS DEPARTURE IS THE THING THE #818 COMMENT SAID TO WATCH FOR, ARRIVING THE GOOD
    // WAY: *"it could quietly become a lying label the day someone gives it a scope param
    // without giving it behaviour."* The param and the behaviour landed together, so the
    // cross-check below now speaks for it instead of this row excusing it — which is the only
    // safe way to leave this list.
    //
    // Three of the four are here for the OTHER reason, and it is a different claim: a scene
    // object, a scene object and an image have no component domain at all, so there is nothing a
    // selection could name. The fourth is NOT — `UVProjectModifier` (#994) stands on an
    // `ObjectData` spine and declares `'declined'`, a deferral rather than a fact. This row
    // deliberately does not distinguish the two reasons — the union carries `why`, and
    // `operatorChainDeclaration.gate.test.ts` asserts that partition exactly. What matters HERE
    // is only that an unscoped operator is excused from the cross-check by its own declaration
    // rather than by being forgotten, and a deferral excuses it exactly as a fact does.
    const exempt = listNodeTypes().filter((t) => getNodeType(t)?.chain?.scope.kind === 'unscoped');
    // #393 — `ArmatureModifier` is the fifth, excused the way `UVProjectModifier` is: a
    // `'declined'` deferral on an `ObjectData` spine (Blender's vertex-group limit, not built).
    // #1353 — `CaptureModifier` is the sixth, by the same `'declined'` deferral (a point group).
    // #1879 — `Layer` is the seventh, for the OTHER reason: an image has no component domain.
    // #1894 S0b — the two constraint steps are exempt the way `ColorCorrect` / the scene wrappers
    // are: their spine carries a `Matrix4` (the world coming up the chain), which has no component
    // domain, so they declare `unscoped / no-component-domain` and the cross-check has nothing to
    // honour against them.
    // #1927 — `PoseLayer`, for the same reason: no selection domain names a bone on the pose wire
    // (a layer picks its bones by name in `members`).
    expect(exempt.sort()).toEqual([
      'ArmatureModifier',
      'CaptureModifier',
      'ColorCorrect',
      'FollowPath',
      'Layer',
      'MaterialOverride',
      'PoseLayer',
      'TrackTo',
      'Transform',
      'UVProjectModifier',
    ]);
  });

  it('🔴 THE CROSS-CHECK — every operator declaring a scope emits something DIFFERENT for a subset', () => {
    // The whole file. `moved: false` means the operator took a selection naming half the
    // mesh, took one naming all of it, and produced byte-identical output for both — while
    // declaring that the selection decides what it generates from, or what it writes to.
    const dishonouring = scopedOperators()
      .map((type) => ({ type, ...honours(type) }))
      .filter((r) => !r.moved)
      .map((r) => `${r.type} declares scope '${r.kind}' and ignores it`);

    expect({ examined: scopedOperators().length, dishonouring }).toEqual({
      examined: scopedOperators().length,
      dishonouring: [],
    });
  });

  it('🔴 THE MINTED LIAR: an operator that declares a scope and ignores it is NAMED', () => {
    // Without this the row above is an instrument nobody has watched fail. The liar is a
    // complete, registrable operator — it passes the totality refusal, declares a real
    // section and a real bypass, and its only defect is the one this file exists to find.
    registerNodeType({
      type: 'Ns2LyingScope',
      version: 1,
      pure: true,
      cost: 'cheap',
      paramSchema: z.object({ muted: z.boolean().default(false), scope: z.string().default('') }),
      inputs: { target: { type: 'ObjectData', cardinality: 'single' } },
      outputs: { out: { type: 'ObjectData', cardinality: 'single' } },
      chain: {
        input: 'target',
        scope: { kind: 'source', domain: 'face' },
        bypass: { kind: 'passthrough', param: 'muted' },
        section: 'modifier',
        mix: { kind: 'none', why: 'no-blend' },
      },
      evaluate: (_p: unknown, inputs: Record<string, unknown>) => inputs.target,
    } as never);
    FIXTURES.Ns2LyingScope = { params: { muted: false } };

    try {
      expect(scopedOperators()).toContain('Ns2LyingScope');
      const named = scopedOperators()
        .map((type) => ({ type, ...honours(type) }))
        .filter((r) => !r.moved)
        .map((r) => r.type);
      expect(named).toEqual(['Ns2LyingScope']);
    } finally {
      delete FIXTURES.Ns2LyingScope;
    }
  });
});
