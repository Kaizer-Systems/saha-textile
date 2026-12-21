import { describe, expect, it } from 'vitest';

import {
	SCALER_CLOCK_AHEAD_MS,
	SCALER_PARTS,
	SCALER_STATE_FRESH_MS,
	SERVICE_OF_PART,
	agentScalerFields,
	agentScalerFieldsSchema,
	edgeUpstreamLineSchema,
	isScalerTimeFresh,
	scalerCopiesSchema,
	scalerRequestSchema,
	scalerResultSchema,
	scalerScaleRecordSchema,
	scalerSelfSchema,
	scalerStateSchema,
	scalerTrafficSchema,
	scalingRulesSchema,
	type ScalerState,
} from './scaler.js';

const part = (over: Partial<ScalerState['parts']['shop']> = {}) => ({
	mode: 'on' as const,
	min: 2,
	max: 3,
	running: 2,
	inTraffic: 2,
	p95Ms: { m1: 300, m2: 320, m15: 280 },
	errorsPct: 0,
	copyCpuPct: 12,
	lastDecision: null,
	coolDownUntil: null,
	...over,
});

const state = (): ScalerState =>
	scalerStateSchema.parse({
		at: '2026-12-16T10:00:00.000Z',
		server: { cpuPct: 20, cpuPressurePct: 3, memAvailableMb: 2048, edgeConnections: 12, queueWaiting: 0 },
		busy: false,
		parts: {
			shop: part(),
			api: part({ p95Ms: { m1: 90, m2: 100, m15: 95 } }),
			admin: part({ mode: 'off', min: 1, max: 1, running: 1, inTraffic: 1 }),
			worker: part({
				mode: 'off',
				min: 1,
				max: 1,
				running: 1,
				inTraffic: 1,
				p95Ms: { m1: null, m2: null, m15: null },
			}),
		},
		copies: [
			{
				name: 'saha-textile-storefront-1',
				part: 'shop',
				number: 1,
				check: { at: '2026-12-16T10:00:00.000Z', ok: true, ms: 4, detail: '200' },
				passes: 9,
				fails: 0,
				traffic: 'in',
				out: null,
				sharePct: 51,
				p95Ms: 640,
				errorsPct: 0.4,
				open: 2.5,
				openPeak: 9,
			},
			{
				name: 'saha-textile-storefront-2',
				part: 'shop',
				number: 2,
				check: null,
				passes: 0,
				fails: 3,
				traffic: 'out',
				out: {
					service: 'storefront',
					by: 'scaler',
					kind: 'failing',
					reason: '3 failed checks',
					since: '2026-12-16T09:59:00.000Z',
				},
				sharePct: null,
			},
		],
		alerts: [],
	});

describe('scaler contracts', () => {
	it('names every part and the service it runs as', () => {
		expect(SCALER_PARTS).toEqual(['shop', 'api', 'admin', 'worker']);
		expect(SERVICE_OF_PART.shop).toBe('storefront');
	});

	it('reads the host helper’s copies, the traffic and scale records, and the layout’s rules', () => {
		expect(
			scalerCopiesSchema.parse({
				at: '2026-12-16T10:00:00Z',
				busy: false,
				copies: [
					{
						service: 'api',
						number: 1,
						name: 'saha-textile-api-1',
						id: '0123456789ab',
						address: '172.30.0.7',
						cgroup: 'system.slice/docker-0123.scope',
						health: 'healthy',
						startedAt: '2026-12-16T09:00:00Z',
					},
				],
			}).copies[0]?.address,
		).toBe('172.30.0.7');
		expect(
			scalerTrafficSchema.safeParse({
				copies: { 'saha-textile-api-1': { service: 'api', by: 'scaler', kind: 'gone', reason: '', since: '' } },
			}).success,
		).toBe(false);
		expect(scalerScaleRecordSchema.parse({}).services).toEqual({});
		expect(
			scalingRulesSchema.safeParse({
				every: 30,
				parts: { shop: { mode: 'on', min: 2, max: 3, up: { p95Ms: 1000, forMin: 2 }, down: {} } },
				guards: {
					serverCpuPct: 85,
					cpuPressurePct: 40,
					idleCores: 1,
					spareMb: 300,
					queueHold: 100,
					queueAlert: 500,
					queueAlertForMin: 5,
				},
				timing: { afterUpMin: 5, afterDownMin: 15 },
				quiet: { from: '01:30', until: '06:30', zone: 'Asia/Kolkata', upOverP95Ms: 2000 },
				noChange: { from: '02:00', until: '03:30' },
				sale: { shopMin: 3, beforeMin: 30 },
				alerts: { atMaxForMin: 10 },
			}).success,
		).toBe(true);
	});

	it('takes a scale or a traffic request, and nothing else', () => {
		const base = { id: '01jf0000000000', at: '2026-12-16T10:00:00Z', why: 'shop p95 over its line' };
		expect(scalerRequestSchema.parse({ ...base, word: 'scale', part: 'shop', copies: 3 }).word).toBe('scale');
		expect(
			scalerRequestSchema.parse({ ...base, word: 'traffic', copy: 'saha-textile-api-2', direction: 'out' }).word,
		).toBe('traffic');
		expect(scalerRequestSchema.safeParse({ ...base, word: 'restart', part: 'shop' }).success).toBe(false);
		expect(scalerRequestSchema.safeParse({ ...base, word: 'scale', part: 'mongo', copies: 2 }).success).toBe(false);
		expect(scalerResultSchema.parse({ id: base.id, at: base.at, outcome: 'refused', detail: 'busy' }).outcome).toBe(
			'refused',
		);
		expect(
			edgeUpstreamLineSchema.parse({
				part: 'api',
				copy: '172.30.0.7:4000',
				seconds: '0.012',
				upstream_status: '200',
				status: 200,
			}).part,
		).toBe('api');
	});

	it('gives the agent its three fields from the state, or nothing without a scaler', () => {
		expect(agentScalerFields(null, 4)).toEqual({ scaler: null, upstreamP95Ms: null, cpuPressurePct: 4 });
		const fields = agentScalerFields(state(), null);
		expect(fields.upstreamP95Ms).toEqual({ shop: 320, api: 100, admin: 320, worker: null });
		expect(fields.cpuPressurePct).toBe(3);
		expect(fields.scaler?.out).toEqual([{ name: 'saha-textile-storefront-2', kind: 'failing', by: 'scaler' }]);
		expect(fields.scaler?.parts.shop).toEqual({ mode: 'on', running: 2, inTraffic: 2, lastDecision: null });
		expect(agentScalerFields(state(), 7).cpuPressurePct).toBe(7);
	});

	it('passes on each copy’s check, traffic, share and figures, and the jobs waiting, for the Copies tab', () => {
		const fields = agentScalerFields(state(), null);
		expect(fields.scaler?.copies).toEqual([
			{
				name: 'saha-textile-storefront-1',
				part: 'shop',
				number: 1,
				traffic: 'in',
				check: { at: '2026-12-16T10:00:00.000Z', ok: true, ms: 4, detail: '200' },
				passes: 9,
				fails: 0,
				sharePct: 51,
				p95Ms: 640,
				errorsPct: 0.4,
				open: 2.5,
				openPeak: 9,
				out: null,
			},
			{
				name: 'saha-textile-storefront-2',
				part: 'shop',
				number: 2,
				traffic: 'out',
				check: null,
				passes: 0,
				fails: 3,
				sharePct: null,
				out: { kind: 'failing', by: 'scaler', since: '2026-12-16T09:59:00.000Z', reason: '3 failed checks' },
			},
		]);
		expect(fields.scaler?.queueWaiting).toBe(0);
		// An older agent's short state (no copies, no queue) still reads.
		const older = { ...fields, scaler: { ...fields.scaler, copies: undefined, queueWaiting: undefined } };
		expect(agentScalerFieldsSchema.parse(older).scaler?.copies).toBeUndefined();
	});
});

