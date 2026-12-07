// #1956 — the drawer's Anim Layers tab: the selected character's pose layers as lanes over time.
//
// The native skinned bar (Blender's own export) imports as an armature whose pose reads a base layer
// holding the file's keys. Through the tab alone: two layers are added (the newer on top, applied
// last), the playhead crosses the lanes and follows the time, a layer's weight is edited in the tab
// and is the layer's own value, a keyed weight draws its curve in its lane (#1927), Delete takes one
// out, Bake down folds the other into a new base. With nothing selected, or the cube selected, the
// tab says why it lists nothing and offers no Add.

import type { Page } from '@playwright/test';
import { test, expect } from './_fixtures';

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

/** The pose layers on the armature's wire, from the Object down. */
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

async function openTab(page: Page) {
  await page.getByTestId('timeline-drawer-toggle').click();
  await page.getByTestId('timeline-tab-animLayers').click();
  await expect(page.getByTestId('anim-layers-pane')).toBeVisible();
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await expect(page.getByTestId('layout')).toBeVisible({ timeout: 60_000 });
});

test('Anim Layers sits between NLA and Curves', async ({ page }) => {
  await page.getByTestId('timeline-drawer-toggle').click();
  const labels = await page.getByTestId('timeline-tab-strip').getByRole('tab').allTextContents();
  expect(labels.indexOf('Anim Layers')).toBe(labels.indexOf('NLA') + 1);
  expect(labels.indexOf('Curves')).toBe(labels.indexOf('Anim Layers') + 1);
});

test('with nothing selected, or an object that is no character, it says so and offers no Add', async ({
  page,
}) => {
  await select(page, null);
  await openTab(page);
  await expect(page.getByTestId('anim-layers-empty')).toHaveAttribute(
    'data-reason',
    'nothing-selected',
  );
  await expect(page.getByTestId('anim-layers-add')).toHaveCount(0);
  const cube = await page.evaluate(
    () =>
      Object.entries((window as unknown as W).__basher_dag.getState().state.nodes).find(
        ([, n]) => n.type === 'Object',
      )![0],
  );
  await select(page, cube);
  await expect(page.getByTestId('anim-layers-empty')).toHaveAttribute(
    'data-reason',
    'not-a-character',
  );
  await expect(page.getByTestId('anim-layers-empty')).toContainText('has no pose layers');
  await expect(page.getByTestId('anim-layers-add')).toHaveCount(0);
});

