// #1818 — reaching the Modifiers, Material and Constraints cards, which the one stack panel draws.
//
// A row is still `<prefix>-row-<nodeId>`, and its mute, ▲, ▼ and ✕ are still `<prefix>-mute-<id>`,
// `-up-`, `-down-` and `-remove-`. Two things moved: the card is `<prefix>-panel`, and adding is two
// clicks, "+ add" and then the offer, as the panel's menu reads. ▲ is now "applied earlier": the
// cards read in apply order, first applied on top.
//
// REF: src/app/StackPanel.tsx; src/app/DataStackCards.tsx.

import type { Locator, Page } from '@playwright/test';

/** The card drawn by the stack panel under `prefix` ('modifier', 'material-op'). */
export function stackCard(page: Page, prefix: string): Locator {
  return page.getByTestId(`${prefix}-panel`);
}

/** Adds an operator of `type` from a card's "+ add" menu, applied last (right under the object). */
export async function addFromCard(page: Page, prefix: string, type: string): Promise<void> {
  await page.getByTestId(`${prefix}-add-first`).click();
  await page.getByTestId(`${prefix}-offer-${type}`).click();
}

/**
 * Clicks one of a row's edits (`remove`, `up`, `down`, `add`), which stay hidden until a person
 * points at the row: hover the `nth` row the card draws, top to bottom, then click it there.
 */
export async function clickRowEdit(
  card: Locator,
  prefix: string,
  edit: 'remove' | 'up' | 'down' | 'add',
  nth = 0,
): Promise<void> {
  const row = card.locator(`[data-testid^="${prefix}-row-"]`).nth(nth);
  await row.hover();
  await row.locator(`[data-testid^="${prefix}-${edit}-"]`).click();
}
