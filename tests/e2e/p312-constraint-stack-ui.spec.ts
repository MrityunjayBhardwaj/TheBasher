// #312 — the Constraints-stack inspector UI (the CHOP twin of p209-modifier-stack-ui).
// Observes on the LIVE app that the Constraints section appears on the constrained
// OBJECT (not only on a TrackTo node), and that every row action drives what actually
// RENDERS: add → the aim takes; a 2nd add applied after it wins the band; ▲ (applied
// later) hands the band to the moved member; mute leaves the row LISTED (so it can be
// re-enabled) while the other takes over; remove empties the stack. Since #1818 the stack
// is the Constraints card, whose top row is applied last (2026-11-13).
//
// The rows must describe the fold — that is the invariant this guards.
//
// REF: src/app/StackPanel.tsx; src/app/constraintStack.ts;
//      src/app/nodeConstraints.ts (the fold); docs/RELATIONAL-OPERATORS-DESIGN.md §8.

import type { Locator } from '@playwright/test';
import { expect, test } from './_fixtures';
import { openInspectorSection } from './_inspectorSections';
import { clickRowEdit, selectRow } from './_stackCard';

// #1952 — works inside the outliner / inspector, so it runs with both panels open (see _fixtures).
test.use({ sidePanels: 'open' });

interface UiWindow {
  __basher_selection: { getState: () => { select: (id: string) => void } };
  __basher_dag: { getState: () => { dispatch: (op: unknown) => void } };
  __basher_mesh_world_quaternion?: (nodeId: string) => [number, number, number, number] | null;
}

/** -Z aim axis of the box, normalized. */
async function aimDir(page: import('@playwright/test').Page) {
  return page.evaluate(() => {
    const w = window as unknown as UiWindow;
    const q = w.__basher_mesh_world_quaternion?.('n_box');
    if (!q) return null;
    const [x, y, z, ww] = q;
    const v: [number, number, number] = [
      -(2 * (x * z + ww * y)),
      -(2 * (y * z - ww * x)),
      -(1 - 2 * (x * x + y * y)),
    ];
    const l = Math.hypot(...v) || 1;
    // `+0` normalizes -0 → 0 (toEqual distinguishes them).
    return v.map((n) => +(n / l).toFixed(2) + 0 || 0) as [number, number, number];
  });
}

test('the Constraints panel drives the stack: add / reorder / mute / remove', async ({ page }) => {
  await page.goto('/');
  const layout = page.getByTestId('layout');
  const starter = page.getByRole('button', { name: /Open example Starter Scene/i });
  await Promise.race([
    layout.waitFor({ timeout: 15_000 }).catch(() => undefined),
    starter.waitFor({ timeout: 15_000 }).catch(() => undefined),
  ]);
  if (await starter.isVisible().catch(() => false)) await starter.click();
  await expect(layout).toBeVisible({ timeout: 10_000 });
  await page.waitForFunction(() => Boolean((window as unknown as UiWindow).__basher_selection));

  // Two aim targets: +X and -Z. WIRED into the scene — a Track-To reads the aim node's
  // WORLD transform, which only resolves for a node that is actually in the scene graph.
  // Box forced to the origin so the aim direction is just the target's direction.
  await page.evaluate(() => {
    const w = window as unknown as UiWindow;
    const d = (op: unknown) => w.__basher_dag.getState().dispatch(op);
    d({ type: 'setParam', nodeId: 'n_box', paramPath: 'position', value: [0, 0, 0] });
    for (const [id, pos] of [
      ['n_aimX', [10, 0, 0]],
      ['n_aimZ', [0, 0, -10]],
    ] as const) {
      d({ type: 'addNode', nodeId: id, nodeType: 'Null', params: { position: pos } });
      d({
        type: 'connect',
        from: { node: id, socket: 'out' },
        to: { node: 'n_scene', socket: 'children' },
      });
    }
  });

  // Select the BOX — the constrained OBJECT — and open its Constraints section.
  await page.evaluate(() =>
    (window as unknown as UiWindow).__basher_selection.getState().select('n_box'),
  );
  // #1818 — the stack is the Constraints card, drawn by the one stack panel. It reads in apply
  // order, the top row applied last, and the object's own transform is its bottom row.
  await openInspectorSection(page, 'stack');
  const stack = page.getByTestId('constraint-chain-panel');
  await expect(stack).toBeVisible();
  console.log('[panel] Constraints card is present on the BOX (not just on a TrackTo)');
  const rows = stack.locator('[data-testid^="constraint-chain-row-TrackTo"]');
  await expect(rows).toHaveCount(0);
  const idOf = async (row: Locator) =>
    (await row.getAttribute('data-testid'))!.replace('constraint-chain-row-', '');

  // --- ADD #1, aim at +X.
  await page.getByTestId('constraint-chain-empty-n_box-constraints').click();
  await page.getByTestId('constraint-chain-offer-TrackTo').click();
  await expect(rows).toHaveCount(1);
  const id1 = await idOf(rows.first());
  await page.evaluate(
    (id) =>
      (window as unknown as UiWindow).__basher_dag
        .getState()
        .dispatch({ type: 'setParam', nodeId: id, paramPath: 'aimNode', value: 'n_aimX' }),
    id1,
  );
  await expect.poll(() => aimDir(page)).toEqual([1, 0, 0]);
  console.log('[add #1]  rows=1  rendered aim=[1,0,0]  (+X)');

  // --- ADD #2 after it, aim at -Z. Applied last (drawn on top) → wins the band.
  await clickRowEdit(stack, 'constraint-chain', 'add', 0);
  await page.getByTestId('constraint-chain-offer-TrackTo').click();
  await expect(rows).toHaveCount(2);
  const id2 = await idOf(rows.first());
  expect(id2).not.toBe(id1);
  await page.evaluate(
    (id) =>
      (window as unknown as UiWindow).__basher_dag
        .getState()
        .dispatch({ type: 'setParam', nodeId: id, paramPath: 'aimNode', value: 'n_aimZ' }),
    id2,
  );
  await expect.poll(() => aimDir(page)).toEqual([0, 0, -1]);
  console.log('[add #2]  rows=2  rendered aim=[0,0,-1] (-Z, the one applied last wins)');

  // --- REORDER: move the +X one UP (applied later) → it is applied last → it wins.
  await selectRow(stack.getByTestId(`constraint-chain-row-${id1}`));
  await page.getByTestId(`constraint-chain-up-${id1}`).click();
  await expect.poll(() => aimDir(page)).toEqual([1, 0, 0]);
  console.log('[reorder ▲] rendered aim=[1,0,0]  (+X applied last took the band)');

  // --- MUTE the +X one → the -Z one takes over.
  await page.getByTestId(`constraint-chain-mute-${id1}`).click();
  await expect(page.getByTestId(`constraint-chain-mute-${id1}`)).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(rows).toHaveCount(2); // the muted row is STILL shown (so it can be re-enabled)
  await expect.poll(() => aimDir(page)).toEqual([0, 0, -1]);
  console.log('[mute ●→◌] rows=2 (muted row still listed)  rendered aim=[0,0,-1] (fell through)');

  // --- REMOVE both.
  await selectRow(stack.getByTestId(`constraint-chain-row-${id1}`));
  await page.getByTestId(`constraint-chain-remove-${id1}`).click();
  await expect(rows).toHaveCount(1);
  await selectRow(stack.getByTestId(`constraint-chain-row-${id2}`));
  await page.getByTestId(`constraint-chain-remove-${id2}`).click();
  await expect(rows).toHaveCount(0);
  console.log('[remove ✕] rows=0');
});
