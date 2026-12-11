import { expect, test } from '@playwright/test';
import { canvasSurface, card, dragCanvas, newBoard, openCanvas, seed } from './canvas';

test('write, move and select canvas cards, ask about them, then undo the move', async ({ page, request }) => {
    const board = await newBoard(request);
    const answer = { kind: 'doc' as const, author: 'agent' as const, width: 420, fixedWidth: true };
    const ids = [crypto.randomUUID(), crypto.randomUUID()];
    const [reference, plan, , waiting] = seed(board, [
        { x: 360, y: 160, markdown: 'Existing idea' },
        { id: ids[0], x: 760, y: 120, markdown: 'Plan the launch', height: 40 },
        { ...answer, id: ids[1], below: ids[0], x: 760, y: 208, height: 80, markdown: 'Scope and time.', baselineMarkdown: 'Scope and time.', reply: { ask: 'What are the risks?' } },
        { ...answer, below: ids[1], x: 760, y: 336, height: 60, reply: { ask: 'Which is worse?' } },
    ]);
    const { errors } = await openCanvas(page, board, 4);
    const surface = canvasSurface(page);
    const editor = surface.locator('.tiptap');

    // A click on empty canvas no longer starts a card; a double-click does.
    await surface.click({ position: { x: 150, y: 310 } });
    await expect(surface.locator('[data-card]')).toHaveCount(4);
    await expect(editor).toHaveCount(0);
    await surface.dblclick({ position: { x: 150, y: 310 } });
    await expect(editor).toBeFocused();
    await page.keyboard.down('Space');
    await page.keyboard.down('Space');
    await page.keyboard.up('Space');
    await expect(editor).toHaveJSProperty('textContent', '');
    await page.keyboard.type('Launch checklist');
    await page.keyboard.press('Escape');
    await expect(editor).toHaveCount(0);

    // A click on a text card selects it, with the ask bar under it; a double-click writes in it.
    const written = surface.locator('[data-card]').filter({ hasText: 'Launch checklist' });
    await written.click();
    await expect(written).toHaveAttribute('data-chosen', '');
    await expect(editor).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Send as prompt' })).toBeVisible();
    await written.dblclick();
    await expect(editor).toBeFocused();
    await page.keyboard.press('Escape');

    // Measured against another card, since bringing the ask bar into view can pan the canvas.
    const offset = async () => Math.round((await written.boundingBox())!.x - (await card(page, reference.id).boundingBox())!.x);
    const start = (await written.boundingBox())!, before = await offset();
    await dragCanvas(page, { x: start.x + 16, y: start.y + 14 }, { x: start.x + 110, y: start.y + 80 });
    await expect.poll(offset).toBe(before + 94);
    await card(page, reference.id).click({ modifiers: ['Shift'] });
    await expect(surface.locator('[data-card][data-chosen]')).toHaveCount(2);

    // The bar sends the selection as it stands, or asks a question about it once one is typed.
    const ask = page.getByRole('combobox', { name: 'Ask about 2 objects' });
    await expect(ask).not.toBeFocused();
    await page.keyboard.press('/');
    await expect(ask).toBeFocused();
    await ask.fill('Which comes first?');
    await expect(page.getByRole('button', { name: 'Send ask' })).toBeVisible();
    await ask.fill('');
    await page.keyboard.press('Escape');
    await expect(ask).not.toBeFocused();
    await expect(surface.locator('[data-card][data-chosen]')).toHaveCount(2);

    // A thread reads down one column: each reply carries its question, and the bar under the last one replies.
    await card(page, plan.id).click();
    await expect(surface.getByText('What are the risks?')).toBeVisible();
    await expect(card(page, waiting.id)).toContainText('Queued');
    const reply = page.getByRole('combobox', { name: 'Reply about Plan the launch' });
    await expect(reply).toHaveAttribute('placeholder', 'Reply…');
    const bar = (await reply.boundingBox())!, last = (await card(page, waiting.id).boundingBox())!;
    expect(bar.y).toBeGreaterThan(last.y + last.height);
    if (process.env.THUNK_E2E_SHOTS) await page.screenshot({ path: `${process.env.THUNK_E2E_SHOTS}/canvas-thread.png` });

    await surface.click({ position: { x: 150, y: 700 } });
    await expect(surface.locator('[data-card][data-chosen]')).toHaveCount(0);
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect.poll(offset).toBe(before);
    await expect(written).toContainText('Launch checklist');
    expect(errors).toEqual([]);
});
