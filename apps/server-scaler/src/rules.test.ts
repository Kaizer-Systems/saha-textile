import type { ScalingPart, ScalingRules } from '@saha-textile/release-console-contracts/scaler';
import { describe, expect, it } from 'vitest';

import { Sustained, decide, type DecisionInput } from './rules.js';

const MIN = 60_000;
/** 11:30 in India. */
const NOON = Date.parse('2026-12-16T06:00:00Z');
/** 02:30 in India: no change. */
const NIGHT = Date.parse('2026-12-16T21:00:00Z');
/** 04:00 in India: quiet hours. */
const QUIET = Date.parse('2026-12-16T22:30:00Z');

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

/** The same input decided at each minute from `from` for `minutes` minutes; the last decision. */
const over = (base: DecisionInput, minutes: number, from = NOON) => {
	let last = decide({ ...base, now: from });
	for (let m = 1; m <= minutes; m++) last = decide({ ...base, now: from + m * MIN });
	return last;
};

describe('Sustained', () => {
	it('says how long a line has held without a break, -1 when it does not hold', () => {
		const held = new Sustained();
		expect(held.hold('p95', true, 1000)).toBe(0);
		expect(held.hold('p95', true, 4000)).toBe(3000);
		expect(held.hold('p95', false, 5000)).toBe(-1);
		expect(held.hold('p95', true, 6000)).toBe(0);
	});
});

