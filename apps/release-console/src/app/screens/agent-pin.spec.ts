import type { Type } from '@angular/core';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';

import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AgentLink, AgentPin, keySource, shortPrint, takePinOffer } from './agent-link';
import { AgentsScreen, agentRows } from './agents-screen';
import { AgentStream } from '../data/agent-stream';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { ThisDevice } from '../devices/this-device';

import type { ConsoleMode, Environment, Repository } from '@saha-textile/release-console-contracts';

/**
 * Round 7 December, Q10 A: linking a server's agent while the Mac reads Fleet from the console on its server, the
 * server's Pin this agent's key (fingerprint only, the device check), and the tools server among the agents.
 */

const ID = 'c'.repeat(48);
const FP = 'SHA256:Qm3fV9x2abcdefghijklmnopqrstuvwxyz0127Ka2';
const MODE = (over: Partial<ConsoleMode> = {}): ConsoleMode => ({
	mode: 'mac',
	helper: true,
	infisical: false,
	infisicalWrites: false,
	access: false,
	fleetFromServer: true,
	...over,
});
const REPO = {
	id: 'r1',
	name: 'saha-textile',
	environments: [
		{ name: 'local', label: 'Local', cloudId: null, secretsId: null, secretsPath: '' },
		{
			name: 'staging',
			label: 'Staging',
			cloudId: 'do',
			secretsId: 'inf',
			secretsPath: 'saha-textile-staging/staging',
		},
	],
	secrets: [{ id: 'inf', vendor: 'infisical', address: '', keyIds: [] }],
} as unknown as Repository;
const LINK = {
	environment: 'staging',
	server: 'saha-textile-staging',
	savedIn: '/servers/saha-textile-staging/AGENT_KEY',
	fingerprint: FP,
	offer: ID,
	url: `https://console.sahatextile.com/p/p1/r/r1/agents#pin=${ID}`,
	host: 'console.sahatextile.com',
};
const OFFER = {
	id: ID,
	projectId: 'p1',
	repositoryId: 'r1',
	environment: 'staging',
	server: 'saha-textile-staging',
	fingerprint: FP,
	madeOn: 'MacBook Pro',
	madeAt: '2026-12-07T06:20:00.000Z',
	savedIn: LINK.savedIn,
	state: 'waiting',
	expiresAt: '2026-12-07T06:35:00.000Z',
	replaces: null as { enrolledAt: string; lastAt: string | null } | null,
};

function apiOf(mode = MODE()) {
	return {
		consoleMode: vi.fn(async () => mode),
		helper: vi.fn(async () => ({ reachable: true, root: '/', message: '', devServers: null })),
		agents: vi.fn(async () => ({ agents: [] as unknown[], everyMs: 30_000 })),
		linkAgent: vi.fn(async () => ({})),
		linkForServer: vi.fn(async () => LINK),
		pinOfferState: vi.fn(async () => ({ state: 'pinned' })),
		pinOffer: vi.fn(async () => OFFER),
		pinAgentKey: vi.fn(async () => ({ ...OFFER, state: 'pinned' })),
		refusePinOffer: vi.fn(async () => ({ refused: true })),
	};
}
let api = apiOf();
let queries = new QueryClient();
function draw<T>(type: Type<T>, inputs: Record<string, unknown>, passkey = false): ComponentFixture<T> {
	vi.stubGlobal(
		'matchMedia',
		vi.fn(() => ({ matches: false, addEventListener: () => undefined })),
	);
	queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideTanStackQuery(queries),
			{ provide: ConsoleApi, useValue: api },
			{ provide: Router, useValue: { navigate: vi.fn(async () => true) } },
			{ provide: AgentStream, useValue: { open: () => () => undefined, connected: () => false } },
			{
				provide: ThisDevice,
				useValue: {
					hasPasskey: () => passkey,
					word: () => 'Face ID',
					phone: () => null,
					loadPhone: () => undefined,
					guess: () => ({ platform: 'mac', word: 'Touch ID' }),
					checkTicket: () => new Promise(() => undefined),
				},
			},
			{
				provide: ConsoleContext,
				useValue: {
					environments: () => REPO.environments,
					projectId: () => 'p1',
					repoId: () => 'r1',
					repo: () => REPO,
					project: () => ({ name: 'Saha Textile' }),
				},
			},
		],
	});
	const f = TestBed.createComponent(type);
	for (const [k, v] of Object.entries(inputs)) f.componentRef.setInput(k, v);
	f.detectChanges();
	return f;
}
const el = (f: ComponentFixture<unknown>) => f.nativeElement as HTMLElement;
const said = (f: ComponentFixture<unknown>) => el(f).textContent?.replace(/\s+/g, ' ') ?? '';
async function settle(f: ComponentFixture<unknown>, check: () => void): Promise<void> {
	await vi.waitFor(
		() => {
			f.detectChanges();
			check();
		},
		{ timeout: 5000 },
	);
}
const button = (f: ComponentFixture<unknown>, words: string) =>
	[...el(f).querySelectorAll('button')].find((b) => b.textContent?.includes(words)) as HTMLButtonElement;
