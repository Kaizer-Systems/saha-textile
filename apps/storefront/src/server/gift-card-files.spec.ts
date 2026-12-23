import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import giftCardFiles from './middleware/gift-card-files';

const h3 = vi.hoisted(() => ({
	send: vi.fn(async () => undefined),
	setResponseHeaders: vi.fn(),
}));

vi.mock('h3', () => ({ ...h3, defineEventHandler: (handler: unknown) => handler }));
vi.mock('../../public/environments/environment', () => ({ environment: { apiUrl: 'https://api.test' } }));

type Handler = (event: unknown) => Promise<unknown>;
const run = giftCardFiles as unknown as Handler;
const LINK = `gc_1.${'a'.repeat(32)}`;

const event = (path: string, method = 'GET', originalUrl?: string) => ({
	method,
	path,
	node: { req: { url: path, headers: {}, ...(originalUrl ? { originalUrl } : {}) }, res: { statusCode: 200 } },
});

beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.unstubAllGlobals());

describe('a sent gift card’s picture and printable card', () => {
	it('fetches the picture behind the card’s link and answers it private, uncached and out of search', async () => {
		const fetch = vi.fn(async () => new Response(new Uint8Array([137, 80, 78, 71]), { status: 200 }));
		vi.stubGlobal('fetch', fetch);
		const answer = event(`/gift-cards/card/${LINK}.png`);
		expect(await run(answer)).toBe(true);
		expect(String((fetch.mock.calls[0] as unknown[])[0])).toMatch(new RegExp(`/gift-cards/card/${LINK}\\.png$`));
		expect(h3.setResponseHeaders).toHaveBeenCalledWith(answer, {
			'Cache-Control': 'private, no-store',
			'X-Robots-Tag': 'noindex, nofollow',
		});
		expect(h3.send).toHaveBeenCalledWith(answer, expect.any(Buffer), 'image/png');
		const pdf = event('/en/x', 'HEAD', `/gift-cards/card/${LINK}.pdf?download=1`);
		await run(pdf);
		expect(h3.send).toHaveBeenLastCalledWith(pdf, expect.any(Buffer), 'application/pdf');
	});

	it('says the card isn’t available when the API refuses or can’t be reached', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => new Response('no', { status: 404 })),
		);
		const missing = event(`/gift-cards/card/${LINK}.png`);
		await run(missing);
		expect(missing.node.res.statusCode).toBe(404);
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => new Response('down', { status: 502 })),
		);
		const down = event(`/gift-cards/card/${LINK}.pdf`);
		await run(down);
		expect(down.node.res.statusCode).toBe(503);
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => {
				throw new Error('offline');
			}),
		);
		const offline = event(`/gift-cards/card/${LINK}.png`);
		await run(offline);
		expect(offline.node.res.statusCode).toBe(503);
		expect(h3.send).toHaveBeenLastCalledWith(
			offline,
			'This gift card is not available.',
			'text/plain; charset=utf-8',
		);
	});

	it('leaves every other request alone', async () => {
		const fetch = vi.fn();
		vi.stubGlobal('fetch', fetch);
		expect(await run(event('/gift-cards'))).toBeUndefined();
		expect(await run(event('/gift-cards/card/short.png'))).toBeUndefined();
		expect(await run(event(`/gift-cards/card/${LINK}.png`, 'POST'))).toBeUndefined();
		expect(fetch).not.toHaveBeenCalled();
	});
});
