import { OpsSaleEvents } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { OpsReader, edgeConnections } from './ops.js';

const TOKEN = 'a'.repeat(32);
/** A layout of one server: it has no name. */
const unnamed = async () => null;
const answer =
	(body: unknown, status = 200) =>
	async () =>
		new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });

describe('OpsReader', () => {
	const jobs = {
		at: 't',
		queues: [
			{ queue: 'media', waiting: 4, active: 1, delayed: 0, failed: 0, completed: 9 },
			{ queue: 'documents', waiting: 2, active: 0, delayed: 0, failed: 0, completed: 1 },
		],
	};

	it('reads the jobs waiting with its token', async () => {
		const asked: Array<{ url: string; init: RequestInit | undefined }> = [];
		const api: typeof fetch = async (url, init) => {
			asked.push({ url: String(url), init });
			return new Response(JSON.stringify(jobs));
		};
		expect(await new OpsReader('http://api:4000', TOKEN, api, unnamed).queueWaiting()).toBe(6);
		expect(asked[0]?.url).toBe('http://api:4000/ops/jobs');
		expect(asked[0]?.init?.headers).toEqual({ authorization: `Bearer ${TOKEN}` });
		// On a layout of several servers it names its own, so that the API counts its calls apart from the others'.
		expect(await new OpsReader('http://api:4000', TOKEN, api, async () => 'web-2').queueWaiting()).toBe(6);
		expect(asked[1]?.init?.headers).toEqual({ authorization: `Bearer ${TOKEN}`, 'x-ops-server': 'web-2' });
	});

	it('reads nothing without a token, an answer or a valid body', async () => {
		expect(await new OpsReader('http://api:4000', undefined, answer(jobs), unnamed).queueWaiting()).toBeNull();
		expect(await new OpsReader('http://api:4000', TOKEN, answer('down', 503), unnamed).queueWaiting()).toBeNull();
		expect(await new OpsReader('http://api:4000', TOKEN, answer({ at: 't' }), unnamed).queueWaiting()).toBeNull();
		const cut = async () => {
			throw new Error('no connection');
		};
		const failing = new OpsReader('http://api:4000', TOKEN, cut, unnamed);
		expect(await failing.queueWaiting()).toBeNull();
	});

	it('knows when a sale event is near or running, and none without the route', async () => {
		const now = Date.parse('2026-12-20T10:00:00Z');
		const events = (startsAt: string, endsAt: string | null) =>
			new OpsReader(
				'http://api:4000',
				TOKEN,
				answer({ at: 't', events: [{ id: 'e1', startsAt, endsAt }] }),
				unnamed,
			);
		expect(await events('2026-12-20T10:20:00Z', '2026-12-20T20:00:00Z').saleNear(now, 30)).toBe(true);
		expect(await events('2026-12-20T11:00:00Z', null).saleNear(now, 30)).toBe(false);
		expect(await events('2026-12-20T08:00:00Z', null).saleNear(now, 30)).toBe(true);
		expect(await events('2026-12-20T08:00:00Z', '2026-12-20T09:00:00Z').saleNear(now, 30)).toBe(false);
		expect(await new OpsReader('http://api:4000', TOKEN, answer('', 404), unnamed).saleNear(now, 30)).toBe(false);
	});

	it('reads the API’s own answer (OpsSaleEvents) as the API sends it', async () => {
		const now = Date.parse('2026-12-20T10:00:00Z');
		const sent = OpsSaleEvents.parse({
			at: '2026-12-20T10:00:00.000Z',
			events: [{ id: 'evt_1', startsAt: '2026-12-20T10:15:00.000Z', endsAt: '2026-12-20T22:00:00.000Z' }],
		});
		expect(await new OpsReader('http://api:4000', TOKEN, answer(sent), unnamed).saleNear(now, 30)).toBe(true);
		expect(
			await new OpsReader('http://api:4000', TOKEN, answer({ ...sent, events: [] }), unnamed).saleNear(now, 30),
		).toBe(false);
	});
});

describe('edgeConnections', () => {
	it('reads the edge’s open connections, or nothing', async () => {
		expect(
			await edgeConnections('http://edge/', answer('Active connections: 12 \nserver accepts handled requests\n')),
		).toBe(12);
		expect(await edgeConnections('http://edge/', answer('nothing'))).toBeNull();
		expect(
			await edgeConnections('http://edge/', async () => {
				throw new Error('down');
			}),
		).toBeNull();
	});
});
