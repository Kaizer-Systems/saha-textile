import { describe, expect, it } from 'vitest';

import {
	CLOUD_CONFIRM_HEADER,
	CLOUD_WAIT_MS,
	cloudChangePreviewSchema,
	cloudRequestSchema,
	pinOfferAnswerSchema,
	pinOfferNewSchema,
	pinOfferSchema,
	serverLinkSchema,
} from './index.js';

const KEY = 'MCowBQYDK2VwAyEA' + 'A'.repeat(43) + '=';

describe('a cloud change’s two steps', () => {
	it('waits five seconds, with its token in its own header', () => {
		expect(CLOUD_WAIT_MS).toBe(5000);
		expect(CLOUD_CONFIRM_HEADER).toBe('x-console-confirm');
	});

	it('takes only a change request to the console’s API, its body an object', () => {
		const req = cloudRequestSchema.parse({
			method: 'POST',
			path: '/api/projects/p/repos/r/products/dns/form/edit',
		});
		expect(req.body).toEqual({});
		expect(cloudRequestSchema.safeParse({ method: 'GET', path: '/api/x' }).success).toBe(false);
		expect(cloudRequestSchema.safeParse({ method: 'PUT', path: '/elsewhere' }).success).toBe(false);
		expect(cloudRequestSchema.safeParse({ method: 'PUT', path: '/api/a?b=c' }).success).toBe(false);
	});

	it('answers nothing to wait for, or what changes with a token', () => {
		expect(cloudChangePreviewSchema.parse({ applies: false })).toEqual({ applies: false });
		const told = cloudChangePreviewSchema.parse({
			applies: true,
			token: 'a'.repeat(64),
			waitMs: 5000,
			rows: [{ label: 'Proxy', now: { text: 'proxied', chip: 'a' }, after: { text: 'DNS only' } }],
			where: 'Cloudflare',
			means: 'it shows',
			askedFrom: 'MacBook Pro · console.sahatextile.com',
		});
		expect(told.applies && told.rows[0]?.after.chip).toBeNull();
		// A phone's shorter rows, where the change has them; none draws the rows there too.
		expect(told.applies && told.phoneRows).toBeNull();
		const short = cloudChangePreviewSchema.parse({
			...told,
			phoneRows: [{ label: 'this copy', now: { text: 'in', chip: 'g' }, after: { text: 'out', chip: 'a' } }],
		});
		expect(short.applies && short.phoneRows?.[0]?.label).toBe('this copy');
		expect(cloudChangePreviewSchema.safeParse({ ...told, token: 'short' }).success).toBe(false);
	});
});

describe('an agent’s key pinned on the console’s server', () => {
	it('carries an Ed25519 public half only', () => {
		const offer = {
			projectId: 'saha-textile',
			repositoryId: 'saha-textile',
			environment: 'staging',
			server: 'saha-textile-staging',
			publicKey: KEY,
			madeOn: 'Mac',
			savedIn: '/s',
		};
		expect(pinOfferNewSchema.parse(offer).publicKey).toBe(KEY);
		expect(
			pinOfferNewSchema.safeParse({ ...offer, publicKey: 'MC4CAQAwBQYDK2VwBCIEI' + 'A'.repeat(43) }).success,
		).toBe(false);
		expect(pinOfferNewSchema.safeParse({ ...offer, server: 'Bad Name' }).success).toBe(false);
		// Bound to a project and repository (review R5 F4).
		expect(pinOfferNewSchema.safeParse({ ...offer, projectId: undefined }).success).toBe(false);
		expect(pinOfferNewSchema.safeParse({ ...offer, repositoryId: '../x' }).success).toBe(false);
		expect(pinOfferAnswerSchema.safeParse({ pin: '482913' }).success).toBe(false);
		expect(pinOfferAnswerSchema.parse({ pin: '482913', projectId: 'a', repositoryId: 'b' }).repositoryId).toBe('b');
	});

	it('shows the offer by its fingerprint, and links to it by a 48-character id', () => {
		const id = 'b'.repeat(48);
		expect(
			pinOfferSchema.parse({
				id,
				projectId: 'saha-textile',
				repositoryId: 'saha-textile',
				environment: 'tools',
				server: 'saha-textile-tools',
				fingerprint: 'SHA256:x',
				madeOn: 'MacBook Pro',
				madeAt: '2026-12-07T06:20:00.000Z',
				savedIn: '/servers/saha-textile-tools/AGENT_KEY',
				state: 'waiting',
				expiresAt: '2026-12-07T06:35:00.000Z',
				replaces: { enrolledAt: '2026-12-01T06:20:00.000Z', lastAt: null },
			}).state,
		).toBe('waiting');
		const link = {
			environment: 'staging',
			server: 'saha-textile-staging',
			savedIn: '/servers/saha-textile-staging/AGENT_KEY',
			fingerprint: 'SHA256:x',
			offer: id,
			url: `https://console.sahatextile.com/p/a/r/b/agents#pin=${id}`,
			host: 'console.sahatextile.com',
		};
		expect(serverLinkSchema.parse(link).offer).toBe(id);
		expect(serverLinkSchema.safeParse({ ...link, offer: 'x' }).success).toBe(false);
	});
});
