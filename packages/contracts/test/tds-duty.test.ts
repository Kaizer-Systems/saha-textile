import { describe, expect, it } from 'vitest';

import { TdsOnPayment } from '../src/purchasing';
import { TdsChoice, TdsQuote, TdsQuoteQuery } from '../src/tds';

/** MC-01 (audit, 12 Dec 2026): a proprietor's duty to deduct, and 194-IB deducted once a year. */

describe('the TDS duty a quote and a section carry (MC-01)', () => {
	it('names whether deducting is required, why, the year, its turnover and the limits', () => {
		const quote = {
			applies: true,
			crossed: 'month',
			ratePercent: 10,
			taxedINR: 60_000,
			amountINR: 6_000,
			noPan: false,
			paidThisYearINR: 0,
			paidThisMonthINR: 0,
			duty: {
				required: false,
				basis: 'turnover_not_above',
				financialYear: '2025-26',
				turnover: { businessINR: 6_420_000, professionINR: 0 },
				limits: [{ code: 'business', limitINR: 10_000_000 }],
			},
			deferred: false,
		};
		expect(TdsQuote.parse(quote)).toEqual(quote);
		const section = {
			key: 'rent_by_individual',
			name: 'Rent paid by an individual',
			code: '194-IB',
			ratePercent: 2,
			limits: [],
			onExcess: false,
			duty: { liable: true, basis: 'not_liable_under_other' },
			deductAt: 'year_or_tenancy_end',
			noPanRatePercent: null,
		};
		expect(TdsChoice.parse(section)).toEqual(section);
		expect(TdsChoice.safeParse({ ...section, deductAt: 'monthly' }).success).toBe(false);
	});

	it('takes a tenancy’s last payment on the quote as text and on a payment as a flag', () => {
		const query = { key: 'rent_by_individual', baseINR: '60000', supplierId: 'sup_1', day: '2026-11-20' };
		expect(TdsQuoteQuery.parse({ ...query, tenancyEnds: 'true' }).tenancyEnds).toBe(true);
		expect(TdsQuoteQuery.parse({ ...query, tenancyEnds: 'false' }).tenancyEnds).toBe(false);
		expect(TdsQuoteQuery.parse(query)).not.toHaveProperty('tenancyEnds');
		expect(TdsOnPayment.parse({ key: 'rent_by_individual', baseINR: 1, tenancyEnds: true }).tenancyEnds).toBe(true);
		expect(TdsOnPayment.parse({ key: 'rent_by_individual', baseINR: 1 })).not.toHaveProperty('tenancyEnds');
	});
});
