import { describe, expect, it } from 'vitest';

import { EdgeFigures, KEPT_MS, SLOT_MS, parseEdgeDatagram } from './edge.js';

const line = (fields: Record<string, unknown>) =>
	`<190>Dec 16 06:00:00 edge_upstream: ${JSON.stringify({
		part: 'api',
		copy: '172.30.0.7:4000',
		seconds: '0.120',
		upstream_status: '200',
		status: 200,
		...fields,
	})}`;

describe('parseEdgeDatagram', () => {
	it('reads one upstream request: its part, the copy that answered, the time of every try and a server error', () => {
		expect(parseEdgeDatagram(line({}))).toEqual({ part: 'api', copy: '172.30.0.7:4000', ms: 120, error: false });
		expect(
			parseEdgeDatagram(
				line({
					part: 'storefront',
					copy: '172.30.0.5:4200, 172.30.0.6:4200',
					seconds: '0.010, 0.300',
					upstream_status: '502, 200',
				}),
			),
		).toEqual({ part: 'shop', copy: '172.30.0.6:4200', ms: 310, error: false });
		expect(parseEdgeDatagram(line({ part: 'admin', upstream_status: '503' }))?.error).toBe(true);
		expect(parseEdgeDatagram(line({ upstream_status: '-', status: 504 }))?.error).toBe(true);
	});

	it('leaves out anything else', () => {
		expect(parseEdgeDatagram('<190>no json here')).toBeNull();
		expect(parseEdgeDatagram('<190>{"part":')).toBeNull();
		expect(parseEdgeDatagram(line({ status: 'two hundred' }))).toBeNull();
		expect(parseEdgeDatagram(line({ part: 'console' }))).toBeNull();
		expect(parseEdgeDatagram(line({ copy: '' }))).toBeNull();
		expect(parseEdgeDatagram(line({ seconds: '-' }))).toBeNull();
	});
});

describe('EdgeFigures', () => {
	const now = 1_000_000_000;

	it('gives p95, server errors and each copy’s share over a window, nothing without requests', () => {
		const figures = new EdgeFigures();
		expect(figures.p95('api', 60_000, now)).toBeNull();
		expect(figures.errorsPct('api', 60_000, now)).toBeNull();
		expect(figures.copies('api', 60_000, now).size).toBe(0);
		for (let i = 0; i < 19; i++) figures.add({ part: 'api', copy: 'a:4000', ms: 40, error: false }, now);
		figures.add({ part: 'api', copy: 'b:4000', ms: 3000, error: true }, now);
		expect(figures.p95('api', 60_000, now)).toBeGreaterThan(40);
		expect(figures.errorsPct('api', 60_000, now)).toBe(5);
		const copies = figures.copies('api', 60_000, now);
		expect([...copies].map(([copy, own]) => [copy, own.sharePct, own.errorsPct])).toEqual([
			['a:4000', 95, 0],
			['b:4000', 5, 100],
		]);
		expect(copies.get('a:4000')?.p95Ms).toBeLessThan(60);
		expect(copies.get('b:4000')?.p95Ms).toBeGreaterThan(2000);
		expect(figures.p95('shop', 60_000, now)).toBeNull();
	});

	it('counts only the window asked for, and keeps 15 minutes', () => {
		const figures = new EdgeFigures();
		figures.add({ part: 'shop', copy: 'a:4200', ms: 5000, error: true }, now);
		figures.add({ part: 'shop', copy: 'a:4200', ms: 10, error: false }, now + 5 * 60_000);
		expect(figures.errorsPct('shop', 60_000, now + 5 * 60_000)).toBe(0);
		expect(figures.errorsPct('shop', 10 * 60_000, now + 5 * 60_000)).toBe(50);
		figures.add({ part: 'shop', copy: 'a:4200', ms: 10, error: false }, now + KEPT_MS + SLOT_MS);
		expect(figures.errorsPct('shop', KEPT_MS, now + KEPT_MS + SLOT_MS)).toBe(0);
		figures.add({ part: 'shop', copy: 'a:4200', ms: 10, error: false }, now + KEPT_MS + SLOT_MS + 1);
		expect(figures.copies('shop', 60_000, now + KEPT_MS + SLOT_MS + 1).get('a:4200')?.sharePct).toBe(100);
	});

	it('counts the requests a copy had open at once, second by second', () => {
		const figures = new EdgeFigures();
		const add = (copy: string, ms: number, at: number) => figures.add({ part: 'shop', copy, ms, error: false }, at);
		const of = (copy: string, at: number) => figures.copies('shop', 5 * 60_000, at).get(copy);
		// Three open together for 6 whole seconds, one for the 30 seconds before them, and one too short to be seen.
		add('a:4200', 30_000, now - 6_000);
		for (let i = 0; i < 3; i++) add('a:4200', 6_000, now);
		add('b:4200', 40, now + 500);
		expect(of('a:4200', now)).toMatchObject({ open: 0.8, openPeak: 3 });
		expect(of('b:4200', now + 500)).toMatchObject({ open: 0, openPeak: 0 });
		// A minute later nothing is open; the most of the last 5 minutes stays until they pass.
		expect(of('a:4200', now + 61_000)).toMatchObject({ open: 0, openPeak: 3 });
		expect(of('a:4200', now + 301_000)?.openPeak).toBe(0);
		// A request open for longer than 5 minutes counts for those 5 minutes only.
		add('c:4200', 900_000, now + 400_000);
		expect(of('c:4200', now + 400_000)).toMatchObject({ open: 1, openPeak: 1 });
	});

	it('forgets a replaced copy once its last request is 15 minutes old', () => {
		const figures = new EdgeFigures();
		figures.add({ part: 'shop', copy: 'old:4200', ms: 5_000, error: false }, now);
		figures.add({ part: 'shop', copy: 'new:4200', ms: 5_000, error: false }, now + KEPT_MS + SLOT_MS);
		// The old address comes back on another copy: it starts from nothing.
		figures.add({ part: 'shop', copy: 'old:4200', ms: 1_000, error: false }, now + KEPT_MS + SLOT_MS);
		expect(figures.copies('shop', 60_000, now + KEPT_MS + SLOT_MS).get('old:4200')?.openPeak).toBe(1);
	});
});