describe('decide', () => {
	it('stays within its lines when nothing is crossed', () => {
		expect(decide(input())).toEqual({ action: 'none', reason: 'within its lines', alerts: [] });
	});

	it('does nothing for a part that is off, in the no-change window, while busy or waiting', () => {
		expect(decide(input({ settings: { ...shop, mode: 'off' }, running: 1 })).reason).toBe('off');
		expect(decide(input({ now: NIGHT, running: 1 })).reason).toBe('no change between 02:00 and 03:30');
		expect(decide(input({ busy: true, running: 1 })).reason).toMatch(/^the server is busy/);
		expect(decide(input({ pending: true, running: 1 })).reason).toBe('waiting for the last change');
	});

	it('cools down after a change, longer after removing a copy', () => {
		expect(decide(input({ running: 1, last: { at: NOON - 4 * MIN, direction: 'up' } })).reason).toBe(
			'cooling down after the last copy added',
		);
		expect(decide(input({ running: 1, last: { at: NOON - 6 * MIN, direction: 'up' } })).action).toBe('up');
		expect(decide(input({ running: 1, last: { at: NOON - 14 * MIN, direction: 'down' } })).reason).toBe(
			'cooling down after the last copy removed',
		);
		expect(decide(input({ running: 1, last: { at: NOON - 16 * MIN, direction: 'down' } })).action).toBe('up');
	});

	it('adds a copy below the minimum, and raises the shop’s minimum near a sale event', () => {
		expect(decide(input({ running: 1 }))).toMatchObject({ action: 'up', reason: 'below its minimum' });
		expect(decide(input({ saleNear: true }))).toMatchObject({ action: 'up', reason: 'a sale event is near' });
		expect(decide(input({ saleNear: true, running: 3 })).action).toBe('none');
		expect(decide(input({ part: 'api', settings: api, saleNear: true })).reason).toBe('within its lines');
		expect(decide(input({ saleNear: true, settings: { ...shop, min: 3 }, running: 2 })).reason).toBe(
			'below its minimum',
		);
	});

	it('refuses a copy when the server has no room, and says so', () => {
		const full = decide(input({ running: 1, server: { cpuPct: 90, cpuPressurePct: null, queueWaiting: 0 } }));
		expect(full).toMatchObject({
			action: 'none',
			reason: 'no room for another copy: server CPU 90 %, pressure ? %',
		});
		expect(full.alerts).toEqual([
			{ level: 'warning', kind: 'server-full', text: 'server full: resize it or add a server' },
		]);
		expect(
			decide(input({ running: 1, server: { cpuPct: null, cpuPressurePct: 45, queueWaiting: 0 } })).reason,
		).toBe('no room for another copy: server CPU ? %, pressure 45 %');
	});

	it('adds a copy only once a line has held for its whole window, up to the maximum', () => {
		const slow = input({ figures: { p95Ms: 1240, errorsPct: 0, copyCpuPct: 10 } });
		expect(decide(slow).reason).toBe('within its lines');
		expect(over(slow, 2)).toMatchObject({ action: 'up', reason: 'p95 1,240 ms over 1,000 for 2 min' });
		const atMax = input({ running: 3, figures: { p95Ms: 1240, errorsPct: 0, copyCpuPct: 10 } });
		expect(over(atMax, 2)).toMatchObject({
			action: 'none',
			reason: 'at its maximum (3): p95 1,240 ms over 1,000 for 2 min',
		});
	});

	it('warns when a part sits at its maximum, still over its line, for the alert window', () => {
		const atMax = input({ running: 3, figures: { p95Ms: 1240, errorsPct: 0, copyCpuPct: 10 } });
		// The line holds from minute 2 (its own window), then 10 minutes at the maximum.
		expect(over(atMax, 11).alerts).toEqual([]);
		expect(over(atMax, 12).alerts).toEqual([
			{ level: 'warning', kind: 'at-max', text: 'shop at its maximum (3) for 10 min, still over its line' },
		]);
	});

	it('adds an API copy when its copies use most of a core, and a shop copy on server errors', () => {
		const busyApi = input({ part: 'api', settings: api, figures: { p95Ms: 100, errorsPct: 0, copyCpuPct: 92 } });
		expect(over(busyApi, 2)).toMatchObject({
			action: 'up',
			reason: 'copies at 92 % of a core, over 85 % for 2 min',
		});
		const errors = input({ figures: { p95Ms: 300, errorsPct: 2.5, copyCpuPct: 10 } });
		expect(over(errors, 1)).toMatchObject({ action: 'up', reason: 'server errors at 2.5 %, over 1 % for 1 min' });
		const noWindow = input({
			settings: { ...shop, up: { errorsPct: 1 } },
			figures: { p95Ms: 300, errorsPct: 3, copyCpuPct: 10 },
		});
		expect(decide(noWindow)).toMatchObject({ action: 'up' });
	});

	it('removes a copy once calm for the whole down window, never under the minimum', () => {
		const calm = input({ running: 3, figures: { p95Ms: 200, errorsPct: 0, copyCpuPct: 5 } });
		expect(over(calm, 14).action).toBe('none');
		expect(over(calm, 15)).toMatchObject({ action: 'down', reason: 'calm for 15 min' });
		expect(over(input({ figures: { p95Ms: null, errorsPct: null, copyCpuPct: null } }), 15).action).toBe('none');
		const queued = input({ running: 3, server: { cpuPct: 10, cpuPressurePct: 1, queueWaiting: 101 } });
		expect(over(queued, 15).action).toBe('none');
		const noWindow = input({ running: 3, settings: { ...shop, down: {} } });
		expect(decide(noWindow).action).toBe('down');
		const hot = input({ running: 3, server: { cpuPct: 50, cpuPressurePct: 1, queueWaiting: 0 } });
		expect(over(hot, 15).action).toBe('none');
	});

	it('goes back to the minimum in the quiet hours, adding a copy only past the quiet line', () => {
		expect(decide(input({ now: QUIET, running: 3 }))).toMatchObject({
			action: 'down',
			reason: 'quiet hours: back to the minimum',
		});
		expect(decide(input({ now: QUIET })).reason).toBe('quiet hours');
		const slow = input({ figures: { p95Ms: 2500, errorsPct: 0, copyCpuPct: 10 } });
		expect(over(slow, 2, QUIET)).toMatchObject({
			action: 'up',
			reason: 'quiet hours, but p95 2,500 ms over 2,000',
		});
		expect(over({ ...slow, running: 3 }, 2, QUIET)).toMatchObject({ action: 'down' });
		const noWindow = input({
			settings: { ...shop, up: { p95Ms: 1000 } },
			figures: { p95Ms: 2500, errorsPct: 0, copyCpuPct: 1 },
		});
		expect(decide({ ...noWindow, now: QUIET }).action).toBe('up');
	});
});
