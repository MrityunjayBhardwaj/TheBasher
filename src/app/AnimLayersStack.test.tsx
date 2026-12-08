// #1988 — the Anim Layers tab draws the pose lane with the shared StackPanel, plus the pose-only
// extras (the locked base, solo, bake, bones). This mounts it over a real skinned character and
// checks the shared panel actually draws the pose rows, the base is locked below, and picking a
// layer opens its extras.

import { readFileSync } from 'node:fs';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { __resetRegistryForTests } from '../core/dag';
import type { DagState } from '../core/dag/state';
import type { Op } from '../core/dag/types';
import { buildDefaultDagState } from '../core/project/default';
import { buildNativeGltfImportOps } from '../core/import/nativeGltfImport';
import { registerAllNodes } from '../nodes/registerAll';
import { applyOp } from '../test-utils/committedApplyOp';
import { useDagStore } from '../core/dag/store';
import { useSelectionStore } from './stores/selectionStore';
import { addLayerPlan } from '../timeline/animLayersModel';
import { offersAt } from './stackPanelModel';
import { stackOf } from './stackTree';
import { mainInputOfType } from '../core/dag/registry';
import { AnimLayersStack } from './AnimLayersStack';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeAll(() => {
  __resetRegistryForTests();
  registerAllNodes();
});

const apply = (state: DagState, ops: readonly Op[]) =>
  ops.reduce((s, op) => applyOp(s, op).next, state);

/** A skinned character with one pose layer added above the base, and its armature's id. */
async function characterWithLayer(): Promise<{ state: DagState; armature: string; layer: string }> {
  let state = buildDefaultDagState();
  const bytes = readFileSync('public/assets/skinned-bar.glb');
  const r = await buildNativeGltfImportOps({
    buffer: bytes.buffer.slice(
      bytes.byteOffset,
      bytes.byteOffset + bytes.byteLength,
    ) as ArrayBuffer,
    assetRef: 'user-imports/native/skinned-bar.glb',
    sceneNodeId: state.outputs.scene!.node,
    storeImage: async () => 'img',
  });
  if ('refused' in r) throw new Error(r.refused);
  state = apply(state, r.ops);
  const mod = Object.values(state.nodes).find((n) => n.type === 'ArmatureModifier')!;
  const armature = (mod.inputs.armature as { node: string }).node;
  const plan = addLayerPlan(state, armature);
  if (!plan.ok) throw new Error(plan.reason);
  state = apply(state, plan.ops);
  return { state, armature, layer: plan.nodeId };
}

describe('AnimLayersStack — the pose lane as a shared stack panel (#1988)', () => {
  let container: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => useSelectionStore.getState().select(null));
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('draws the pose layer as a shared stack row, with the base locked below', async () => {
    const { state, armature, layer } = await characterWithLayer();
    act(() => useDagStore.getState().hydrate(state));
    act(() => root.render(<AnimLayersStack subject={armature} />));

    // The tab is drawn by the shared StackPanel (prefix "anim-layer"), not a bespoke pane.
    expect(container.querySelector('[data-testid="anim-layer-stack"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="anim-layer-panel"]')).not.toBeNull();
    const rows = container.querySelectorAll('[data-testid^="anim-layer-row-"]');
    expect(rows.length).toBeGreaterThanOrEqual(1);
    // The locked base sits below the panel, kept out of it so the generic toolbar never moves it.
    const base = container.querySelector('[data-testid="anim-layer-base"]');
    expect(base).not.toBeNull();
    expect(base!.textContent).toMatch(/locked/);

    // Picking the layer opens its pose-only extras (solo, bake, bones) — nothing before it is picked.
    expect(container.querySelector('[data-testid="anim-layer-extras"]')).toBeNull();
    act(() => useSelectionStore.getState().select(layer));
    expect(container.querySelector('[data-testid="anim-layer-extras"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="anim-layer-solo"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="anim-layer-bake"]')).not.toBeNull();
  });

  it("the shared panel's + offers a PoseLayer on the pose lane (so Add works like other tabs)", async () => {
    const { state, armature } = await characterWithLayer();
    // PoseLayer must have a main input, or offersAt skips it for an `above` placement and the "+"
    // menu is empty — the one risk the generic panel introduces for the pose lane.
    expect(mainInputOfType('PoseLayer')).toBeTruthy();
    const top = stackOf(state, { node: armature, socket: 'out' })[0];
    if (top?.kind !== 'node') throw new Error('no stack top');
    const firstPose = top.groups.find((g) => g.socket === 'pose')!.rows[0];
    const offers = offersAt(state, { node: armature, socket: 'out' }, { above: firstPose.key });
    expect(offers.map((o) => o.type)).toContain('PoseLayer');
  });
});