test('a character’s layers: added on top, the playhead crosses them, edits are the layer’s own', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const { armature, base } = await importBar(page);
  await select(page, armature);
  await openTab(page);

  // A fresh import: no rows above the locked base.
  await expect(page.getByTestId('anim-layers-base')).toContainText('Base');
  await expect(page.getByTestId('anim-layers-base')).toContainText('locked');
  await expect(page.locator('[data-testid^="anim-layers-row-"]')).toHaveCount(0);

  // Two layers through + Add Layer: the newer is on top, which is the one the Object reads first.
  await page.getByTestId('anim-layers-add').click();
  await expect(page.locator('[data-testid^="anim-layers-row-"]')).toHaveCount(1);
  await page.getByTestId('anim-layers-add').click();
  await expect(page.locator('[data-testid^="anim-layers-row-"]')).toHaveCount(2);
  const wire = await chain(page, armature);
  expect(wire).toHaveLength(3);
  expect(wire[2]).toBe(base);
  const shown = await page
    .locator('[data-testid^="anim-layers-row-"]')
    .evaluateAll((els) =>
      els.map((e) => e.getAttribute('data-testid')!.slice('anim-layers-row-'.length)),
    );
  expect(shown).toEqual([wire[0], wire[1]]);
  const [top, lower] = wire;
  // The layer just added is the picked one.
  await expect(page.getByTestId(`anim-layers-row-${top}`)).toHaveAttribute('data-selected', 'true');

  // The playhead crosses the lanes and follows the time.
  await page.evaluate(() => (window as unknown as W).__basher_time.getState().setTime(0));
  const t0 = Number(await page.getByTestId('anim-layers-playhead').getAttribute('data-t'));
  await page.evaluate(() => (window as unknown as W).__basher_time.getState().setTime(2));
  await expect(page.getByTestId('anim-layers-playhead')).not.toHaveAttribute(
    'data-t',
    t0.toFixed(4),
  );
  const t2 = Number(await page.getByTestId('anim-layers-playhead').getAttribute('data-t'));
  expect(t2).toBeGreaterThan(t0);
  const lane = await page.getByTestId(`anim-layers-lane-${top}`).boundingBox();
  const head = await page.getByTestId('anim-layers-playhead').boundingBox();
  expect(head!.y).toBeLessThanOrEqual(lane!.y);
  expect(head!.y + head!.height).toBeGreaterThanOrEqual(lane!.y + lane!.height);

  // Pick the lower layer and edit its weight in the tab: it is the layer's own param.
  await page.getByTestId(`anim-layers-layer-name-${lower}`).click();
  await expect(page.getByTestId(`anim-layers-row-${lower}`)).toHaveAttribute(
    'data-selected',
    'true',
  );
  const weight = page
    .getByTestId('anim-layers-settings')
    .getByTestId(`inspector-input-${lower}-weight`);
  await weight.fill('0.4');
  await expect.poll(async () => (await params(page, lower))?.weight).toBe(0.4);
  // The shared row says what is not its default: here, the weight.
  await expect(page.getByTestId(`anim-layers-layer-badge-${lower}`)).toContainText('weight 0.4');
  await expect(page.getByTestId(`anim-layers-lane-${lower}`)).toHaveAttribute(
    'data-keyed',
    'false',
  );
  // #1927 — a weight with no keys is one held line in its lane, at its value.
  await expect(page.getByTestId(`anim-layers-weight-value-${lower}`)).toHaveText('0.40 · held');
  await expect(page.getByTestId(`anim-layers-weight-key-${lower}`)).toHaveCount(0);
  expect(
    await page
      .getByTestId(`anim-layers-weight-curve-${lower}`)
      .locator('polyline')
      .getAttribute('points'),
  ).toBe('0,60 100,60');

  // A layer added while another is picked becomes the picked one; Delete then takes it out again.
  await page.getByTestId('anim-layers-add').click();
  await expect(page.locator('[data-testid^="anim-layers-row-"]')).toHaveCount(3);
  const newest = (await chain(page, armature))[0];
  await expect(page.getByTestId(`anim-layers-row-${newest}`)).toHaveAttribute(
    'data-selected',
    'true',
  );
  await page.getByTestId('anim-layers-delete').click();
  await expect(page.locator('[data-testid^="anim-layers-row-"]')).toHaveCount(2);
  expect(await chain(page, armature)).toEqual([top, lower, base]);

  // #1927 — a layer whose weight is keyed draws its curve in its lane (design board 14d): the line,
  // the keys as dots and the weight at the playhead. The keys are written as the layer holds them
  // (a `weight` channel inside it). Pressing I on the weight writes the same thing; that road is
  // p1958's, so this spec writes the curve directly.
  await page.evaluate((id) => {
    const dag = (window as unknown as W).__basher_dag.getState();
    dag.dispatchAtomic(
      [
        {
          type: 'setParam',
          nodeId: id,
          paramPath: 'channels',
          value: [
            {
              bone: '',
              component: 'weight',
              keyframes: [
                { time: 0, value: 0 },
                { time: 1, value: 1 },
              ],
            },
          ],
        },
      ],
      'user',
      'key layer weight (spec)',
    );
  }, lower);
  await expect(page.getByTestId(`anim-layers-lane-${lower}`)).toHaveAttribute('data-keyed', 'true');
  await expect(page.getByTestId(`anim-layers-lane-${lower}`)).toContainText('2 keys');
  const curve = page.getByTestId(`anim-layers-weight-curve-${lower}`).locator('polyline');
  await expect(curve).toHaveCount(1);
  const points = ((await curve.getAttribute('points')) ?? '')
    .trim()
    .split(/\s+/)
    .map((p) => p.split(',').map(Number));
  // Sampled across the span, left to right, 0 at the bottom (y 100) to 1 at the top (y 0): it
  // starts held at 0 and rises to 1 by the second key.
  expect(points.length).toBeGreaterThan(20);
  expect(points[0]).toEqual([0, 100]);
  expect(points[points.length - 1][0]).toBe(100);
  expect(points[points.length - 1][1]).toBeCloseTo(0, 6);
  const keyDots = page.getByTestId(`anim-layers-weight-key-${lower}`);
  await expect(keyDots).toHaveCount(2);
  expect(await keyDots.evaluateAll((els) => els.map((e) => e.getAttribute('data-weight')))).toEqual(
    ['0.0000', '1.0000'],
  );
  // The weight at the playhead is the layer's own, read where the lane's playhead stands.
  await page.evaluate(() => (window as unknown as W).__basher_time.getState().setTime(0.5));
  await expect(page.getByTestId(`anim-layers-weight-value-${lower}`)).toContainText(
    '0.50 at playhead',
  );
  // The row reads the same moment as its lane: its badge says the weight playing now.
  await expect(page.getByTestId(`anim-layers-layer-badge-${lower}`)).toContainText('weight 0.5');
  // The key at 1 s sits under the playhead when the playhead is at 1 s: one mapping for both.
  await page.evaluate(() => (window as unknown as W).__basher_time.getState().setTime(1));
  await expect(page.getByTestId(`anim-layers-weight-value-${lower}`)).toContainText(
    '1.00 at playhead',
  );
  const dot = await keyDots.nth(1).boundingBox();
  const playhead = await page.getByTestId('anim-layers-playhead').boundingBox();
  expect(Math.abs(dot!.x + dot!.width / 2 - (playhead!.x + playhead!.width / 2))).toBeLessThan(2);
  await page.evaluate(() => (window as unknown as W).__basher_time.getState().setTime(0.5));
  await page.getByTestId('anim-layers').screenshot({
    path: test.info().outputPath('p1956-anim-layers-weight-curve.png'),
  });

  // Delete takes the top layer out and joins the wire back up.
  await page.getByTestId(`anim-layers-layer-name-${top}`).click();
  await page.getByTestId('anim-layers-delete').click();
  await expect(page.locator('[data-testid^="anim-layers-row-"]')).toHaveCount(1);
  expect(await chain(page, armature)).toEqual([lower, base]);

  // The base is locked: picking it leaves nothing to delete or bake.
  await page.getByTestId('anim-layers-base').getByRole('button').click();
  await expect(page.getByTestId('anim-layers-delete')).toBeDisabled();
  await expect(page.getByTestId('anim-layers-bake')).toBeDisabled();

  // Bake down at the remaining layer: it and the base are folded into a new base and muted.
  await page.getByTestId(`anim-layers-layer-name-${lower}`).click();
  await page.getByTestId('anim-layers-bake').click();
  await expect.poll(async () => (await params(page, lower))?.mute).toBe(true);
  expect((await params(page, base))?.mute).toBe(true);
  await expect(page.getByTestId('anim-layers-notice')).toHaveCount(0);

  // The filter narrows the rows by name.
  await page.getByTestId('anim-layers-filter').fill('zzz-no-such-layer');
  await expect(page.locator('[data-testid^="anim-layers-row-"]')).toHaveCount(0);
  await expect(page.getByTestId('anim-layers-base')).toBeVisible();
});