const setPin = (f: ComponentFixture<unknown>, value: string) => {
	(f.componentInstance as unknown as { pin: { set(v: string): void } }).pin.set(value);
	f.detectChanges();
};
const submit = (f: ComponentFixture<unknown>) => {
	el(f).querySelector('form')?.dispatchEvent(new Event('submit'));
	f.detectChanges();
};

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	api = apiOf();
});

describe('where a key goes, and how it is named', () => {
	it('saves the tools server’s key in the tools project, every other in its environment’s own place', () => {
		expect(keySource(null, 'tools')).toEqual({
			kind: 'infisical',
			vendor: 'infisical',
			place: { project: 'saha-textile-tools', environment: 'prod', folder: '/' },
		});
		expect(keySource(REPO, 'staging')).toMatchObject({ kind: 'infisical' });
		expect(keySource(null, 'staging')).toEqual({ kind: 'none' });
		expect(shortPrint(FP)).toBe('SHA256:Qm3fV9x2…7Ka2');
		expect(shortPrint('SHA256:short')).toBe('SHA256:short');
	});

	it('takes a pin link’s offer off the address once, and nothing else', () => {
		const replaceState = vi.fn();
		const hist = { replaceState, state: { a: 1 } };
		expect(takePinOffer({ hash: `#pin=${ID}`, pathname: '/p/p1/r/r1/agents', search: '?x=1' }, hist)).toBe(ID);
		expect(replaceState).toHaveBeenCalledWith({ a: 1 }, '', '/p/p1/r/r1/agents?x=1');
		expect(takePinOffer({ hash: '#pin=short', pathname: '/', search: '' }, hist)).toBeNull();
		expect(takePinOffer({ hash: '', pathname: '/', search: '' }, hist)).toBeNull();
		expect(replaceState).toHaveBeenCalledTimes(1);
		expect(takePinOffer()).toBeNull();
	});
});

