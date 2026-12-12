import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { NotFoundException } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AgentPinController } from './agent-pin.controller.js';
import { AgentRegistry } from './agent-registry.js';
import { agentKeyPlace } from './key-place.js';
import { OFFERS_WAITING, OFFER_MINUTES, PinOffers, keyFingerprint } from './pin-offers.js';
import { readServerEnv } from '../server-mode/server-env.js';
import { ConsoleStore } from '../store/console-store.js';

/**
 * Linking an agent while the Mac reads Fleet from the console on its server (round 7 Dec, Q10 A): the key made and
 * saved on the Mac, only its public half offered, pinned on the server after the device check. Nothing leaves here.
 */

const publicKey = () =>
	generateKeyPairSync('ed25519').publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
const offer = (over: Record<string, unknown> = {}) => ({
	projectId: 'saha-textile',
	repositoryId: 'saha-textile',
	environment: 'staging',
	server: 'saha-textile-staging',
	publicKey: publicKey(),
	madeOn: 'MacBook Pro',
	savedIn: '/servers/saha-textile-staging/AGENT_KEY',
	...over,
});

/** The server console's own projects: one repository with staging (review R5 F4 binds an offer to it). */
const projects = {
	repository: (p: string, r: string) => {
		if (p !== 'saha-textile' || r !== 'saha-textile') throw new NotFoundException(`No repository ${p}/${r}.`);
		return { repo: { name: 'saha-textile', environments: [{ name: 'staging' }] } };
	},
};
let store: ConsoleStore;
let registry: AgentRegistry;
beforeEach(() => {
	process.env['CONSOLE_DATA_DIR'] = mkdtempSync(join(tmpdir(), 'release-console-pin-'));
	store = new ConsoleStore();
	registry = new AgentRegistry(store);
});
afterEach(() => {
	delete process.env['CONSOLE_DATA_DIR'];
	vi.restoreAllMocks();
});

describe('a key’s fingerprint', () => {
	it('reads as OpenSSH prints an Ed25519 key, the same on the Mac and on the server', () => {
		// The all-zero key's well-known OpenSSH fingerprint.
		const zero = Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.alloc(32)]).toString(
			'base64',
		);
		expect(keyFingerprint(zero)).toMatch(/^SHA256:[A-Za-z0-9+/]{43}$/);
		const k = publicKey();
		expect(keyFingerprint(k)).toBe(keyFingerprint(k));
		expect(keyFingerprint(k)).not.toBe(keyFingerprint(zero));
	});
});