// #1927 — Mute and Solo in the footer speak the agent's layer-state verb, so the tab and the agent
// change a layer's state by one road. The locked base has no such state to flip here.
test('Mute and Solo flip the picked layer’s own state, and the base offers neither', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const { armature, base } = await importBar(page);
  await select(page, armature);
  await openTab(page);

  // Only the base: nothing above it to mute or solo.
  await expect(page.getByTestId('anim-layers-mute')).toBeDisabled();
  await expect(page.getByTestId('anim-layers-solo')).toBeDisabled();

  await page.getByTestId('anim-layers-add').click();
  const [layer] = await chain(page, armature);
  expect(layer).not.toBe(base);
  const row = page.getByTestId(`anim-layers-row-${layer}`);
  await expect(row).toHaveAttribute('data-selected', 'true');

  const mute = page.getByTestId('anim-layers-mute');
  await expect(mute).toBeEnabled();
  await expect(mute).toHaveText('Mute');
  await mute.click();
  await expect.poll(async () => (await params(page, layer))?.mute).toBe(true);
  // The row's eye says it too: the shared row's mute, drawn hidden.
  await expect(page.getByTestId(`anim-layers-layer-mute-${layer}`)).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(mute).toHaveText('Unmute');
  await expect(mute).toHaveAttribute('aria-pressed', 'true');

  const solo = page.getByTestId('anim-layers-solo');
  await solo.click();
  await expect.poll(async () => (await params(page, layer))?.solo).toBe(true);
  await expect(page.getByTestId(`anim-layers-solo-${layer}`)).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  // One field per click: the mute is left as it was.
  expect((await params(page, layer))?.mute).toBe(true);

  await mute.click();
  await expect.poll(async () => (await params(page, layer))?.mute).toBe(false);
  await expect(page.getByTestId(`anim-layers-layer-mute-${layer}`)).toHaveAttribute(
    'aria-pressed',
    'false',
  );
  await expect(page.getByTestId('anim-layers-notice')).toHaveCount(0);
  await page.getByTestId('anim-layers').screenshot({
    path: test.info().outputPath('p1956-anim-layers-solo.png'),
  });

  // The row's own eye and S chip flip that row, by the same verb (#1927: the shared row's eye, and the
  // solo the lanes add to it).
  await page.getByTestId(`anim-layers-layer-mute-${layer}`).click();
  await expect.poll(async () => (await params(page, layer))?.mute).toBe(true);
  await page.getByTestId(`anim-layers-solo-${layer}`).click();
  await expect.poll(async () => (await params(page, layer))?.solo).toBe(false);
  await page.getByTestId(`anim-layers-layer-mute-${layer}`).click();
  await expect.poll(async () => (await params(page, layer))?.mute).toBe(false);

  // The base, picked: both are off again.
  await page.getByTestId('anim-layers-base').getByRole('button').click();
  await expect(page.getByTestId('anim-layers-mute')).toBeDisabled();
  await expect(page.getByTestId('anim-layers-solo')).toBeDisabled();
});