describe('Link a server on the Mac that reads Fleet from the server (Q10-A1)', () => {
	it('makes and saves the key here, then shows where to pin it, and follows it until it is pinned', async () => {
		const open = vi.fn();
		vi.stubGlobal('open', open);
		const f = draw(AgentLink, { environment: 'staging' });
		await settle(f, () => expect(said(f)).toContain('on the console’s server only'));
		expect(said(f)).toContain('recommended');
		expect(button(f, 'Show it once').disabled).toBe(true);
		setPin(f, '135790');
		submit(f);
		await settle(f, () => expect(el(f).querySelector('.ch')?.textContent).toContain('Link saha-textile-staging'));
		expect(api.linkForServer).toHaveBeenCalledWith({
			environment: 'staging',
			server: 'saha-textile-staging',
			pin: '135790',
			keyTo: 'infisical',
			projectId: 'p1',
			repositoryId: 'r1',
		});
		expect(api.linkAgent).not.toHaveBeenCalled();
		expect(said(f)).toContain('Key made on this Mac.');
		expect(said(f)).toContain('Private half saved in Infisical /servers/saha-textile-staging/AGENT_KEY.');
		expect(said(f)).toContain('ed25519 · SHA256:Qm3fV9x2…7Ka2');
		expect(said(f)).toContain('saha-textile-staging · Staging');
		expect(said(f)).toContain('read from console.sahatextile.com, so the key is pinned there');
		expect(said(f)).toContain('The private key never leaves this Mac and Infisical');
		// "pinned" is in the Fleet line already: wait for the offer's own state, which turns Cancel into Close.
		await settle(f, () => expect(button(f, 'Close')).toBeTruthy());
		expect(api.pinOfferState).toHaveBeenCalledWith(ID);
		button(f, 'Open the server console').click();
		expect(open).toHaveBeenCalledWith(LINK.url, '_blank', 'noopener,noreferrer');
		const closed = vi.fn();
		f.componentInstance.closed.subscribe(closed);
		button(f, 'Close').click();
		expect(closed).toHaveBeenCalled();
	});

	it('on the console’s server, marks Save it in Infisical On the Mac only and says where to link it', async () => {
		api = apiOf(MODE({ mode: 'server', helper: false, fleetFromServer: false }));
		const f = draw(AgentLink, { environment: 'staging' });
		await settle(f, () => expect(said(f)).toContain('On the Mac only.'));
		expect(el(f).querySelector('button .chipg.m')?.textContent?.trim()).toBe('On the Mac only');
		expect(said(f)).toContain('/servers/saha-textile-staging/AGENT_KEY · never shown');
		expect(button(f, 'Show it once').disabled).toBe(false);
	});
});

