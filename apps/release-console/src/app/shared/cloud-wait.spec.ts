import { signal } from '@angular/core';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { type CloudWait, CloudWaitView, injectCloudWait } from './cloud-wait';
import { CloudTokens } from '../data/cloud-tokens';
import { CONSOLE_API, ConsoleApi } from '../data/console-api';
import { ThisDevice } from '../devices/this-device';

import type { CloudChangePreview, CloudRequest, ConsoleMode } from '@saha-textile/release-console-contracts';

/** A cloud change's dialog on the console's server (round 7 Dec, A-D1, A-D2, A-P1), and nothing on the Mac. */

const MODE = (mode: 'mac' | 'server'): ConsoleMode => ({
	mode,
	helper: mode === 'mac',
	infisical: false,
	infisicalWrites: false,
	access: mode === 'server',
	fleetFromServer: false,
});
const EDIT = '/api/projects/p1/repos/r1/products/dns/form/edit';
const TOLD: CloudChangePreview = {
	applies: true,
	token: 'a'.repeat(64),
	waitMs: 5000,
	rows: [
		{ label: 'Proxy', now: { text: 'proxied', chip: 'a' }, after: { text: 'DNS only', chip: 'm' } },
		{
			label: 'Record',
			now: { text: 'A ftp.sahatextile.com', chip: null },
			after: { text: 'unchanged', chip: null },
		},
	],
	where: 'Cloudflare · zone sahatextile.com · Production',
	means: 'anyone can look up the origin server’s address for ftp.sahatextile.com; Cloudflare stops caching it',
	askedFrom: 'MacBook Pro · console.sahatextile.com',
	title: null,
	phoneRows: null,
};

/** A dialog's wait and its drawing: the wait made in an injection context, drawn by CloudWaitView. */
interface Host {
	request: ReturnType<typeof signal<CloudRequest | null>>;
	wait: CloudWait;
	view: ComponentFixture<CloudWaitView>;
}

let api: { consoleMode: ReturnType<typeof vi.fn>; cloudChange: ReturnType<typeof vi.fn> };
function draw(mode: 'mac' | 'server', { phone = false, passkey = false } = {}): Host {
	vi.stubGlobal(
		'matchMedia',
		vi.fn(() => ({ matches: phone, addEventListener: () => undefined })),
	);
	api = { consoleMode: vi.fn(async () => MODE(mode)), cloudChange: vi.fn(async () => TOLD) };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: ConsoleApi, useValue: api },
			{ provide: ThisDevice, useValue: { hasPasskey: () => passkey, word: () => 'Face ID' } },
		],
	});
	const request = signal<CloudRequest | null>(null);
	const wait = TestBed.runInInjectionContext(() => injectCloudWait(() => request()));
	const view = TestBed.createComponent(CloudWaitView);
	view.componentRef.setInput('wait', wait);
	view.detectChanges();
	return { request, wait, view };
}
/** The dialog's words, and its main button's as the dialog would write them. */
const said = (h: Host) =>
	`${(h.view.nativeElement as HTMLElement).textContent?.replace(/\s+/g, ' ').trim() ?? ''}`.trim();
const label = (h: Host) => h.wait.label('Save record');
async function settle(h: Host, check: () => void): Promise<void> {
	await vi.waitFor(
		() => {
			TestBed.tick();
			h.view.detectChanges();
			check();
		},
		{ timeout: 7000, interval: 50 },
	);
}

