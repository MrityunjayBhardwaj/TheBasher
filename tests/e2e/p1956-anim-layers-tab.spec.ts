// #1988 — Anim Layers as the inspector's fourth stack tab (Modifiers · Constraints · Materials ·
// Anim Layers), drawn by the same stack panel as the other three.
//
// The native skinned bar imports as an armature whose pose reads a base layer. Selecting the
// character and opening the tab: the base is locked at the bottom, layers are added on top through
// the shared panel's "+", a layer's weight is the shared mix bar's own param, order is the panel's
// ▲ (one undo step), the selected layer's bones / solo / bake sit beneath, and Delete takes a layer
// out. A non-character has no Anim Layers tab at all. The one time-based part — a keyed weight — is
// a Graph-editor channel (p1958), not a lane here.

import type { Page } from '@playwright/test';
import { test, expect } from './_fixtures';

// Works inside the inspector, so both side panels start open (#1952).
test.use({ sidePanels: 'open' });

interface Node {
  type: string;
  inputs: Record<string, unknown>;
  params: Record<string, unknown>;
}
interface W {
  __basher_dag: {
    getState: () => {
      state: { outputs: { scene?: { node: string } }; nodes: Record<string, Node> };
      dispatchAtomic: (ops: unknown[], who: string, label: string) => void;
    };
  };
  __basher_selection: { getState: () => { select: (id: string | null) => void } };
  __basher_time: { getState: () => { setTime: (s: number) => void } };
}

async function importBar(page: Page): Promise<{ armature: string; base: string }> {
  return page.evaluate(async () => {
    const w = window as unknown as W;
    const native = await import('/src/core/import/nativeGltfImport.ts');
    const buffer = await fetch('/assets/skinned-bar.glb').then((r) => r.arrayBuffer());
    const dag = w.__basher_dag.getState();
    const result = await native.buildNativeGltfImportOps({
      buffer,
      assetRef: 'user-imports/p1956/skinned-bar.glb',
      sceneNodeId: dag.state.outputs.scene!.node,
      storeImage: async () => 'unused',
    });
    if ('refused' in result) throw new Error(result.refused);
    dag.dispatchAtomic(result.ops, 'user', 'import gltf (native, skinned)');
    const nodes = w.__basher_dag.getState().state.nodes;
    const mod = Object.values(nodes).find((n) => n.type === 'ArmatureModifier')!;
    const armature = (mod.inputs.armature as { node: string }).node;
    const base = (nodes[armature].inputs.pose as { node: string }).node;
    return { armature, base };
  });
}

const select = (page: Page, id: string | null) =>
  page.evaluate((x) => (window as unknown as W).__basher_selection.getState().select(x), id);

/** The pose layers on the armature's wire, from the Object down (chain order, top applied last). */
const chain = (page: Page, armature: string) =>
  page.evaluate((id) => {
    const nodes = (window as unknown as W).__basher_dag.getState().state.nodes;
    const out: string[] = [];
    let at = (nodes[id].inputs.pose as { node?: string } | undefined)?.node;
    while (at && nodes[at]?.type === 'PoseLayer') {
      out.push(at);
      at = (nodes[at].inputs.pose as { node?: string } | undefined)?.node;
    }
    return out;
  }, armature);

const params = (page: Page, id: string) =>
  page.evaluate((x) => (window as unknown as W).__basher_dag.getState().state.nodes[x]?.params, id);

/** Open the inspector's Anim Layers tab (no bottom drawer involved, #1988). */
async function openAnimLayersTab(page: Page) {
  await page.getByTestId('stack-frame-tab-animLayers').click();
  await expect(page.getByTestId('anim-layer-stack')).toBeVisible();
}

/** Add a pose layer through the shared panel's "+" — the same menu every stack tab uses. */
async function addLayer(page: Page) {
  await page.getByTestId('anim-layer-add-first').click();
  await page.getByTestId('anim-layer-offer-PoseLayer').click();
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await expect(page.getByTestId('layout')).toBeVisible({ timeout: 60_000 });
});