describe('Pin this agent’s key on the console’s server (Q10-A2, A3)', () => {
	it('shows the key by its fingerprint and where its private half is, and pins it after the device check', async () => {
		const f = draw(AgentPin, { offerId: ID });
		await settle(f, () => expect(said(f)).toContain('A key was made for saha-textile-staging'));
		// Review R5 F4: where it was made and saved is what the Mac says, not proven here.
		expect([...el(f).querySelectorAll('.xkv dd')].map((d) => d.textContent?.trim())).toEqual([
			'saha-textile-staging · Staging',
			`MacBook Pro · ${new Date(OFFER.madeAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}, ${new Date(OFFER.madeAt).toTimeString().slice(0, 5)} · said by the Mac`,
			'ed25519 · SHA256:Qm3fV9x2…7Ka2 · the same on the Mac',
			'in Infisical /servers/saha-textile-staging/AGENT_KEY · said by the Mac · never here',
		]);
		expect(said(f)).not.toContain('already has an agent');
		expect(button(f, 'Pin the key · PIN').disabled).toBe(true);
		api.pinAgentKey.mockRejectedValueOnce(new Error('Wrong PIN or password.'));
		setPin(f, '000000');
		submit(f);
		await settle(f, () => expect(said(f)).toContain('Wrong PIN or password.'));
		const closed = vi.fn();
		f.componentInstance.closed.subscribe(closed);
		setPin(f, '135790');
		submit(f);
		await settle(f, () => expect(closed).toHaveBeenCalled());
		expect(api.pinAgentKey).toHaveBeenLastCalledWith(ID, '135790', 'p1', 'r1');
	});

	it('says plainly when pinning replaces a live agent’s key, and refuses an offer for another repository (R5 F4)', async () => {
		api.pinOffer.mockResolvedValueOnce({
			...OFFER,
			replaces: { enrolledAt: '2026-12-01T06:20:00.000Z', lastAt: '2026-12-07T06:19:00.000Z' },
		});
		const f = draw(AgentPin, { offerId: ID });
		await settle(f, () => expect(said(f)).toContain('saha-textile-staging already has an agent (last heard'));
		expect(said(f)).toContain('Pinning replaces its key: the key it runs with stops working at once.');
		api.pinOffer.mockResolvedValueOnce({
			...OFFER,
			repositoryId: 'r2',
			replaces: { enrolledAt: '2026-12-01T06:20:00.000Z', lastAt: null },
		});
		const g = draw(AgentPin, { offerId: ID });
		await settle(g, () =>
			expect(said(g)).toContain('This key was offered for p1/r2: open its link from that repository.'),
		);
		expect(said(g)).toContain('(last heard never)');
		setPin(g, '135790');
		expect(button(g, 'Pin the key · PIN').disabled).toBe(true);
		api.pinOffer.mockResolvedValueOnce({ ...OFFER, projectId: 'p2' });
		const h = draw(AgentPin, { offerId: ID });
		await settle(h, () => expect(said(h)).toContain('This key was offered for p2/r1'));
	});

	it('says Face ID on a phone with its passkey, and refuses', async () => {
		const f = draw(AgentPin, { offerId: ID }, true);
		await settle(f, () => expect(button(f, 'Pin the key · Face ID')).toBeTruthy());
		api.refusePinOffer.mockRejectedValueOnce(new Error('This key was pinned already.'));
		button(f, 'Refuse').click();
		await settle(f, () => expect(said(f)).toContain('This key was pinned already.'));
		const closed = vi.fn();
		f.componentInstance.closed.subscribe(closed);
		button(f, 'Refuse').click();
		await settle(f, () => expect(closed).toHaveBeenCalled());
		expect(api.refusePinOffer).toHaveBeenCalledWith(ID);
	});

	it('says so when the link has expired, and names the tools server Tools', async () => {
		api.pinOffer.mockRejectedValueOnce(new Error('This link has expired or was never made.'));
		const f = draw(AgentPin, { offerId: ID });
		await settle(f, () => expect(said(f)).toContain('This link has expired or was never made.'));
		const closed = vi.fn();
		f.componentInstance.closed.subscribe(closed);
		button(f, 'Close').click();
		expect(closed).toHaveBeenCalled();
		api.pinOffer.mockResolvedValueOnce({ ...OFFER, environment: 'tools', server: 'saha-textile-tools' });
		const tools = draw(AgentPin, { offerId: ID });
		await settle(tools, () => expect(said(tools)).toContain('saha-textile-tools · Tools'));
		api.pinOffer.mockResolvedValueOnce({ ...OFFER, environment: 'qa' });
		const qa = draw(AgentPin, { offerId: ID });
		await settle(qa, () => expect(said(qa)).toContain('saha-textile-staging · qa'));
	});
});

describe('Server agents', () => {
	it('lists the tools server to link once no agent sends for it', () => {
		const envs = REPO.environments as unknown as Environment[];
		expect(agentRows(undefined, envs).map((r) => [r.server, r.envLabel, r.pill])).toEqual([
			['saha-textile-staging', 'Staging', 'NOT LINKED'],
			['saha-textile-tools', 'Tools', 'NOT LINKED'],
		]);
		expect(agentRows(undefined, [envs[0] as Environment])).toEqual([]);
		const tools = {
			environment: 'tools',
			server: 'saha-textile-tools',
			enrolledAt: '2026-12-07T06:00:00Z',
			lastAt: null,
			silent: false,
			frame: null,
		};
		expect(agentRows({ agents: [tools], everyMs: 2000 } as never, envs).map((r) => r.server)).toEqual([
			'saha-textile-staging',
			'saha-textile-tools',
		]);
	});

	it('opens Pin this agent’s key from the Mac’s link', async () => {
		location.hash = `#pin=${ID}`;
		const f = draw(AgentsScreen, {});
		expect(location.hash).toBe('');
		await settle(f, () => expect(said(f)).toContain('Pin this agent’s key'));
		const c = f.componentInstance as unknown as { pinning: { (): string | null; set(v: null): void } };
		expect(c.pinning()).toBe(ID);
		c.pinning.set(null);
		f.detectChanges();
		expect(said(f)).not.toContain('Pin this agent’s key');
	});
});