afterEach(() => {
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

describe('on the Mac', () => {
	it('asks nothing: the dialog and its button are as they were (Q1 A)', async () => {
		const h = draw('mac');
		h.request.set({ method: 'POST', path: EDIT, body: {} });
		await settle(h, () => expect(api.consoleMode).toHaveBeenCalled());
		await settle(h, () => expect(h.wait.ready()).toBe(true));
		expect(api.cloudChange).not.toHaveBeenCalled();
		expect(said(h)).toBe('');
		expect(label(h)).toBe('Save record');
	});
});

describe('on the console’s server', () => {
	it('shows what changes, counts 5 s down on the dimmed button, then asks for the device check (A-D1, A-D2)', async () => {
		const h = draw('server');
		h.request.set({ method: 'POST', path: EDIT, body: { id: 'r', values: { proxied: false } } });
		await settle(h, () => expect(said(h)).toContain('Proxy'));
		expect(api.cloudChange).toHaveBeenCalledWith({
			method: 'POST',
			path: EDIT,
			body: { id: 'r', values: { proxied: false } },
		});
		const el = h.view.nativeElement as HTMLElement;
		expect(said(h)).toContain(
			'On the console’s server, every change to Cloudflare, DigitalOcean or a secret shows exactly what changes and waits 5 seconds before it can be confirmed.',
		);
		expect([...el.querySelectorAll('thead th')].map((t) => t.textContent?.trim())).toEqual(['', 'Now', 'After']);
		expect(el.querySelector('tbody .chipg.a')?.textContent).toBe('proxied');
		expect(el.querySelector('tbody .chipg.m')?.textContent).toBe('DNS only');
		expect([...el.querySelectorAll('.xkv dt')].map((t) => t.textContent)).toEqual([
			'Where',
			'What it means',
			'Asked from',
		]);
		expect(said(h)).toContain('MacBook Pro · console.sahatextile.com');
		expect(said(h)).toMatch(/Confirm opens in [1-5] s · read what changes first/);
		expect(label(h)).toMatch(/^Save record · [1-5] s$/);
		expect(h.wait.ready()).toBe(false);
		expect(TestBed.inject(CloudTokens).get('POST', EDIT)).toBe('a'.repeat(64));
		await settle(h, () => expect(said(h)).toContain('Read it? Confirm with your device check.'));
		expect(label(h)).toBe('Save record · PIN');
		expect(h.wait.ready()).toBe(true);
		expect((el.querySelector('.xmeter i') as HTMLElement).style.width).toBe('100%');
		// Closing the dialog forgets its token.
		h.request.set(null);
		await settle(h, () => expect(said(h)).toBe(''));
		expect(TestBed.inject(CloudTokens).get('POST', EDIT)).toBeUndefined();
		expect(label(h)).toBe('Save record');
	}, 10_000);

	it('uses the phone’s words, and names the device check Face ID where it has a passkey (A-P1)', async () => {
		const h = draw('server', { phone: true, passkey: true });
		api.cloudChange.mockResolvedValueOnce({ ...TOLD, waitMs: 0 });
		h.request.set({ method: 'POST', path: EDIT, body: {} });
		await settle(h, () => expect(said(h)).toContain('Read it?'));
		expect(said(h)).toContain(
			'On the console’s server, a change to Cloudflare, DigitalOcean or a secret shows what changes and waits 5 seconds.',
		);
		expect(label(h)).toBe('Save record · Face ID');
		// The table keeps to the sheet's width: fixed columns (droplet brief Part 6, found while drawing).
		expect(h.view.nativeElement.querySelector('table.tb')?.style.tableLayout).toBe('fixed');
	});

	it('draws a change’s shorter rows on a phone, and its own rows on a desktop', async () => {
		const phoneRows = [{ label: 'this copy', now: { text: 'in', chip: 'g' }, after: { text: 'out', chip: 'a' } }];
		const p = draw('server', { phone: true });
		api.cloudChange.mockResolvedValueOnce({ ...TOLD, waitMs: 0, phoneRows });
		p.request.set({ method: 'POST', path: EDIT, body: {} });
		await settle(p, () => expect(said(p)).toContain('this copy'));
		expect(said(p)).not.toContain('Proxy');
		const d = draw('server');
		api.cloudChange.mockResolvedValueOnce({ ...TOLD, waitMs: 0, phoneRows });
		d.request.set({ method: 'POST', path: EDIT, body: {} });
		await settle(d, () => expect(said(d)).toContain('Proxy'));
		expect(said(d)).not.toContain('this copy');
		expect(d.view.nativeElement.querySelector('table.tb')?.style.tableLayout).toBe('');
	});

	it('says when what changes cannot be read, and keeps the button dimmed', async () => {
		const h = draw('server');
		api.cloudChange.mockRejectedValueOnce(new Error('Cloudflare did not answer.'));
		h.request.set({ method: 'POST', path: EDIT, body: {} });
		await settle(h, () => expect(said(h)).toContain('What changes could not be read: Cloudflare did not answer.'));
		expect(h.wait.ready()).toBe(false);
		api.cloudChange.mockRejectedValueOnce('down');
		h.request.set({ method: 'POST', path: EDIT, body: { again: true } });
		await settle(h, () => expect(said(h)).toContain('What changes could not be read: down'));
	});

	it('leaves a change the server does not cover as it was, and ignores an answer to a request since changed', async () => {
		const h = draw('server');
		api.cloudChange.mockResolvedValueOnce({ applies: false });
		h.request.set({ method: 'POST', path: '/api/projects/p1/repos/r1/products/pulls/form/merge', body: {} });
		await settle(h, () => expect(api.cloudChange).toHaveBeenCalledTimes(1));
		await settle(h, () => expect(h.wait.ready()).toBe(true));
		expect(said(h)).toBe('');
		let late: (v: CloudChangePreview) => void = () => undefined;
		let failLate: (e: Error) => void = () => undefined;
		api.cloudChange.mockImplementationOnce(() => new Promise((res) => (late = res)));
		api.cloudChange.mockImplementationOnce(() => new Promise((_res, rej) => (failLate = rej)));
		h.request.set({ method: 'POST', path: EDIT, body: { a: 1 } });
		TestBed.tick();
		h.request.set({ method: 'POST', path: EDIT, body: { a: 2 } });
		TestBed.tick();
		// Asked again with the same request: nothing new is asked.
		h.request.set({ method: 'POST', path: EDIT, body: { a: 2 } });
		TestBed.tick();
		expect(api.cloudChange).toHaveBeenCalledTimes(3);
		late(TOLD);
		h.request.set(null);
		TestBed.tick();
		failLate(new Error('late'));
		await new Promise((res) => setTimeout(res, 10));
		await settle(h, () => expect(said(h)).toBe(''));
		expect(TestBed.inject(CloudTokens).get('POST', EDIT)).toBeUndefined();
	});
});

describe('the console API’s side', () => {
	it('asks what a change does, sends its token with that change only, and drops it once it went through', async () => {
		const fetch = vi.fn(async (url: string, init: RequestInit) => {
			const path = String(url).replace(CONSOLE_API, '');
			if (path === '/api/cloud-change') return Response.json(TOLD);
			if (
				init.method === 'POST' &&
				path === EDIT &&
				(init.headers as Record<string, string>)['x-console-confirm'] === 'wrong'
			)
				return Response.json({ message: 'Wrong PIN or password.' }, { status: 403 });
			return Response.json({ ok: true });
		});
		vi.stubGlobal('fetch', fetch);
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({ providers: [provideRouter([]), provideTanStackQuery(new QueryClient())] });
		const consoleApi = TestBed.inject(ConsoleApi);
		const tokens = TestBed.inject(CloudTokens);
		expect(await consoleApi.cloudChange({ method: 'POST', path: EDIT, body: {} })).toEqual({
			...TOLD,
			title: null,
		});
		tokens.set('POST', '/api/lock/status', 't');
		await consoleApi.lockStatus().catch(() => undefined);
		const headersOf = (i: number) => fetch.mock.calls[i]?.[1]?.headers as Record<string, string>;
		expect(headersOf(1)['x-console-confirm']).toBeUndefined();
		tokens.set('POST', EDIT, 'wrong');
		await expect(
			consoleApi.sendProductForm('p1', 'r1', 'dns', 'edit', { pin: '135790', confirm: '', id: null, values: {} }),
		).rejects.toThrow('Wrong PIN or password.');
		expect(tokens.get('POST', EDIT)).toBe('wrong');
		tokens.set('POST', EDIT, 'b'.repeat(64));
		await consoleApi
			.sendProductForm('p1', 'r1', 'dns', 'edit', { pin: '135790', confirm: '', id: null, values: {} })
			.catch(() => undefined);
		expect(headersOf(3)['x-console-confirm']).toBe('b'.repeat(64));
		expect(tokens.get('POST', EDIT)).toBeUndefined();
		await consoleApi
			.sendProductForm('p1', 'r1', 'dns', 'edit', { pin: '135790', confirm: '', id: null, values: {} })
			.catch(() => undefined);
		expect(headersOf(4)['x-console-confirm']).toBeUndefined();
	});

	it('links an agent for the server, reads, pins and refuses an offered key', async () => {
		const id = 'c'.repeat(48);
		const offer = {
			id,
			projectId: 'a',
			repositoryId: 'b',
			environment: 'staging',
			server: 'saha-textile-staging',
			fingerprint: 'SHA256:x',
			madeOn: 'MacBook Pro',
			madeAt: '2026-12-07T06:20:00.000Z',
			savedIn: '/servers/saha-textile-staging/AGENT_KEY',
			state: 'waiting',
			expiresAt: '2026-12-07T06:35:00.000Z',
			replaces: null,
		};
		const link = {
			environment: 'staging',
			server: 'saha-textile-staging',
			savedIn: offer.savedIn,
			fingerprint: 'SHA256:x',
			offer: id,
			url: `https://console.example.test/p/a/r/b/agents#pin=${id}`,
			host: 'console.example.test',
		};
		const answers: Record<string, unknown> = {
			'POST /api/agents/link-for-server': link,
			[`GET /api/agents/pin-offers/${id}/state`]: { state: 'pinned' },
			[`GET /api/agents/pin-offers/${id}`]: offer,
			[`POST /api/agents/pin-offers/${id}/pin`]: { ...offer, state: 'pinned' },
			[`POST /api/agents/pin-offers/${id}/refuse`]: { refused: true },
		};
		const fetch = vi.fn(async (url: string, init: RequestInit) =>
			Response.json(answers[`${init.method} ${String(url).replace(CONSOLE_API, '')}`]),
		);
		vi.stubGlobal('fetch', fetch);
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({ providers: [provideRouter([]), provideTanStackQuery(new QueryClient())] });
		const consoleApi = TestBed.inject(ConsoleApi);
		expect(
			await consoleApi.linkForServer({ environment: 'staging', server: 'saha-textile-staging', pin: '135790' }),
		).toEqual(link);
		expect(await consoleApi.pinOfferState(id)).toEqual({ state: 'pinned' });
		expect((await consoleApi.pinOffer(id)).fingerprint).toBe('SHA256:x');
		expect((await consoleApi.pinAgentKey(id, '135790', 'a', 'b')).state).toBe('pinned');
		expect(JSON.parse(String(fetch.mock.calls[3]?.[1]?.body))).toEqual({
			pin: '135790',
			projectId: 'a',
			repositoryId: 'b',
		});
		expect(await consoleApi.refusePinOffer(id)).toEqual({ refused: true });
	});

	it('sends a project setting’s device check in its body, and a removal on the Mac with no body (owner msg 66)', async () => {
		const fetch = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ ok: true }));
		vi.stubGlobal('fetch', fetch);
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({ providers: [provideRouter([]), provideTanStackQuery(new QueryClient())] });
		const consoleApi = TestBed.inject(ConsoleApi);
		await consoleApi.removeKey('acme', 'do', {});
		await consoleApi.removeKey('acme', 'do', { pin: '135790' });
		await consoleApi.removeProject('acme', { pin: '135790' });
		expect(
			fetch.mock.calls.map(([url, init]) => [String(url).replace(CONSOLE_API, ''), init.method, init.body]),
		).toEqual([
			['/api/projects/acme/keys/do', 'DELETE', undefined],
			['/api/projects/acme/keys/do', 'DELETE', JSON.stringify({ pin: '135790' })],
			['/api/projects/acme', 'DELETE', JSON.stringify({ pin: '135790' })],
		]);
	});
});
