import { describe, expect, it } from 'vitest';

import { CheckBook, FALL, READY_ROUTE, RISE, probe, trafficMoves, type CopyInTraffic, type Streak } from './checks.js';

const clock = () => {
	let t = 1000;
	return () => (t += 7);
};

describe('probe', () => {
	it('passes on a 2xx within the time, and fails on anything else', async () => {
		expect(await probe('http://x/', async () => new Response('ok', { status: 200 }), clock())).toEqual({
			ok: true,
			ms: 7,
			detail: '200',
		});
		expect((await probe('http://x/', async () => new Response(null, { status: 204 }), clock())).ok).toBe(true);
		expect(await probe('http://x/', async () => new Response('draining', { status: 503 }), clock())).toMatchObject({
			ok: false,
			detail: '503',
		});
		expect(await probe('http://x/', async () => new Response(null, { status: 302 }), clock())).toMatchObject({
			ok: false,
		});
		const timeout = Object.assign(new Error('late'), { name: 'TimeoutError' });
		expect(
			await probe(
				'http://x/',
				async () => {
					throw timeout;
				},
				clock(),
			),
		).toEqual({ ok: false, ms: null, detail: 'no answer in time' });
		expect(
			await probe(
				'http://x/',
				async () => {
					throw 'refused';
				},
				clock(),
			),
		).toMatchObject({ detail: 'no connection' });
	});

	it('knows each part’s ready address, never a busy signal', () => {
		expect(READY_ROUTE.shop).toEqual({ port: 4200, path: '/health/live' });
		expect(READY_ROUTE.worker).toEqual({ port: 4001, path: '/health/ready' });
	});
});

describe('CheckBook', () => {
	it('counts passing and failing checks in a row, and forgets copies that have gone', () => {
		const book = new CheckBook();
		expect(book.get('a')).toEqual({ passes: 0, fails: 0, last: null });
		book.record('a', { ok: false, ms: null, detail: 'no connection' }, 't1');
		expect(book.record('a', { ok: false, ms: null, detail: '503' }, 't2')).toMatchObject({ fails: 2, passes: 0 });
		expect(book.record('a', { ok: true, ms: 3, detail: '200' }, 't3')).toMatchObject({
			fails: 0,
			passes: 1,
			last: { at: 't3', ok: true },
		});
		book.record('b', { ok: true, ms: 3, detail: '200' }, 't3');
		book.keepOnly(new Set(['b']));
		expect(book.get('a').last).toBeNull();
		expect(book.get('b').passes).toBe(1);
	});
});

describe('trafficMoves', () => {
	const streak = (passes: number, fails: number): Streak => ({ passes, fails, last: null });
	const copy = (name: string, over: Partial<CopyInTraffic> = {}): CopyInTraffic => ({
		name,
		part: 'shop',
		streak: streak(5, 0),
		out: null,
		...over,
	});
	const outAs = (kind: 'failing' | 'held') => ({
		service: 'storefront',
		by: 'scaler',
		kind,
		reason: 'x',
		since: 't',
	});

	it('takes a copy out after 3 failed checks, never the last one of its part in traffic', () => {
		expect(trafficMoves([copy('s1'), copy('s2', { streak: streak(0, FALL) })])).toEqual([
			{ copy: 's2', part: 'shop', direction: 'out', why: `${FALL} failed checks in a row (${FALL} so far)` },
		]);
		expect(
			trafficMoves([copy('s1', { streak: streak(0, FALL) }), copy('s2', { streak: streak(0, FALL) })]),
		).toHaveLength(1);
		expect(trafficMoves([copy('s1', { streak: streak(0, 9) })])).toEqual([]);
		expect(trafficMoves([copy('s1', { streak: streak(0, FALL - 1) }), copy('s2')])).toEqual([]);
	});

	it('puts a failing copy back after 2 passing checks, and never one a person held out', () => {
		expect(trafficMoves([copy('s1'), copy('s2', { out: outAs('failing'), streak: streak(RISE, 0) })])).toEqual([
			{ copy: 's2', part: 'shop', direction: 'in', why: `${RISE} passing checks in a row` },
		]);
		expect(trafficMoves([copy('s1'), copy('s2', { out: outAs('failing'), streak: streak(RISE - 1, 0) })])).toEqual(
			[],
		);
		expect(trafficMoves([copy('s1'), copy('s2', { out: outAs('held'), streak: streak(9, 0) })])).toEqual([]);
	});
});