describe('offers waiting to be pinned', () => {
	it('show the fingerprint, never the key, and pin once after the check', () => {
		const offers = new PinOffers(registry, store, projects as never);
		const o = offer();
		const made = offers.make(o, Date.parse('2026-12-07T06:20:00Z'));
		expect(made.id).toMatch(/^[a-f0-9]{48}$/);
		expect(made.fingerprint).toBe(keyFingerprint(o.publicKey));
		const at = Date.parse('2026-12-07T06:21:00Z');
		const view = offers.view(made.id, at);
		expect(view).toEqual({
			id: made.id,
			projectId: 'saha-textile',
			repositoryId: 'saha-textile',
			environment: 'staging',
			server: 'saha-textile-staging',
			fingerprint: made.fingerprint,
			madeOn: 'MacBook Pro',
			madeAt: '2026-12-07T06:20:00.000Z',
			savedIn: '/servers/saha-textile-staging/AGENT_KEY',
			state: 'waiting',
			expiresAt: '2026-12-07T06:35:00.000Z',
			replaces: null,
		});
		expect(JSON.stringify(view)).not.toContain(o.publicKey);
		expect(offers.state(made.id, at)).toBe('waiting');
		expect(offers.pin(made.id, at).state).toBe('pinned');
		expect(registry.view('staging').agents[0]).toMatchObject({ server: 'saha-textile-staging' });
		expect(offers.state(made.id, at)).toBe('pinned');
		expect(() => offers.pin(made.id, at)).toThrow(expect.objectContaining({ status: 409 }));
		expect(store.auditEntries(null, 5).map((e) => e.action)).toEqual(['agent-enrolled', 'agent-key-offered']);
		// Review R5 F4: a new key for a server that has an agent says plainly that it replaces that agent's key.
		const again = offers.make(offer(), at);
		expect(offers.view(again.id, at).replaces).toEqual({ enrolledAt: '2026-12-07T06:21:00.000Z', lastAt: null });
	});

	it('are bound to a repository of this console and one of its environments, or the tools servers (R5 F4)', () => {
		const offers = new PinOffers(registry, store, projects as never);
		expect(() => offers.make(offer({ environment: 'production' }))).toThrow(
			expect.objectContaining({ status: 400, message: 'saha-textile has no environment production.' }),
		);
		expect(() => offers.make(offer({ repositoryId: 'other' }))).toThrow(expect.objectContaining({ status: 404 }));
		expect(offers.make(offer({ environment: 'tools', server: 'saha-textile-tools' })).id).toMatch(/^[a-f0-9]{48}$/);
	});

	it('can be refused, and end after 15 minutes (a pinned or refused one is read for 30)', () => {
		const offers = new PinOffers(registry, store, projects as never);
		const t0 = Date.now();
		const a = offers.make(offer(), t0);
		const b = offers.make(offer(), t0);
		offers.refuse(a.id, t0);
		expect(offers.state(a.id, t0)).toBe('refused');
		expect(() => offers.refuse(a.id, t0)).toThrow(expect.objectContaining({ status: 409 }));
		const late = t0 + OFFER_MINUTES * 60_000 + 1;
		expect(offers.state(b.id, late)).toBe('gone');
		expect(offers.state(a.id, late)).toBe('refused');
		expect(() => offers.view(b.id, late)).toThrow(expect.objectContaining({ status: 404 }));
		expect(offers.state(a.id, t0 + 2 * OFFER_MINUTES * 60_000 + 1)).toBe('gone');
	});

	it('keep at most 20 waiting: a new one ends the oldest, so a flood never blocks linking (R5 F4)', () => {
		const offers = new PinOffers(registry, store, projects as never);
		const t0 = Date.now();
		const first = offers.make(offer(), t0);
		const kept = offers.make(offer(), t0);
		offers.refuse(kept.id, t0);
		for (let i = 1; i < OFFERS_WAITING; i++) offers.make(offer(), t0);
		expect(offers.state(first.id, t0)).toBe('waiting');
		const newest = offers.make(offer(), t0);
		expect(offers.state(newest.id, t0)).toBe('waiting');
		expect(offers.state(first.id, t0)).toBe('gone');
		// A refused one is not waiting, so it is not ended by a newer one.
		expect(offers.state(kept.id, t0)).toBe('refused');
		expect(store.auditEntries(null, 2)[1]).toMatchObject({
			action: 'agent-key-offer-ended',
			detail: expect.stringMatching(/^staging\/saha-textile-staging · SHA256:\S+ · ended by a newer offer$/),
		});
	});
});

describe('where an agent’s key is saved', () => {
	const repo = {
		name: 'saha-textile',
		environments: [
			{ name: 'staging', secretsId: 'inf', secretsPath: 'saha-textile-staging/staging' },
			{ name: 'local', secretsId: null, secretsPath: '' },
		],
		secrets: [{ id: 'inf', vendor: 'infisical' }],
	};
	it('is the environment’s own place, or the tools project for the tools server', () => {
		expect(agentKeyPlace(repo as never, 'tools')).toEqual({ project: 'saha-textile-tools', environment: 'prod' });
		expect(agentKeyPlace(repo as never, 'staging')).toEqual({
			project: 'saha-textile-staging',
			environment: 'staging',
			folder: '/',
		});
		expect(() => agentKeyPlace(repo as never, 'local')).toThrow(expect.objectContaining({ status: 409 }));
	});
});

