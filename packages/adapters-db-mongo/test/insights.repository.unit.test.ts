import { HSN_RATES } from '@saha-textile/core-domain';
import { describe, expect, it } from 'vitest';

import {
	asDay,
	installedTaxRules,
	daysBetween,
	isoAt,
	paypalFeeINR,
	productTerms,
	conditionMatch,
	sliceMatch,
	supplierName,
	variantTerms,
} from '../src/repositories/insights.repository';

/** Business Insights: the small readers the Mongo adapter leans on, checked without a database. */

describe('insights adapter helpers', () => {
	it('reads the GST rate list at its installed version, else its newest, and nothing without it (owner lock)', () => {
		const version = (n: number, kind = 'taxRules') => ({
			version: n,
			content: { kind, entries: n === 1 ? HSN_RATES.entries.slice(0, 1) : HSN_RATES.entries },
		});
		const template = { code: 'RS-HSN-RATES', versions: [version(1), version(2)] } as never;
		expect(installedTaxRules(template, [{ code: 'RS-HSN-RATES', version: 1 }])).toHaveLength(1);
		expect(installedTaxRules(template, [{ code: 'RS-OTHER', version: 1 }])).toEqual(HSN_RATES.entries);
		expect(installedTaxRules({ code: 'RS-HSN-RATES', versions: [] } as never, [])).toEqual([]);
		expect(installedTaxRules(null, [])).toEqual([]);
		const report = { code: 'RS-HSN-RATES', versions: [version(1, 'report')] } as never;
		expect(installedTaxRules(report, [])).toEqual([]);
	});

	it('reads days from dates, day strings and timestamps', () => {
		expect(asDay(new Date('2031-03-01T20:00:00Z'))).toBe('2031-03-02');
		expect(asDay('2031-03-01')).toBe('2031-03-01');
		expect(asDay('2031-03-01T20:00:00.000Z')).toBe('2031-03-02');
		expect(asDay('2031')).toBeNull();
		expect(asDay(undefined)).toBeNull();
		expect(isoAt('2031-03-02')).toBe('2031-03-01T18:30:00.000Z');
		expect(daysBetween('2031-03-01', '2031-03-05')).toBe(4);
	});

	it('names a supplier by trade name, short name, legal name or id', () => {
		expect(supplierName({ _id: 's', tradeName: 'Trade', shortName: 'Short' })).toBe('Trade');
		expect(supplierName({ _id: 's', shortName: 'Short' })).toBe('Short');
		expect(supplierName({ _id: 's', legalName: 'Legal' })).toBe('Legal');
		expect(supplierName({ _id: 's' })).toBe('s');
	});

	it('reads base terms from a product and chosen terms from a variant', () => {
		expect(
			productTerms({
				_id: 'p',
				attributes: [
					{ code: 'fabric', terms: [{ code: 'cotton' }, { code: 'silk', isBase: true }] },
					{ code: 'colour', terms: [{ code: 'red' }] },
					{ code: 'empty' },
					{ terms: [{ code: 'orphan' }] },
				],
			}),
		).toEqual({ fabric: 'silk', colour: 'red' });
		expect(productTerms({ _id: 'p' })).toEqual({});
		expect(variantTerms(undefined)).toEqual({});
		expect(
			variantTerms({
				_id: 'v',
				productId: 'p',
				sku: 's',
				optionSelections: [{ attributeCode: 'colour', termCode: 'red' }],
			}),
		).toEqual({ colour: 'red' });
	});

	it('turns PayPal fees into rupees by the payment rate or the rupees received', () => {
		expect(paypalFeeINR(null)).toBe(0);
		expect(paypalFeeINR({ paypalFee: 0 })).toBe(0);
		expect(paypalFeeINR({ paypalFee: 5, exchangeRate: { targetCurrency: 'INR', value: 84 } })).toBe(420);
		expect(
			paypalFeeINR({
				paypalFee: 1,
				exchangeRate: { targetCurrency: 'USD', value: 1 },
				receivableINR: 840,
				netAmount: 10,
			}),
		).toBe(84);
		expect(paypalFeeINR({ paypalFee: 2 })).toBe(0);
	});

	it('builds the match for a slice, its filters and what is left out', () => {
		const range = { from: '2031-03-01', to: '2031-03-31' };
		expect(sliceMatch('sales', { range, filters: {} })).toEqual({
			grain: 'sales',
			date: { $gte: '2031-03-01', $lte: '2031-03-31' },
		});
		expect(
			sliceMatch('returns', {
				range,
				filters: {
					kind: 'k1',
					category: 'c1',
					coupon: 'PUJA',
					exclude: ['kind:k2', 'kind:k3', 'state:WB', 'nonsense:x'],
				},
			}),
		).toEqual({
			grain: 'returns',
			date: { $gte: '2031-03-01', $lte: '2031-03-31' },
			'dims.kindId': { $eq: 'k1', $nin: ['k2', 'k3'] },
			'dims.categoryPath': 'c1',
			'dims.coupons': 'PUJA',
			'dims.state': { $nin: ['WB'] },
		});
	});
});

describe('builder conditions on numbers', () => {
	it('compare as numbers on a number field and as text on a text field', () => {
		const test = (field: string, op: string, ...values: string[]) =>
			conditionMatch({ match: 'all', filters: [{ field, op, values }] } as never);
		for (const op of ['gt', 'gte', 'lt', 'lte', 'between', 'notBetween'])
			expect(JSON.stringify(test('hour', op, '9', '17'))).toMatch(/\b9\b/);
		for (const op of ['gt', 'gte', 'lt', 'lte', 'between', 'notBetween'])
			expect(JSON.stringify(test('state', op, 'a', 'm'))).toContain('"a"');
		expect(test('hour', 'isNot', '9')).toEqual({ $and: [{ 'dims.hour': { $not: { $eq: 9 } } }] });
		expect(test('hour', 'in', '9', '10')).toEqual({ $and: [{ 'dims.hour': { $in: [9, 10] } }] });
	});
});
