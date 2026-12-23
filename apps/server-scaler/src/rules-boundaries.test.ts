import type { ScalingPart, ScalingRules } from '@saha-textile/release-console-contracts/scaler';
import { describe, expect, it } from 'vitest';

import { Sustained, decide, type DecisionInput } from './rules.js';

const MIN = 60_000;
/** 11:30 in India. */
const NOON = Date.parse('2026-12-16T06:00:00Z');

const shop: ScalingPart = {
	mode: 'on',
	min: 2,
	max: 3,
	up: { p95Ms: 1000, forMin: 2, errorsPct: 1, errorsForMin: 1 },
	down: { p95Ms: 400, serverCpuPct: 35, forMin: 15 },
};
const api: ScalingPart = {
	mode: 'on',
	min: 2,
	max: 3,
	up: { p95Ms: 700, copyCpuPct: 85, forMin: 2 },
	down: { p95Ms: 250, copyCpuPct: 30, forMin: 15 },
};
const rules: ScalingRules = {
	every: 30,
	parts: { shop, api },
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
};

const input = (over: Partial<DecisionInput> = {}): DecisionInput => ({
	part: 'shop',
	rules,
	settings: shop,
	running: 2,
	figures: { p95Ms: 300, errorsPct: 0, copyCpuPct: 10 },
	server: { cpuPct: 20, cpuPressurePct: 2, queueWaiting: 0 },
	last: null,
	busy: false,
	pending: false,
	saleNear: false,
	now: NOON,
	sustained: new Sustained(),
	...over,
});

describe('scale decisions at the boundaries', () => {
	it('cools down for exactly the minutes after a copy is added', () => {
		const last = { at: NOON - 5 * MIN, direction: 'up' as const };
		expect(decide(input({ running: 1, last, now: NOON - 1 })).reason).toContain('cooling down');
		expect(decide(input({ running: 1, last, now: NOON })).action).toBe('up');
	});

	it('cools down for exactly the minutes after a copy is removed', () => {
		const last = { at: NOON - 15 * MIN, direction: 'down' as const };
		expect(decide(input({ running: 1, last, now: NOON - 1 })).reason).toContain('copy removed');
		expect(decide(input({ running: 1, last, now: NOON })).action).toBe('up');
	});

	it('adds a copy at one point under the server CPU guard and refuses at the guard', () => {
		expect(decide(input({ running: 1, server: { cpuPct: 84, cpuPressurePct: 2, queueWaiting: 0 } })).action).toBe(
			'up',
		);
		const full = decide(input({ running: 1, server: { cpuPct: 85, cpuPressurePct: 2, queueWaiting: 0 } }));
		expect(full.action).toBe('none');
		expect(full.alerts.map((alert) => alert.kind)).toEqual(['server-full']);
	});

	it('adds a copy at one point under the pressure guard and refuses at the guard', () => {
		expect(decide(input({ running: 1, server: { cpuPct: 20, cpuPressurePct: 39, queueWaiting: 0 } })).action).toBe(
			'up',
		);
		expect(decide(input({ running: 1, server: { cpuPct: 20, cpuPressurePct: 40, queueWaiting: 0 } })).action).toBe(
			'none',
		);
	});

	it('never adds past the maximum, even with p95 held over its line', () => {
		const sustained = new Sustained();
		const hot = { p95Ms: 1500, errorsPct: 0, copyCpuPct: 10 };
		decide(input({ running: 3, figures: hot, sustained, now: NOON - 2 * MIN }));
		const decision = decide(input({ running: 3, figures: hot, sustained }));
		expect(decision.action).toBe('none');
		expect(decision.reason).toContain('at its maximum (3)');
	});

	it('adds one under the maximum once p95 held for the whole window, not a moment before', () => {
		const sustained = new Sustained();
		const hot = { p95Ms: 1001, errorsPct: 0, copyCpuPct: 10 };
		decide(input({ figures: hot, sustained, now: NOON - 2 * MIN }));
		expect(decide(input({ figures: hot, sustained, now: NOON - 1 })).action).toBe('none');
		expect(decide(input({ figures: hot, sustained })).action).toBe('up');
	});

	it('never removes a copy at the minimum, however calm', () => {
		const sustained = new Sustained();
		decide(input({ running: 2, sustained, now: NOON - 15 * MIN }));
		expect(decide(input({ running: 2, sustained })).reason).toBe('within its lines');
	});

	it('removes one above the minimum only after the whole calm window', () => {
		const sustained = new Sustained();
		decide(input({ running: 3, sustained, now: NOON - 15 * MIN }));
		expect(decide(input({ running: 3, sustained, now: NOON - 1 })).action).toBe('none');
		expect(decide(input({ running: 3, sustained })).action).toBe('down');
	});

	it('counts a queue at its hold line as calm and one job more as not', () => {
		const calmAt = (queueWaiting: number) => {
			const sustained = new Sustained();
			const server = { cpuPct: 20, cpuPressurePct: 2, queueWaiting };
			decide(input({ running: 3, server, sustained, now: NOON - 15 * MIN }));
			return decide(input({ running: 3, server, sustained })).action;
		};
		expect(calmAt(100)).toBe('down');
		expect(calmAt(101)).toBe('none');
	});

	it('raises only the shop to the sale minimum near a sale event', () => {
		expect(decide(input({ saleNear: true })).reason).toBe('a sale event is near');
		expect(decide(input({ part: 'api', settings: api, saleNear: true })).action).toBe('none');
	});
});
