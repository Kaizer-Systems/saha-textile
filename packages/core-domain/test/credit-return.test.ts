import { describe, expect, it } from 'vitest';

import { creditReturnOf, type ReturnScheme } from '../src';

/** The GSTR-3B a supplier's bill is claimed in: its own month's while that is not filed, else the next one. */

const at = (creditFrom: string, filed: string[], over: { scheme?: ReturnScheme; endsOn?: string | null } = {}) =>
	creditReturnOf({
		creditFrom,
		filed: new Set(filed),
		schemeAt: () => over.scheme ?? 'monthly',
		endsOn: over.endsOn ?? null,
	});

describe('the return a bill’s credit is claimed in', () => {
	it('is the month’s own while it is not filed, whatever later months stand like', () => {
		expect(at('2026-04-29', [])).toEqual({ creditIn: '2026-04', filedMonth: null });
		expect(at('2026-04-29', ['2026-03'])).toEqual({ creditIn: '2026-04', filedMonth: null });
	});

	it('is the first one still to be filed after it, over the turn of a year too', () => {
		expect(at('2026-04-29', ['2026-04'])).toEqual({ creditIn: '2026-05', filedMonth: '2026-04' });
		expect(at('2026-11-02', ['2026-11', '2026-12'])).toEqual({ creditIn: '2027-01', filedMonth: '2026-11' });
	});

	it('is the quarter’s for a quarterly filer, named by its last month', () => {
		const quarterly = { scheme: 'qrmp' as const };
		expect(at('2026-04-29', [], quarterly)).toEqual({ creditIn: '2026-06', filedMonth: null });
		expect(at('2026-04-29', ['2026-04', '2026-05', '2026-06'], quarterly)).toEqual({
			creditIn: '2026-09',
			filedMonth: '2026-06',
		});
	});

	it('follows each month’s own way of filing when a GSTIN goes from quarterly to monthly', () => {
		const change = creditReturnOf({
			creditFrom: '2026-05-10',
			filed: new Set(['2026-04', '2026-05', '2026-06']),
			schemeAt: (month) => (month < '2026-07' ? 'qrmp' : 'monthly'),
			endsOn: null,
		});
		expect(change).toEqual({ creditIn: '2026-07', filedMonth: '2026-06' });
	});

	it('is none once the return comes after the last day to claim', () => {
		// A claim that ends on 30 November is in October's return at the latest, filed in November.
		expect(at('2026-03-10', ['2026-03'], { endsOn: '2026-11-30' })).toEqual({
			creditIn: '2026-04',
			filedMonth: '2026-03',
		});
		const filed = ['2026-03', '2026-04', '2026-05', '2026-06', '2026-07', '2026-08', '2026-09'];
		expect(at('2026-03-10', filed, { endsOn: '2026-11-30' })?.creditIn).toBe('2026-10');
		expect(at('2026-03-10', [...filed, '2026-10'], { endsOn: '2026-11-30' })).toBeNull();
	});
});
