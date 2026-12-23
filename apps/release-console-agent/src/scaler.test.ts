import { generateKeyPairSync } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { Agent, type AgentIo } from './agent.js';
import { SCALER_CLOCK_AHEAD_MS, SCALER_STATE_FRESH_MS, cpuPressureOf, scalerFields } from './scaler.js';
import { signer } from './sign.js';

const NOW = Date.parse('2026-12-16T10:00:00.000Z');
const part = (p95: number | null) => ({
	mode: 'on',
	min: 2,
	max: 3,
	running: 2,
	inTraffic: 2,
	p95Ms: { m1: p95, m2: p95, m15: p95 },
	errorsPct: 0,
	copyCpuPct: 10,
	lastDecision: { at: '2026-12-16T09:59:30.000Z', action: 'none', reason: 'within its lines', asked: false },
	coolDownUntil: null,
});
const state = (at: string) =>
	JSON.stringify({
		at,
		server: { cpuPct: 20, cpuPressurePct: 3, memAvailableMb: 2048, edgeConnections: 5, queueWaiting: 0 },
		busy: false,
		parts: { shop: part(320), api: part(110), admin: part(null), worker: part(null) },
		copies: [],
		alerts: [],
	});
const reader = (files: Record<string, string>) => async (path: string) => {
	const text = files[path];
	if (text === undefined) throw new Error('missing');
	return text;
};

describe('the scaler’s three fields', () => {
	it('reads the CPU pressure', () => {
		expect(cpuPressureOf('some avg10=4.20 avg60=1.00 avg300=0.50 total=9\n')).toBe(4.2);
		expect(cpuPressureOf('')).toBeNull();
	});

	it('passes on the scaler’s state in short, its p95 per part and the CPU pressure', async () => {
		const fields = await scalerFields(
			reader({
				'/s/state.json': state('2026-12-16T09:59:55.000Z'),
				'/p/pressure/cpu': 'some avg10=4.20 avg60=1 avg300=1 total=1\n',
			}),
			{ scalerDir: '/s', hostProc: '/p' },
			NOW,
		);
		expect(fields.upstreamP95Ms).toEqual({ shop: 320, api: 110, admin: null, worker: null });
		expect(fields.cpuPressurePct).toBe(4.2);
		expect(fields.scaler?.parts.shop).toMatchObject({ mode: 'on', running: 2 });
	});

	it('passes on each copy’s check, traffic and share, and the jobs waiting (the Copies tab)', async () => {
		const withCopies = JSON.parse(state('2026-12-16T09:59:55.000Z')) as Record<string, unknown>;
		withCopies['server'] = { ...(withCopies['server'] as object), queueWaiting: 12 };
		withCopies['copies'] = [
			{
				name: 'saha-textile-api-2',
				part: 'api',
				number: 2,
				check: { at: '2026-12-16T09:59:55.000Z', ok: true, ms: 3, detail: '200' },
				passes: 5,
				fails: 0,
				traffic: 'out',
				out: {
					service: 'api',
					by: 'owner',
					kind: 'held',
					reason: 'by hand',
					since: '2026-12-16T09:40:00.000Z',
				},
				sharePct: 0,
			},
		];
		const fields = await scalerFields(
			reader({ '/s/state.json': JSON.stringify(withCopies) }),
			{ scalerDir: '/s', hostProc: '/p' },
			NOW,
		);
		expect(fields.scaler?.copies).toEqual([
			{
				name: 'saha-textile-api-2',
				part: 'api',
				number: 2,
				traffic: 'out',
				check: { at: '2026-12-16T09:59:55.000Z', ok: true, ms: 3, detail: '200' },
				passes: 5,
				fails: 0,
				sharePct: 0,
				out: { kind: 'held', by: 'owner', since: '2026-12-16T09:40:00.000Z', reason: 'by hand' },
			},
		]);
		expect(fields.scaler?.queueWaiting).toBe(12);
		expect(fields.scaler?.out).toEqual([{ name: 'saha-textile-api-2', kind: 'held', by: 'owner' }]);
	});

	it('passes on nothing from a scaler that is not there, stopped writing, or wrote half a file', async () => {
		const empty = { scaler: null, upstreamP95Ms: null, cpuPressurePct: null };
		expect(await scalerFields(reader({}), { scalerDir: undefined, hostProc: '/p' }, NOW)).toEqual(empty);
		expect(await scalerFields(reader({}), { scalerDir: '/s', hostProc: '/p' }, NOW)).toEqual(empty);
		expect(
			await scalerFields(reader({ '/s/state.json': '{"at":' }), { scalerDir: '/s', hostProc: '/p' }, NOW),
		).toEqual(empty);
		const old = new Date(NOW - SCALER_STATE_FRESH_MS - 1).toISOString();
		expect(
			await scalerFields(reader({ '/s/state.json': state(old) }), { scalerDir: '/s', hostProc: '/p' }, NOW),
		).toEqual(empty);
	});

	it('counts a state from 5 s ahead of the agent’s clock to 60 s old, and never one dated further ahead or unreadable', async () => {
		const fieldsAt = async (at: string) =>
			(await scalerFields(reader({ '/s/state.json': state(at) }), { scalerDir: '/s', hostProc: '/p' }, NOW))
				.scaler;
		const offset = (ms: number) => new Date(NOW + ms).toISOString();
		expect(await fieldsAt(offset(SCALER_CLOCK_AHEAD_MS))).not.toBeNull();
		expect(await fieldsAt(offset(SCALER_CLOCK_AHEAD_MS + 1))).toBeNull();
		expect(await fieldsAt(offset(-SCALER_STATE_FRESH_MS))).not.toBeNull();
		expect(await fieldsAt(offset(-SCALER_STATE_FRESH_MS - 1))).toBeNull();
		// A server with a wrong clock, or a file left with a far-future time, never counts as a live scaler.
		expect(await fieldsAt('2099-01-01T00:00:00.000Z')).toBeNull();
		expect(await fieldsAt('garbage')).toBeNull();
	});

	it('travels in the signed frame beside the console’s own fields', async () => {
		const key = generateKeyPairSync('ed25519')
			.privateKey.export({ format: 'der', type: 'pkcs8' })
			.toString('base64');
		const io: AgentIo = {
			readFile: reader({ '/s/state.json': state('2026-12-16T09:59:55.000Z') }),
			disk: async () => null,
			docker: async () => [],
			dockerLogs: async () => 0,
			now: () => NOW,
		};
		const agent = new Agent(
			{ server: 'app-1', environment: 'staging', hostProc: '/p', cgroupRoot: '/cg', scalerDir: '/s' },
			io,
			signer(key),
		);
		const frame = JSON.parse((await agent.next()).live.envelope.frame);
		expect(frame).toMatchObject({
			server: 'app-1',
			upstreamP95Ms: { shop: 320 },
			cpuPressurePct: 3,
			scaler: { busy: false },
		});
	});
});
