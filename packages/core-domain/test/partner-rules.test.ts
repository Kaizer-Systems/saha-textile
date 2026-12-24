import { describe, expect, it } from 'vitest';

import { partnerRemunerationLimitINR, type PartnerPayRules } from '../src/company/company-rules';
import { shareProfit } from '../src/ledger/profit-share';
import { PARTNER_PAY, partnerPayOn } from '../src/templates/partner-rules';

/** Money truth table: what a firm may deduct for its partners, by the year the rule is for (s.40(b), 2025 Act s.35). */
const on = (yearEnd: string) => partnerPayOn(PARTNER_PAY.entries, yearEnd, 'partnership') as PartnerPayRules;

describe('the remuneration allowed on a year’s book profit', () => {
	it.each([
		// Year ending, book profit, most remuneration allowed.
		['2024-03-31', -50_000, 150_000],
		['2024-03-31', 100_000, 150_000],
		['2024-03-31', 300_000, 270_000],
		['2024-03-31', 1_000_000, 690_000],
		['2025-03-31', -50_000, 300_000],
		['2025-03-31', 300_000, 300_000],
		['2025-03-31', 600_000, 540_000],
		['2026-03-31', 1_000_000, 780_000],
		['2027-03-31', 1_000_000, 780_000],
		['2027-03-31', 1_620_000, 1_152_000],
	])('year ending %s, book profit %i: %i', (yearEnd, profit, limit) => {
		expect(partnerRemunerationLimitINR(profit, on(yearEnd))).toBe(limit);
	});

	it('reads one entry of each kind for a year, and none for a kind or a year it is not for', () => {
		expect(on('2026-03-31').interestCapPercent).toBe(12);
		expect(partnerPayOn(PARTNER_PAY.entries, '2027-03-31', 'llp')).toEqual(on('2027-03-31'));
		expect(partnerPayOn(PARTNER_PAY.entries, '2027-03-31', 'proprietorship')).toBeNull();
		expect(partnerPayOn(PARTNER_PAY.entries, '2009-03-31', 'partnership')).toBeNull();
		expect(partnerPayOn([], '2027-03-31', 'partnership')).toBeNull();
	});
});

describe('a sharing with no rule in force', () => {
	const term = {
		id: 'p_a',
		name: 'Arindam',
		working: true,
		profitSharePercent: 100,
		interestOnCapitalPercent: 12,
		monthlyRemunerationINR: 10_000,
		remunerationBasis: 'monthly' as const,
		remunerationPercent: 0,
	};
	const share = (method: 'deed' | 'ratio_only') =>
		shareProfit({
			method,
			from: '2026-04-01',
			to: '2027-03-31',
			profitPaise: 50_000_000,
			book: {
				deedFrom: null,
				interestBasis: 'opening',
				lossYearCharges: false,
				partners: [term],
				earlierDeeds: [],
			},
			capital: { p_a: { openingPaise: 10_000_000, moves: [] } },
			partnerTds: null,
			partnerPay: null,
		});

	it('waits by the deed, and a sharing in the ratio alone needs none', () => {
		expect(share('deed').problems).toEqual(['partner_rules_missing']);
		expect(share('deed').remunerationLimitPaise).toBeNull();
		expect(share('ratio_only').problems).toEqual([]);
		expect(share('ratio_only').rows[0]?.sharePaise).toBe(50_000_000);
	});
});
