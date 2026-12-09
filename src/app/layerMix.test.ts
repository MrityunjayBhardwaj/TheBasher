// #1894 S3 — the mix: what the bar reads (`mixOf`), what it writes (the planner's `mix` edit), and
// what registration holds an `own` mix to. One file, because the three are one contract: a layer's
// declared `chain.mix`, read and written without a kind-branch.
//
// REF: docs/LAYER-PANEL-DESIGN.md §3.2–3.3; src/app/layerView.ts (`mixOf`); src/app/stackEdit.ts
//      (`mixOps`); src/core/dag/registry.ts (`assertOwnMix`).

import { beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { __resetRegistryForTests, applyOps, type DagState } from '../core/dag';
import { influenceOf } from '../core/dag/chainEdit';
import { registerNodeType } from '../core/dag/registry';
import type { NodeRef, Op } from '../core/dag/types';
import { buildDefaultDagState } from '../core/project/default';
import { registerAllNodes } from '../nodes/registerAll';
import { buildCrateMockup, type CrateMockup } from '../test-utils/crateMockup';
import { mixOf, type MixView } from './layerView';
import { planStackEdit, type StackEdit } from './stackEdit';
import { stackOf, type StackNodeRow } from './stackTree';
import { rowOfKey } from './stackPanelModel';

beforeEach(() => {
  __resetRegistryForTests();
  registerAllNodes();
});

const apply = (s: DagState, ops: readonly Op[]) => applyOps(s, ops).next;
const rowIn = (s: DagState, output: NodeRef, key: string) => {
  const row = rowOfKey(stackOf(s, output), key);
  if (row?.kind !== 'node') throw new Error(`no row ${key}`);
  return row as StackNodeRow;
};
const planned = (s: DagState, output: NodeRef, edit: StackEdit) => {
  const plan = planStackEdit(s, output, edit);
  if (!plan.ok) throw new Error(`refused: ${plan.reason}`);
  return apply(s, plan.ops);
};
const refusal = (s: DagState, output: NodeRef, edit: StackEdit) => {
  const plan = planStackEdit(s, output, edit);
  if (plan.ok) throw new Error(`accepted: ${JSON.stringify(plan.ops)}`);
  return plan.reason;
};

/** One Image Layer over a solid, the layer's output the stack's. */
function layered(params: Record<string, unknown> = {}): { s: DagState; out: NodeRef } {
  const s = apply(buildDefaultDagState(), [
    { type: 'addNode', nodeId: 'under', nodeType: 'Layer', params: {} },
    { type: 'addNode', nodeId: 'top', nodeType: 'Layer', params },
    {
      type: 'connect',
      from: { node: 'under', socket: 'out' },
      to: { node: 'top', socket: 'below' },
    },
  ]);
  return { s, out: { node: 'top', socket: 'out' } };
}

describe('mixOf — the bar reads the declared mix', () => {
  let m: CrateMockup;
  beforeEach(() => {
    m = buildCrateMockup(buildDefaultDagState());
  });

  it('own: the amount and mode are the layer’s own params, the modes its lane’s', () => {
    const { s, out } = layered({ opacity: 0.4, blendMode: 'screen' });
    expect(mixOf(s, rowIn(s, out, 'top'))).toEqual({
      kind: 'own',
      amount: 0.4,
      at: { nodeId: 'top', param: 'opacity' },
      mode: 'screen',
      modes: ['normal', 'add', 'multiply', 'screen'],
      modeLabels: { normal: 'normal', add: 'add', multiply: 'multiply', screen: 'screen' },
    } satisfies MixView);
    // Unset, the schema's defaults: what the layer composites with.
    const bare = layered();
    const view = mixOf(bare.s, rowIn(bare.s, bare.out, 'top'));
    expect(view).toMatchObject({ amount: 1, mode: 'normal' });
  });

  it('wrap: a step with no influence yet reads 1 and has no holder; a held one reads its Value', () => {
    expect(mixOf(m.state, rowIn(m.state, m.barrel, 'barrelFollow'))).toEqual({
      kind: 'wrap',
      amount: 1,
      at: null,
      mode: null,
      modes: [],
      modeLabels: {},
    });
    const held = mixOf(m.state, rowIn(m.state, m.barrel, 'barrelAim'));
    const value = influenceOf(m.state, m.barrel.node, 'barrelAim');
    expect(value?.kind).toBe('value');
    expect(held).toEqual({
      kind: 'wrap',
      amount: 0.5,
      at: { nodeId: (value as { nodeId: string }).nodeId, param: 'value' },
      mode: null,
      modes: [],
      modeLabels: {},
    });
  });

  it('wrap: a factor fed by anything but a Value node is that wire’s number, read "wired"', () => {
    const value = (influenceOf(m.state, m.barrel.node, 'barrelAim') as { nodeId: string }).nodeId;
    const s = apply(m.state, [
      { type: 'addNode', nodeId: 'wobble', nodeType: 'Noise', params: {} },
      ...rewire(m.state, value, 'wobble'),
    ]);
    expect(mixOf(s, rowIn(s, m.barrel, 'barrelAim'))).toMatchObject({
      kind: 'wrap',
      amount: 'wired',
      at: null,
    });
  });

  it('none: nothing to mix, and why — a modifier, and a material’s own opacity', () => {
    expect(mixOf(m.state, rowIn(m.state, m.crate, 'mirror'))).toEqual({
      kind: 'none',
      why: 'no-blend',
    });
  });

  it('no chain, no bar: a plain node in a stack has no mix', () => {
    // The Crate's base box is data, not a layer.
    const box = (m.state.nodes.bevel.inputs.target as NodeRef).node;
    expect(mixOf(m.state, rowIn(m.state, m.crate, box))).toBeNull();
  });

  it('read == render: a keyed amount reads the value that renders, not the stored one', () => {
    const at = (seconds: number) => ({
      time: { frame: Math.round(seconds * 60), seconds, normalized: 0 },
    });
    // The Image Layer's opacity, keyed at 0.2 over a stored 0.9.
    const { s: base, out } = layered({ opacity: 0.9 });
    const keyed = (target: string, paramPath: string, value: number) =>
      ({
        type: 'addNode',
        nodeId: `${target}_${paramPath}_key`,
        nodeType: 'KeyframeChannelNumber',
        params: { target, paramPath, keyframes: [{ time: 0, value }] },
      }) as Op;
    const s = apply(base, [keyed('top', 'opacity', 0.2)]);
    expect(mixOf(s, rowIn(s, out, 'top'), at(0))).toMatchObject({ amount: 0.2 });
    expect(mixOf(base, rowIn(base, out, 'top'), at(0))).toMatchObject({ amount: 0.9 });
    // A step's influence, keyed at 0.8 over its stored 0.5.
    const factor = (influenceOf(m.state, m.barrel.node, 'barrelAim') as { nodeId: string }).nodeId;
    const k = apply(m.state, [keyed(factor, 'value', 0.8)]);
    expect(mixOf(k, rowIn(k, m.barrel, 'barrelAim'), at(0))).toMatchObject({ amount: 0.8 });
  });
});

/** Every wire from `from` re-pointed at `to` (the factor's three Mix inputs). */
function rewire(s: DagState, from: string, to: string): Op[] {
  const ops: Op[] = [];
  for (const [id, n] of Object.entries(s.nodes)) {
    for (const [socket, ref] of Object.entries(n.inputs)) {
      for (const r of Array.isArray(ref) ? ref : [ref]) {
        if ((r as NodeRef | undefined)?.node !== from) continue;
        ops.push({ type: 'disconnect', from: r as NodeRef, to: { node: id, socket } });
        ops.push({ type: 'connect', from: { node: to, socket: 'out' }, to: { node: id, socket } });
      }
    }
  }
  return ops;
}

describe('the mix edit — written where the mix is declared', () => {
  let m: CrateMockup;
  beforeEach(() => {
    m = buildCrateMockup(buildDefaultDagState());
  });

  it('own: amount and mode are the layer’s params, in one plan', () => {
    const { s, out } = layered();
    const after = planned(s, out, { kind: 'mix', row: 'top', amount: 0.25, mode: 'multiply' });
    expect(after.nodes.top.params).toMatchObject({ opacity: 0.25, blendMode: 'multiply' });
  });

  it('own: a mode the lane does not offer, an amount off [0, 1], and a wired amount are refused', () => {
    const { s, out } = layered();
    expect(refusal(s, out, { kind: 'mix', row: 'top', mode: 'overlay' })).toMatch(
      /not a mode this layer offers/,
    );
    expect(refusal(s, out, { kind: 'mix', row: 'top', amount: 1.5 })).toMatch(/from 0 to 1/);
    expect(refusal(s, out, { kind: 'mix', row: 'top', amount: Number.NaN })).toMatch(/0 to 1/);
  });

  it('wrap: the first amount off 1 builds the step’s small nodes; after, it sets their Value', () => {
    const before = influenceOf(m.state, m.barrel.node, 'barrelFollow');
    expect(before).toEqual({ kind: 'none' });
    const once = planned(m.state, m.barrel, { kind: 'mix', row: 'barrelFollow', amount: 0.3 });
    const held = influenceOf(once, m.barrel.node, 'barrelFollow');
    expect(held?.kind).toBe('value');
    const id = (held as { nodeId: string }).nodeId;
    expect(once.nodes[id].params).toEqual({ value: 0.3 });
    const twice = planned(once, m.barrel, { kind: 'mix', row: 'barrelFollow', amount: 0.7 });
    expect(twice.nodes[id].params).toEqual({ value: 0.7 });
    expect(Object.keys(twice.nodes).length).toBe(Object.keys(once.nodes).length);
  });

  it('wrap: at 1 nothing is built, unless asked to be keyable', () => {
    const plan = planStackEdit(m.state, m.barrel, { kind: 'mix', row: 'barrelFollow', amount: 1 });
    expect(plan).toEqual({ ok: true, ops: [] });
    const keyable = planned(m.state, m.barrel, {
      kind: 'mix',
      row: 'barrelFollow',
      keyable: true,
    });
    expect(influenceOf(keyable, m.barrel.node, 'barrelFollow')?.kind).toBe('value');
  });

  it('wrap: no mode, and a wired factor is that wire’s to change', () => {
    expect(refusal(m.state, m.barrel, { kind: 'mix', row: 'barrelAim', mode: 'add' })).toMatch(
      /amount alone/,
    );
    const value = (influenceOf(m.state, m.barrel.node, 'barrelAim') as { nodeId: string }).nodeId;
    const s = apply(m.state, [
      { type: 'addNode', nodeId: 'wobble', nodeType: 'Noise', params: {} },
      ...rewire(m.state, value, 'wobble'),
    ]);
    expect(refusal(s, m.barrel, { kind: 'mix', row: 'barrelAim', amount: 0.2 })).toMatch(
      /a wire drives/,
    );
  });

  it('none and no chain: refused, saying so', () => {
    expect(refusal(m.state, m.crate, { kind: 'mix', row: 'mirror', amount: 0.5 })).toMatch(
      /nothing to mix/,
    );
    const box = (m.state.nodes.bevel.inputs.target as NodeRef).node;
    expect(refusal(m.state, m.crate, { kind: 'mix', row: box, amount: 0.5 })).toMatch(/no layer/);
  });
});

describe('G1 (own) — registration holds an own mix to the schema and the lane', () => {
  const image = {
    version: 1,
    pure: true,
    cost: 'cheap',
    inputs: { below: { type: 'Image', cardinality: 'single' } },
    outputs: { out: { type: 'Image', cardinality: 'single' } },
    evaluate: () => null,
  };
  const declare = (type: string, schema: z.ZodTypeAny, mix: object) =>
    registerNodeType({
      ...image,
      type,
      paramSchema: schema,
      chain: {
        input: 'below',
        scope: { kind: 'unscoped', why: 'no-component-domain' },
        bypass: { kind: 'none' },
        section: 'layer',
        mix,
      },
    } as never);
  const own = { kind: 'own', amount: 'opacity', mode: 'blendMode' };

  it('accepts the Image Layer’s shape', () => {
    expect(() =>
      declare(
        'tmpGoodLayer',
        z.object({
          opacity: z.number().default(1),
          blendMode: z.enum(['normal', 'add', 'multiply', 'screen']).default('normal'),
        }),
        own,
      ),
    ).not.toThrow();
  });

  it('refuses an amount that is not a number param, a missing mode, and a mode refusing the lane’s', () => {
    expect(() => declare('tmpNoAmount', z.object({ blendMode: z.string() }), own)).toThrow(
      /amount 'opacity'/,
    );
    expect(() => declare('tmpNoMode', z.object({ opacity: z.number() }), own)).toThrow(
      /mode 'blendMode'.*does not declare/,
    );
    expect(() =>
      declare(
        'tmpNarrowMode',
        z.object({ opacity: z.number(), blendMode: z.enum(['normal', 'add']) }),
        own,
      ),
    ).toThrow(/refuses the lane's mode\(s\) multiply, screen/);
  });
});

// #1927 — a pose layer is an `own`-mix layer: its weight and blend mode are its params. Its weight's
// keys live INSIDE the layer (`channels`, component `weight`, #1958), so the bar must read them where
// they are: the value the layer's own fold uses, clamped as the fold clamps it.
describe('the pose layer’s mix (#1927, #1958)', () => {
  const poseLayer = (params: Record<string, unknown>) => {
    const s = apply(buildDefaultDagState(), [
      {
        type: 'addNode',
        nodeId: 'L',
        nodeType: 'PoseLayer',
        params: { name: 'L', members: [{ bone: 'b', rotationMode: 'XYZ' }], ...params },
      },
    ]);
    return { s, out: { node: 'L', socket: 'out' } as NodeRef };
  };
  const at = (seconds: number) => ({ time: { frame: seconds * 60, seconds, normalized: 0 } });
  const ramp = {
    component: 'weight',
    bone: '',
    keyframes: [
      { time: 0, value: 0, easing: 'linear' },
      { time: 1, value: 1, easing: 'linear' },
    ],
  };

  it('reads the static weight and mode, and offers the pose lane’s three modes', () => {
    const { s, out } = poseLayer({ weight: 0.25, mode: 'additive' });
    expect(mixOf(s, rowIn(s, out, 'L'))).toEqual({
      kind: 'own',
      amount: 0.25,
      at: { nodeId: 'L', param: 'weight' },
      mode: 'additive',
      modes: ['override', 'additive', 'ik'],
      // Stored `additive`, shown `combine`: its fold is Blender's Combine (#1927).
      modeLabels: { override: 'override', additive: 'combine', ik: 'ik' },
    } satisfies MixView);
  });

  it('a weight keyed inside the layer reads the keyed value at the playhead, not the stored param', () => {
    const { s, out } = poseLayer({ weight: 1, channels: [ramp] });
    const row = rowIn(s, out, 'L');
    expect(mixOf(s, row, at(0.5))).toMatchObject({ amount: 0.5 });
    expect(mixOf(s, row, at(0.25))).toMatchObject({ amount: 0.25 });
    // A muted curve plays nothing, so the layer uses its static weight, and so does the bar.
    const muted = poseLayer({ weight: 0.75, channels: [{ ...ramp, mute: true }] });
    expect(mixOf(muted.s, rowIn(muted.s, muted.out, 'L'), at(0.5))).toMatchObject({
      amount: 0.75,
    });
  });

  it('the bar’s edit writes the layer’s own weight and mode, and refuses a mode the lane lacks', () => {
    const { s, out } = poseLayer({});
    const after = planned(s, out, { kind: 'mix', row: 'L', amount: 0.3, mode: 'ik' });
    expect(after.nodes.L.params).toMatchObject({ weight: 0.3, mode: 'ik' });
    expect(refusal(s, out, { kind: 'mix', row: 'L', mode: 'screen' })).toMatch(/screen/);
  });
});

describe('option labels (#1927)', () => {
  it('a label must name a value its param takes, by name, or registration refuses it', () => {
    expect(() =>
      registerNodeType({
        type: 'TmpOptionLabelProbe',
        version: 1,
        pure: true,
        cost: 'cheap',
        paramSchema: z.object({ mode: z.enum(['a', 'b']).default('a') }),
        inputs: {},
        outputs: { out: { type: 'Number', cardinality: 'single' } },
        optionLabels: { mode: { c: 'see' } },
        evaluate: () => 1,
      } as never),
    ).toThrow(/optionLabels\.mode labels c/);
  });
});