test('a non-character has no Anim Layers tab', async ({ page }) => {
  // The default scene's object is a box, no character: the switch offers no Anim Layers tab.
  const cube = await page.evaluate(
    () =>
      Object.entries((window as unknown as W).__basher_dag.getState().state.nodes).find(
        ([, n]) => n.type === 'Object',
      )![0],
  );
  await select(page, cube);
  await expect(page.getByTestId('stack-frame-tab-animLayers')).toHaveCount(0);
});

test('a character’s pose stack in the tab: add, weight, reorder, bones, solo, bake, delete (#1988)', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const { armature, base } = await importBar(page);
  await select(page, armature);
  await openAnimLayersTab(page);

  // The locked base sits at the bottom; nothing above it on a fresh import.
  await expect(page.getByTestId('anim-layer-base')).toContainText('locked');
  await expect(page.locator('[data-testid^="anim-layer-row-"]')).toHaveCount(0);

  // Two layers through the shared panel's "+": the newer is on top (applied last).
  await addLayer(page);
  await expect(page.locator('[data-testid^="anim-layer-row-"]')).toHaveCount(1);
  await addLayer(page);
  await expect(page.locator('[data-testid^="anim-layer-row-"]')).toHaveCount(2);
  const wire = await chain(page, armature);
  expect(wire).toHaveLength(3);
  expect(wire[2]).toBe(base);
  const [top, lower] = wire;

  // Weight is the shared mix bar's own param: set it on the lower layer.
  await select(page, lower);
  const amount = page.getByTestId('anim-layer-mix-amount');
  await amount.fill('0.4');
  await amount.blur();
  await expect.poll(async () => (await params(page, lower))?.weight).toBe(0.4);

  // Order is the panel's ▲ (applied later = toward the top), and one move is one undo step.
  await select(page, lower);
  await page.locator('[data-testid^="anim-layer-up-"]').click();
  await expect.poll(() => chain(page, armature)).toEqual([lower, top, base]);
  await page.keyboard.press('Meta+z');
  await expect.poll(() => chain(page, armature)).toEqual([top, lower, base]);

  // The selected layer's bones sit beneath: a static euler reads Y 18°, with position left alone.
  await page.evaluate(
    ({ id }) => {
      (window as unknown as W).__basher_dag.getState().dispatchAtomic(
        [
          {
            type: 'setParam',
            nodeId: id,
            paramPath: 'members',
            value: [{ bone: 'Spine', rotationMode: 'XYZ', rotation: [0, 18, 0] }],
          },
        ],
        'user',
        'pose a bone (spec)',
      );
    },
    { id: lower },
  );
  await select(page, lower);
  await expect(page.getByTestId('anim-layer-bone-Spine-rotation')).toContainText('Y 18°');
  await expect(page.getByTestId('anim-layer-bone-Spine-position')).toContainText('—');

  // Solo is a pose-only control in the selected layer's extras.
  await page.getByTestId('anim-layer-solo').click();
  await expect.poll(async () => (await params(page, lower))?.solo).toBe(true);

  await page.getByTestId('anim-layer-stack').screenshot({
    path: test.info().outputPath('p1956-anim-layers-tab.png'),
  });

  // Delete the top layer through the selected row's toolbar ✕ (scoped to the toolbar: the lane also
  // draws a "same as" reference row with its own ✕), and the wire joins back up.
  await select(page, top);
  await page
    .locator('[data-testid^="anim-layer-toolbar-"] [data-testid^="anim-layer-remove-"]')
    .click();
  await expect(page.locator('[data-testid^="anim-layer-row-"]')).toHaveCount(1);
  expect(await chain(page, armature)).toEqual([lower, base]);

  // Bake down folds the remaining layer and the base into a new base; both are muted, not removed.
  await select(page, lower);
  await page.getByTestId('anim-layer-bake').click();
  await expect.poll(async () => (await params(page, lower))?.mute).toBe(true);
  expect((await params(page, base))?.mute).toBe(true);
});
