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
		expect(figures.shares('api', 60_000, now).size).toBe(0);
		for (let i = 0; i < 19; i++) figures.add({ part: 'api', copy: 'a:4000', ms: 40, error: false }, now);
		figures.add({ part: 'api', copy: 'b:4000', ms: 3000, error: true }, now);
		expect(figures.p95('api', 60_000, now)).toBeGreaterThan(40);
		expect(figures.errorsPct('api', 60_000, now)).toBe(5);
		expect(figures.shares('api', 60_000, now)).toEqual(
			new Map([
				['a:4000', 95],
				['b:4000', 5],
			]),
		);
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
		expect(figures.shares('shop', 60_000, now + KEPT_MS + SLOT_MS + 1)).toEqual(new Map([['a:4200', 100]]));
	});
});