// #1927 — order is edited here, as Blender's NLA editor orders its tracks in its own list: ▲ ▼ on the
// picked row, PageUp / PageDown over the list (Shift: to the top / bottom), never under the base.
test('the picked layer moves with ▲ ▼ and PageUp / PageDown, and never under the base', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const { armature, base } = await importBar(page);
  await select(page, armature);
  await openTab(page);
  await page.getByTestId('anim-layers-add').click();
  await page.getByTestId('anim-layers-add').click();
  const [top, lower] = await chain(page, armature);

  // ▲ on the lower layer: it is now applied last, on top.
  await page.getByTestId(`anim-layers-layer-name-${lower}`).click();
  await page.getByTestId(`anim-layers-up-${lower}`).click();
  await expect.poll(() => chain(page, armature)).toEqual([lower, top, base]);
  await expect(page.getByTestId(`anim-layers-row-${lower}`)).toHaveAttribute(
    'data-selected',
    'true',
  );

  // PageDown over the list moves it back; Shift+PageUp sends it to the top again.
  await page.getByTestId('anim-layers-list').hover();
  await page.keyboard.press('PageDown');
  await expect.poll(() => chain(page, armature)).toEqual([top, lower, base]);
  await page.keyboard.press('Shift+PageUp');
  await expect.poll(() => chain(page, armature)).toEqual([lower, top, base]);

  // The lowest layer cannot go under the base: refused, said, nothing moved.
  await page.getByTestId(`anim-layers-layer-name-${top}`).click();
  await page.getByTestId(`anim-layers-down-${top}`).click();
  await expect(page.getByTestId('anim-layers-notice')).toContainText('lowest layer above the base');
  expect(await chain(page, armature)).toEqual([lower, top, base]);

  // One move is one undo step.
  await page.keyboard.press('Meta+z');
  await expect.poll(() => chain(page, armature)).toEqual([top, lower, base]);
  await page.getByTestId('anim-layers').screenshot({
    path: test.info().outputPath('p1956-anim-layers-reorder.png'),
  });
});