describe('the servers’ health watchers (R3-E d)', () => {
	it('reads the host helper’s self, a rotation request, and the watchers’ matrix in the state and the agent’s fields', () => {
		expect(
			scalerSelfSchema.parse({ server: null, privateAddress: null, publicAddress: null, parts: [] }).server,
		).toBeNull();
		expect(
			scalerSelfSchema.safeParse({ server: 'Prod 1', privateAddress: null, publicAddress: null, parts: [] })
				.success,
		).toBe(false);
		const base = { id: '01jf0000000001', at: '2026-12-19T10:00:00Z', why: '2 watchers: unwell for 30 s' };
		expect(
			scalerRequestSchema.parse({
				...base,
				word: 'rotation',
				server: 'production-3',
				direction: 'out',
				address: '203.0.113.3',
				parts: ['shop'],
			}).word,
		).toBe('rotation');
		expect(
			scalerRequestSchema.safeParse({
				...base,
				word: 'rotation',
				server: 'production-3',
				direction: 'out',
				address: '203.0.113.3',
				parts: [],
			}).success,
		).toBe(false);
		const watchers = {
			at: '2026-12-19T10:00:00.000Z',
			self: 'production-1',
			servers: [
				{
					server: 'production-3',
					parts: ['shop'],
					rotation: 'out',
					verdict: 'unwell',
					note: 'taken out by production-1',
					views: {
						'production-1': {
							ok: false,
							since: '2026-12-19T09:59:20.000Z',
							detail: 'no connection',
							fresh: true,
						},
					},
				},
			],
		};
		const withWatchers = scalerStateSchema.parse({ ...state(), watchers });
		expect(agentScalerFields(withWatchers, null).scaler?.watchers).toEqual(watchers);
		expect(agentScalerFields(state(), null).scaler?.watchers).toBeNull();
	});
});

describe('a scaler’s time', () => {
	const NOW = Date.parse('2026-12-19T06:00:00.000Z');
	const at = (ms: number) => new Date(NOW + ms).toISOString();

	it('counts from 5 s ahead of the reader’s clock to 60 s behind it, and never an unreadable time', () => {
		expect(SCALER_CLOCK_AHEAD_MS).toBe(5_000);
		expect(SCALER_STATE_FRESH_MS).toBe(60_000);
		expect(isScalerTimeFresh(at(0), NOW)).toBe(true);
		expect(isScalerTimeFresh(at(SCALER_CLOCK_AHEAD_MS), NOW)).toBe(true);
		expect(isScalerTimeFresh(at(SCALER_CLOCK_AHEAD_MS + 1), NOW)).toBe(false);
		expect(isScalerTimeFresh(at(-SCALER_STATE_FRESH_MS), NOW)).toBe(true);
		expect(isScalerTimeFresh(at(-SCALER_STATE_FRESH_MS - 1), NOW)).toBe(false);
		expect(isScalerTimeFresh('2099-01-01T00:00:00.000Z', NOW)).toBe(false);
		expect(isScalerTimeFresh('garbage', NOW)).toBe(false);
		expect(isScalerTimeFresh('', NOW)).toBe(false);
	});
});
