// #1958 — a param whose keys live INSIDE its node (a pose layer's weight, `NodeDefinition.ownKeys`):
// the diamond's state, the curve's address, and I / the diamond keying it where it lives, as one
// undo step. Before this, every generic keying door looked for a channel node aimed at the param,
// found none, and did nothing.
//
// REF: issue #1958; src/core/dag/types.ts (`OwnKeyedParam`); src/nodes/PoseLayer.ts (`ownKeys`).

import { beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { __resetRegistryForTests, applyOps } from '../../core/dag';
import { registerNodeType } from '../../core/dag/registry';
import { __resetMutatorRegistryForTests, registerAllMutators } from '../../agent/mutators';
import type { DagState } from '../../core/dag/state';
import { useDagStore } from '../../core/dag/store';
import { buildDefaultDagState } from '../../core/project/default';
import { registerAllNodes } from '../../nodes/registerAll';
import type { PoseLayerParams } from '../../nodes/PoseLayer';
import { keyParamFromTransient, ownCurveAddress, resolveChannel } from './autoKeyCommit';
import { paramAnimationState } from './paramAnimationState';
import { resolveEvaluatedParam } from '../resolveEvaluatedParam';
import { useTimeStore } from '../stores/timeStore';

beforeEach(() => {
  __resetRegistryForTests();
  registerAllNodes();
  __resetMutatorRegistryForTests();
  registerAllMutators();
});

const weightCurve = (keys: readonly [number, number][]) => ({
  component: 'weight',
  bone: '',
  keyframes: keys.map(([time, value]) => ({ time, value, easing: 'linear' })),
});

function withLayer(params: Record<string, unknown> = {}): DagState {
  return applyOps(buildDefaultDagState(), [
    {
      type: 'addNode',
      nodeId: 'L',
      nodeType: 'PoseLayer',
      params: { name: 'L', members: [{ bone: 'b', rotationMode: 'XYZ' }], ...params },
    },
  ]).next;
}

const channelsOf = (s: DagState) => (s.nodes.L.params as PoseLayerParams).channels;

describe('a pose layer’s weight is keyed where it lives (#1958)', () => {
  it('the diamond reads none / animated / on-key from the layer’s own curve', () => {
    expect(paramAnimationState(withLayer(), 'L', 'weight', 0)).toBe('none');
    const keyed = withLayer({ channels: [weightCurve([[0.5, 1]])] });
    expect(paramAnimationState(keyed, 'L', 'weight', 30)).toBe('on-key');
    expect(paramAnimationState(keyed, 'L', 'weight', 0)).toBe('animated');
    // Another param of the same node is untouched by the declaration.
    expect(paramAnimationState(keyed, 'L', 'solo', 30)).toBe('none');
  });

  it('the curve’s address is the layer form, and the delete path finds the key on the playhead', () => {
    const keyed = withLayer({ channels: [weightCurve([[0.5, 1]])] });
    const address = { layer: { layerId: 'L', bone: '', component: 'weight' } };
    expect(ownCurveAddress(keyed.nodes, 'L', 'weight')).toEqual(address);
    expect(resolveChannel(keyed.nodes, 'L', 'weight', 30)).toEqual({ address, onKeySeconds: 0.5 });
    expect(resolveChannel(withLayer().nodes, 'L', 'weight', 30)).toBeNull();
    expect(ownCurveAddress(keyed.nodes, 'L', 'mode')).toBeNull();
  });

  it('the read shows the keyed weight the layer uses, clamped as its fold clamps it', () => {
    const s = withLayer({
      weight: 1,
      channels: [
        weightCurve([
          [0, 0],
          [1, 2],
        ]),
      ],
    });
    const at = (seconds: number) => ({ time: { frame: seconds * 60, seconds, normalized: 0 } });
    expect(resolveEvaluatedParam(s, 'L', 'weight', at(0.25))).toEqual({ value: 0.5 });
    expect(resolveEvaluatedParam(s, 'L', 'weight', at(0.75))).toEqual({ value: 1 }); // 1.5 → 1
    // Unkeyed, nothing overrides the stored weight: the caller's base read stands.
    expect(resolveEvaluatedParam(withLayer({ weight: 0.4 }), 'L', 'weight', at(0))).toBeNull();
  });

  it('I keys the weight inside the layer at the playhead, creating the curve, in one undo step', () => {
    useDagStore.getState().hydrate(withLayer({ weight: 0.4 }));
    useTimeStore.getState().setTime(0.5);
    const undoBefore = useDagStore.getState().undoStack.length;
    expect(keyParamFromTransient('L', 'weight', 0.4)).toEqual({ ok: true });
    const after = useDagStore.getState().state;
    const curves = channelsOf(after).filter((c) => c.component === 'weight');
    expect(curves).toHaveLength(1);
    expect(curves[0].keyframes.map((k) => [k.time, k.value])).toEqual([[0.5, 0.4]]);
    // No channel node was minted beside the layer: the key lives where the layer reads it.
    expect(Object.values(after.nodes).filter((n) => n.type.startsWith('KeyframeChannel'))).toEqual(
      [],
    );
    expect(useDagStore.getState().undoStack.length - undoBefore).toBe(1);

    // A second key at another frame lands on the same curve.
    useTimeStore.getState().setTime(1);
    expect(keyParamFromTransient('L', 'weight', 0.9)).toEqual({ ok: true });
    const again = channelsOf(useDagStore.getState().state).filter((c) => c.component === 'weight');
    expect(again[0].keyframes.map((k) => [k.time, k.value])).toEqual([
      [0.5, 0.4],
      [1, 0.9],
    ]);
  });
});

describe('registration holds ownKeys to the schema (#1958)', () => {
  it('refuses a curve for a param the node does not have, by name', () => {
    expect(() =>
      registerNodeType({
        type: 'TmpOwnKeysProbe',
        version: 1,
        pure: true,
        cost: 'cheap',
        paramSchema: z.object({ weight: z.number().default(1) }),
        inputs: {},
        outputs: { out: { type: 'Number', cardinality: 'single' } },
        ownKeys: {
          wieght: { keysOf: () => null, valueAt: () => 1, curve: { bone: '', component: 'w' } },
        },
        evaluate: () => 1,
      } as never),
    ).toThrow(/ownKeys names wieght/);
  });
});