const FLEET = {
	CONSOLE_FLEET_URL: 'https://console.example.test',
	CONSOLE_FLEET_ACCESS_ID: 'example-id.access',
	CONSOLE_FLEET_ACCESS_SECRET: 'example-secret',
};
/** The key the Mac helper makes in these tests, and its fingerprint as the Mac reads it. */
const MADE = publicKey();
function controller(over: { remote?: boolean; device?: string | null; offerPin?: () => Promise<unknown> } = {}) {
	const offers = new PinOffers(registry, store, projects as never);
	const lock = {
		confirm: vi.fn((_s: unknown, pin: string) => {
			if (pin !== '135790') throw Object.assign(new Error('Wrong PIN or password.'), { status: 403 });
		}),
		deviceOf: vi.fn(() => (over.device === undefined ? 'mac-1' : over.device)),
	};
	const runner = { call: vi.fn(async () => ({ publicKey: MADE, folder: '/servers/saha-textile-staging' })) };
	const repo = {
		name: 'saha-textile',
		environments: [{ name: 'staging', secretsId: 'inf', secretsPath: 'saha-textile-staging/staging' }],
		secrets: [{ id: 'inf', vendor: 'infisical' }],
	};
	const macProjects = { repository: vi.fn(() => ({ repo })) };
	const remote = {
		enabled: () => over.remote ?? false,
		offerPin: vi.fn(async (_offer: unknown) =>
			over.offerPin ? over.offerPin() : { id: 'c'.repeat(48), fingerprint: keyFingerprint(MADE), expiresAt: 'x' },
		),
		offerState: vi.fn(async () => ({ state: 'pinned' })),
	};
	const devices = { get: (id: string) => (id === 'mac-1' ? { name: 'MacBook Pro' } : null) };
	const settings = readServerEnv(over.remote ? FLEET : {});
	const c = new AgentPinController(
		offers,
		lock as never,
		store,
		runner as never,
		macProjects as never,
		remote as never,
		devices as never,
		settings,
	);
	return { c, offers, lock, runner, remote };
}
const req = { headers: { 'x-console-session': 's1' } };
const link = {
	environment: 'staging',
	server: 'saha-textile-staging',
	pin: '135790',
	projectId: 'saha-textile',
	repositoryId: 'saha-textile',
};

describe('the server console’s side', () => {
	it('takes an offer, shows it, and pins it after the device check only', async () => {
		const { c, lock } = controller();
		const made = c.offer(offer());
		expect(c.view(made.id).state).toBe('waiting');
		expect(await c.state(made.id)).toEqual({ state: 'waiting' });
		const page = { projectId: 'saha-textile', repositoryId: 'saha-textile' };
		// Review R5 F4: pinned only from the page of the repository it was offered for, before any PIN try.
		expect(() => c.pin(req, made.id, { pin: '135790', projectId: 'saha-textile', repositoryId: 'other' })).toThrow(
			expect.objectContaining({
				status: 409,
				message: 'This key was offered for saha-textile/saha-textile: open its link from that repository.',
			}),
		);
		expect(() => c.pin(req, made.id, { pin: '135790', projectId: 'other', repositoryId: 'saha-textile' })).toThrow(
			expect.objectContaining({ status: 409 }),
		);
		expect(() => c.pin(req, made.id, { pin: '135790' })).toThrow(expect.objectContaining({ status: 400 }));
		expect(lock.confirm).not.toHaveBeenCalled();
		expect(() => c.pin(req, made.id, { pin: '000000', ...page })).toThrow('Wrong PIN or password.');
		expect(c.pin(req, made.id, { pin: '135790', ...page }).state).toBe('pinned');
		expect(lock.confirm).toHaveBeenLastCalledWith('s1', '135790', "pin saha-textile-staging's agent key");
		expect(() => c.pin(req, 'd'.repeat(48), { pin: '135790', ...page })).toThrow(
			expect.objectContaining({ status: 404 }),
		);
		expect(lock.confirm).toHaveBeenCalledTimes(2);
		expect(() => c.offer({ ...offer(), publicKey: 'not-a-key' })).toThrow(expect.objectContaining({ status: 400 }));
		const other = c.offer(offer());
		expect(c.refuse(other.id)).toEqual({ refused: true });
	});
});