// #1927 — under the selected layer: the bones it holds, with what it gives each part at the playhead
// (design board 14d: "members & per-bone values live here — not in the row"). The base holds the
// file's keyed bone; a layer given a static euler rotation reads it as authored, and `—` where it
// leaves a part alone.
test('the selected layer lists its bones, P / R / S at the playhead, — where it leaves a part alone', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const { armature, base } = await importBar(page);
  await select(page, armature);
  await openTab(page);

  // The base: the file's bone, its rotation keyed (a quaternion curve), moving with the playhead.
  await page.getByTestId('anim-layers-base').getByRole('button').click();
  const members = ((await params(page, base))?.members ?? []) as { bone: string }[];
  expect(members.length).toBeGreaterThan(0);
  const bone = members[0].bone;
  const settings = page.getByTestId('anim-layers-settings');
  await expect(settings.getByTestId(`anim-layers-bone-${bone}`)).toBeVisible();
  const rotation = settings.getByTestId(`anim-layers-bone-${bone}-rotation`);
  await expect(rotation).toHaveAttribute('data-keyed', 'true');
  await expect(settings.getByTestId(`anim-layers-bone-${bone}-position`)).toContainText('—');
  await expect(settings.getByTestId(`anim-layers-bone-${bone}-position`)).toHaveAttribute(
    'data-set',
    'false',
  );
  await page.evaluate(() => (window as unknown as W).__basher_time.getState().setTime(0));
  await expect(rotation).toContainText('q 1.00 0.00 0.00 0.00');
  const atRest = await rotation.textContent();
  await page.evaluate(() => (window as unknown as W).__basher_time.getState().setTime(0.5));
  await expect(rotation).not.toHaveText(atRest!);
  await expect(rotation).toContainText('q 0.93');

  // A layer added on top holds nothing yet, and says so.
  await page.getByTestId('anim-layers-add').click();
  const [layer] = await chain(page, armature);
  await expect(settings.getByTestId('anim-layers-bones-empty')).toBeVisible();

  // Given the bone with a static euler rotation (as a hand-pose writes a member), it reads Y 18°.
  await page.evaluate(
    ({ id, name }) => {
      const dag = (window as unknown as W).__basher_dag.getState();
      dag.dispatchAtomic(
        [
          {
            type: 'setParam',
            nodeId: id,
            paramPath: 'members',
            value: [{ bone: name, rotationMode: 'XYZ', rotation: [0, 18, 0] }],
          },
        ],
        'user',
        'pose a bone (spec)',
      );
    },
    { id: layer, name: bone },
  );
  await expect(settings.getByTestId(`anim-layers-bone-${bone}-rotation`)).toContainText('Y 18°');
  await expect(settings.getByTestId(`anim-layers-bone-${bone}-rotation`)).toHaveAttribute(
    'data-keyed',
    'false',
  );
  await expect(settings.getByTestId(`anim-layers-bone-${bone}-scale`)).toContainText('—');
  await page.getByTestId('anim-layers').screenshot({
    path: test.info().outputPath('p1956-anim-layers-bones.png'),
  });
});
