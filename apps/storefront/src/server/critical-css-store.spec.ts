import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import {
	COPY_HOLDER,
	CriticalCssStoreClient,
	STORE_FORMAT,
	StoreUnavailable,
	answerId,
	criticalCssStoreSettings,
	packBody,
	unpackBody,
} from './critical-css-store';

const settings = { token: 'shop-key', baseUrl: 'http://api:4000' };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const ID = 'b'.repeat(64);

describe('the store settings', () => {
	it('are off without the shop key, so each copy keeps its own answers', () => {
		expect(criticalCssStoreSettings({})).toBeNull();
		expect(criticalCssStoreSettings({ SHOP_SERVER_TOKEN: '', ST_API_INTERNAL_URL: 'http://api:4000' })).toBeNull();
	});

	it('call the API on the private network by default, or at the address given', () => {
		expect(criticalCssStoreSettings({ SHOP_SERVER_TOKEN: 'k' })).toEqual({
			token: 'k',
			baseUrl: 'http://api:4000',
		});
		expect(
			criticalCssStoreSettings({ SHOP_SERVER_TOKEN: 'k', ST_API_INTERNAL_URL: 'https://localhost:4000/' }),
		).toEqual({ token: 'k', baseUrl: 'https://localhost:4000' });
		expect(criticalCssStoreSettings({ SHOP_SERVER_TOKEN: 'k', ST_API_INTERNAL_URL: '' })?.baseUrl).toBe(
			'http://api:4000',
		);
	});

	it('stop the start on an address that is not http or https', () => {
		expect(() => criticalCssStoreSettings({ SHOP_SERVER_TOKEN: 'k', ST_API_INTERNAL_URL: 'ftp://api' })).toThrow(
			/ST_API_INTERNAL_URL/,
		);
	});

	it('come from this process by default', () => {
		const held = process.env['SHOP_SERVER_TOKEN'];
		delete process.env['SHOP_SERVER_TOKEN'];
		expect(criticalCssStoreSettings()).toBeNull();
		if (held !== undefined) process.env['SHOP_SERVER_TOKEN'] = held;
	});
});

describe('answers, samples and the copy', () => {
	it('names an answer by its key and the store format, as 64 hex digits', () => {
		expect(answerId('product:en|/a.css|fixed')).toMatch(/^[0-9a-f]{64}$/);
		expect(answerId('a')).not.toBe(answerId('b'));
		expect(STORE_FORMAT).toBe(1);
	});

	it('packs a sample body small and back', () => {
		const body = '<div class="a"></div>'.repeat(500);
		const packed = packBody(body);
		expect(packed.length).toBeLessThan(body.length / 10);
		expect(unpackBody(packed)).toBe(body);
	});

	it('names this copy by its host and process', () => {
		expect(COPY_HOLDER).toMatch(new RegExp(`:${process.pid}:[0-9a-f]{8}$`));
	});
});

describe('the store client', () => {
	it('reads an answer with the shop key, and null when the store holds none', async () => {
		const fetcher = vi
			.fn()
			.mockResolvedValueOnce(json({ css: 'a{}', shape: ['div'], samples: 1, full: false }))
			.mockResolvedValueOnce(new Response('', { status: 404 }));
		const client = new CriticalCssStoreClient(settings, fetcher);
		expect(await client.answer(ID)).toEqual({ css: 'a{}', shape: ['div'], samples: 1, full: false });
		expect(fetcher).toHaveBeenCalledWith(`http://api:4000/internal/critical-css/answers/${ID}`, {
			method: 'GET',
			headers: { authorization: 'Bearer shop-key' },
			signal: expect.any(AbortSignal),
		});
		expect(await client.answer(ID)).toBeNull();
	});

	it('sends a sample and a result as JSON, and checks what comes back', async () => {
		const fetcher = vi
			.fn()
			.mockResolvedValueOnce(json({ added: true, run: null }))
			.mockResolvedValueOnce(json({ stored: true, next: null }))
			.mockResolvedValueOnce(json({ stored: 'yes' }));
		const client = new CriticalCssStoreClient(settings, fetcher);
		const sample = { key: 'k', shape: ['div'], body: packBody('x'), holder: 'h' };
		expect(await client.sample(ID, sample)).toEqual({ added: true, run: null });
		expect(fetcher).toHaveBeenLastCalledWith(`http://api:4000/internal/critical-css/answers/${ID}/samples`, {
			method: 'POST',
			headers: { authorization: 'Bearer shop-key', 'content-type': 'application/json' },
			body: JSON.stringify(sample),
			signal: expect.any(AbortSignal),
		});
		const result = { token: 't', holder: 'h', css: 'a{}', shape: [], from: 1 };
		expect(await client.result(ID, result)).toEqual({ stored: true, next: null });
		expect(fetcher.mock.lastCall?.[1]).toMatchObject({ method: 'PUT', body: JSON.stringify(result) });
		await expect(client.result(ID, result)).rejects.toThrow();
	});

	it('refuses an answer of the wrong shape, as a run without samples', async () => {
		const fetcher = vi
			.fn()
			.mockResolvedValueOnce(json({ css: 'a{}', shape: ['div'], samples: -1, full: false }))
			.mockResolvedValueOnce(json({ added: true, run: { token: 't', from: 1, samples: [] } }));
		const client = new CriticalCssStoreClient(settings, fetcher);
		await expect(client.answer(ID)).rejects.toThrow();
		await expect(client.sample(ID, { key: 'k', shape: [], body: 'H4sI', holder: 'h' })).rejects.toThrow();
	});

	it('says the store is unavailable on any other answer', async () => {
		const client = new CriticalCssStoreClient(
			settings,
			vi.fn(async () => new Response('', { status: 401 })),
		);
		await expect(client.answer(ID)).rejects.toBeInstanceOf(StoreUnavailable);
		await expect(client.sample(ID, { key: 'k', shape: [], body: 'H4sI', holder: 'h' })).rejects.toThrow(
			'critical CSS store answered 401',
		);
	});

	it('uses the global fetch by default', async () => {
		const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('', { status: 404 }));
		expect(await new CriticalCssStoreClient(settings).answer(ID)).toBeNull();
		expect(spy).toHaveBeenCalledOnce();
		spy.mockRestore();
	});
});

/** Every file the browser bundle can be built from: the app, the browser entry and the page shell. */
function browserSources(dir: string): string[] {
	return readdirSync(dir).flatMap((name) => {
		const path = join(dir, name);
		return statSync(path).isDirectory() ? browserSources(path) : /\.(ts|html)$/.test(name) ? [path] : [];
	});
}

describe('the shop key never reaches a browser', () => {
	it('is read by no file the browser bundle is built from, and no such file imports the store', () => {
		const root = process.cwd();
		const files = [...browserSources(join(root, 'src/app')), join(root, 'src/main.ts'), join(root, 'index.html')];
		const offenders = files.filter((file) => {
			const text = readFileSync(file, 'utf8');
			return /SHOP_SERVER_TOKEN|critical-css-store|critical-css-shared/.test(text);
		});
		expect(files.length).toBeGreaterThan(100);
		expect(offenders).toEqual([]);
	});
});