describe('the Mac that reads Fleet from the server', () => {
	it('makes and saves the key here, offers only its public half there, and answers the link to pin it', async () => {
		const { c, runner, remote, lock } = controller({ remote: true });
		const answer = await c.linkForServer(req, link);
		expect(lock.confirm).toHaveBeenCalledWith('s1', '135790', 'link a server agent');
		expect(runner.call).toHaveBeenCalledWith(
			'POST',
			'/agent-key',
			{
				place: { project: 'saha-textile-staging', environment: 'staging', folder: '/' },
				server: 'saha-textile-staging',
			},
			190_000,
		);
		const sent = remote.offerPin.mock.calls[0]?.[0] as Record<string, unknown>;
		expect(Object.keys(sent).sort()).toEqual([
			'environment',
			'madeOn',
			'projectId',
			'publicKey',
			'repositoryId',
			'savedIn',
			'server',
		]);
		expect(sent['publicKey']).toBe(MADE);
		expect(sent['madeOn']).toBe('MacBook Pro');
		expect(answer).toEqual({
			environment: 'staging',
			server: 'saha-textile-staging',
			savedIn: '/servers/saha-textile-staging/AGENT_KEY',
			fingerprint: keyFingerprint(MADE),
			offer: 'c'.repeat(48),
			url: `https://console.example.test/p/saha-textile/r/saha-textile/agents#pin=${'c'.repeat(48)}`,
			host: 'console.example.test',
		});
		expect(new URL(answer.url).search).toBe('');
		expect(await c.state('c'.repeat(48))).toEqual({ state: 'pinned' });
		expect(() => c.offer(offer())).toThrow(expect.objectContaining({ status: 409 }));
		expect(store.auditEntries(null, 1)[0]?.detail).toBe(
			'staging/saha-textile-staging · saved in Infisical /servers/saha-textile-staging/AGENT_KEY · offered to console.example.test for pinning',
		);
	});

	it('says so when the server console does not take the key, and names a device it does not know as the Mac', async () => {
		const { c, remote } = controller({
			remote: true,
			device: null,
			offerPin: async () => Promise.reject(new Error('The server console is not answering.')),
		});
		await expect(c.linkForServer(req, link)).rejects.toMatchObject({
			status: 502,
			message:
				'The key is saved in Infisical /servers/saha-textile-staging/AGENT_KEY, but console.example.test did not take its public half (The server console is not answering.). Link the server again.',
		});
		expect((remote.offerPin.mock.calls[0]?.[0] as { madeOn: string }).madeOn).toBe('the Mac');
	});

	it('reads the fingerprint itself, and refuses an answer for another key (review R5 F4)', async () => {
		const { c } = controller({
			remote: true,
			offerPin: async () => ({ id: 'c'.repeat(48), fingerprint: 'SHA256:abc', expiresAt: 'x' }),
		});
		await expect(c.linkForServer(req, link)).rejects.toMatchObject({
			status: 502,
			message: `console.example.test answered the fingerprint SHA256:abc, but the key made here is ${keyFingerprint(MADE)}. Do not pin it: refuse it there and link the server again.`,
		});
		expect(store.auditEntries(null, 1)[0]?.detail).toBe(
			'staging/saha-textile-staging · saved in /servers/saha-textile-staging/AGENT_KEY · console.example.test answered another fingerprint',
		);
	});

	it('is refused where Fleet is read on this computer, and without its project', async () => {
		await expect(controller().c.linkForServer(req, link)).rejects.toMatchObject({ status: 409 });
		const { c } = controller({ remote: true });
		await expect(c.linkForServer(req, { ...link, projectId: undefined })).rejects.toMatchObject({ status: 400 });
	});
});
