import { createServer, request as forward } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test } from '@playwright/test';
import { newBoard, dragCanvas } from './canvas';

test('two people share a named canvas until its owner ends the invite', async ({ browser, page, request }) => {
    const project = await newBoard(request);
    const boards = `/api/projects/${project.projectId}/boards`;
    const { session } = await (await request.post(boards, { data: { name: 'Together' } })).json();
    const share = boards + '/' + session.id + '/share';
    const login = 'guest@thunk.test';
    await page.goto('/' + project.slug + '/canvas/' + session.id);
    await page.getByRole('button', { name: 'Share canvas' }).click();
    await page.getByRole('textbox', { name: 'Tailnet login' }).fill(login);
    await page.getByRole('button', { name: 'Create invite' }).click();
    await expect(page.getByRole('link', { name: 'Open shared canvas' })).toBeVisible();
    const { url } = await (await request.get(share)).json();
    const pathname = new URL(url).pathname;
    // Isolated loopback ingress supplies the same verified headers as Serve.
    const relay = createServer((incoming, outgoing) => {
        const upstream = forward(new URL(incoming.url!, process.env.THUNK_E2E_URL), {
            method: incoming.method, headers: { ...incoming.headers, host: 'thunk-phone.test', origin: 'https://thunk-phone.test', 'tailscale-user-login': login },
        }, res => { outgoing.writeHead(res.statusCode!, res.headers); res.pipe(outgoing); });
        upstream.on('error', () => outgoing.destroy());
        outgoing.on('close', () => upstream.destroy());
        incoming.pipe(upstream);
    });
    // Next's development client waits for its HMR socket before hydration.
    relay.on('upgrade', (req, socket, head) => {
        if (!req.url?.startsWith('/_next/webpack-hmr')) { socket.destroy(); return; }
        const upstream = forward(new URL(req.url, process.env.THUNK_E2E_URL), { headers: { ...req.headers, host: 'thunk-phone.test', origin: 'https://thunk-phone.test' } });
        upstream.on('upgrade', (res, peer, first) => {
            socket.write('HTTP/1.1 101 Switching Protocols\r\n' + Object.entries(res.headers).map(([k, v]) => k + ': ' + v).join('\r\n') + '\r\n\r\n');
            if (head.length) peer.write(head);
            if (first.length) socket.write(first);
            peer.pipe(socket).pipe(peer);
            socket.on('close', () => peer.destroy());
            peer.on('error', () => socket.destroy());
        });
        upstream.on('error', () => socket.destroy());
        upstream.end();
    });
    await new Promise<void>(resolve => relay.listen(0, '127.0.0.1', resolve));
    const baseURL = 'http://127.0.0.1:' + (relay.address() as AddressInfo).port;
    const guest = await browser.newContext({ baseURL });
    try {
        await guest.addCookies([{ name: 'thunk.look', value: 'vanilla', url: baseURL }]);
        const second = await guest.newPage();
        expect((await guest.request.get(boards + '/main')).status()).toBe(403);
        expect((await guest.request.post(share, { data: { login: null } })).status()).toBe(403);
        await Promise.all([page.goto(pathname), second.goto(pathname)]);
        await expect(second.locator('html')).toHaveClass(/look-vanilla/);
        await expect(page.locator('html')).toHaveClass(/look-space/);
        await expect(second.getByRole('button', { name: 'Add sticky' })).toBeEnabled();
        await page.mouse.move(600, 350);
        await page.mouse.wheel(0, -200);
        await expect.poll(() => page.locator('main > div').first().evaluate(el => getComputedStyle(el).transform)).not.toBe('matrix(1, 0, 0, 1, 0, 0)');
        await second.mouse.move(500, 300);
        const cursor = page.getByText('↖ ' + login);
        await expect(cursor).toBeVisible();
        const projected = await page.locator('main > div').first().evaluate(el => {
            const point = new DOMPoint(500, 300).matrixTransform(new DOMMatrix(getComputedStyle(el).transform));
            return { x: Math.round(point.x), y: Math.round(point.y) };
        });
        const position = (await cursor.boundingBox())!;
        expect({ x: Math.round(position.x), y: Math.round(position.y) }).toEqual(projected);
        await page.getByRole('button', { name: 'Add sticky' }).click();
        const sticky = second.locator('[data-card]').first();
        await expect(sticky).toBeVisible();
        await sticky.dblclick();
        await second.getByLabel('Card text').fill('Guest contribution');
        await expect(page.getByText(login + ' is editing')).toBeVisible();
        await second.getByRole('button', { name: 'Save text' }).click();
        await expect(page.locator('[data-card]')).toHaveText('Guest contribution');
        const box = (await sticky.boundingBox())!;
        await dragCanvas(second, { x: box.x + 20, y: box.y + 20 }, { x: box.x - 180, y: box.y - 80 });
        await second.getByRole('button', { name: 'Add sticky' }).click();
        await expect(page.locator('[data-card]')).toHaveCount(2);
        const other = page.locator('[data-card]').filter({ hasText: /^Sticky$/ });
        const bounds = (await other.boundingBox())!;
        await dragCanvas(page, { x: bounds.x + 10, y: bounds.y + 10 }, { x: bounds.x + 110, y: bounds.y + 80 });
        await page.getByRole('button', { name: 'Connect', exact: true }).click();
        await other.click();
        await page.locator('[data-card]').filter({ hasText: 'Guest contribution' }).click();
        await expect(second.locator('main > div > svg path')).toHaveCount(1);
        await page.locator('[data-card]').filter({ hasText: 'Guest contribution' }).dblclick();
        await page.getByLabel('Card text').fill('Owner revision');
        await page.getByRole('button', { name: 'Save text' }).click();
        await second.reload();
        await expect(second.getByText('Owner revision')).toBeVisible();
        await request.post(share, { data: { login: null } });
        await expect(second.getByText('Canvas access ended')).toBeVisible();
        expect((await guest.request.get('/api' + pathname)).status()).toBe(403);
    } finally {
        await guest.close();
        relay.closeAllConnections();
        relay.close();
    }
});
