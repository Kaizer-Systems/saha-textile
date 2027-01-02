import type { TaxRuleEntry, TdsTerms } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { kindEffects } from '../src/company/company-rules';
import { LIMITS_V3, TDS_SECTIONS_V2, TDS_SECTIONS_V4, TDS_SECTIONS_V5 } from '../src/templates/law-packs';
import {
	type DeductorFacts,
	forDeductor,
	tdsDuty,
	tdsEntriesOf,
	tdsSectionsFor,
	tdsSectionsFromUs,
} from '../src/templates/tds-duty';

/**
 * MC-01 (owner: "for both situations … less than and greater than 1Cr cases and any other slabs … for any type of
 * business/company and for specific company types"): the duty to deduct comes from each RS-TDS entry's deductor test,
 * the company's deductor class (kind effects) and the preceding year's confirmed turnover. Every figure is rule data.
 */

const entries = TDS_SECTIONS_V2.entries;
const limits = LIMITS_V3.entries;
const proprietor = (businessINR: number | null, professionINR = 0): DeductorFacts => ({
	deductor: kindEffects('proprietorship').tdsDeductorClass,
	turnover: businessINR === null ? null : { businessINR, professionINR },
	limits,
});
const sections = (facts: DeductorFacts, day: string, kind = 'proprietorship' as const) =>
	new Map(
		tdsSectionsFor(entries, facts, day, { kind }).map((s) => [
			`${s.entry.key}`,
			{ liable: s.duty.liable, basis: s.duty.basis, rate: s.entry.ratePercent, code: s.entry.code },
		]),
	);

describe('a proprietor’s duty (individual or HUF)', () => {
	it('under ₹1 crore last year: no 194C/194J/194H/194-I/194A duty, but 194M and 194-IB fall to them', () => {
		const duty = sections(proprietor(9_999_999), '2025-06-10');
		expect(duty.get('contractor_individual_payment')).toEqual({
			liable: false,
			basis: 'turnover_not_above',
			rate: 1,
			code: '194C',
		});
		for (const key of [
			'professional_fees',
			'technical_fees',
			'rent_building',
			'rent_plant',
			'commission',
			'interest_other',
		])
			expect(duty.get(key)?.liable).toBe(false);
		expect(duty.get('contract_fees_commission_by_individual')).toEqual({
			liable: true,
			basis: 'not_liable_under_other',
			rate: 2,
			code: '194M',
		});
		expect(duty.get('rent_by_individual')).toMatchObject({ liable: true, code: '194-IB', rate: 2 });
		// 194T is a firm's; a proprietor never sees it.
		expect(duty.has('partner_payments')).toBe(false);
	});

	it('exactly ₹1 crore is not above it; one rupee more is', () => {
		expect(sections(proprietor(10_000_000), '2025-06-10').get('contractor_other_year')?.liable).toBe(false);
		const above = sections(proprietor(10_000_001), '2025-06-10');
		expect(above.get('contractor_other_year')).toMatchObject({ liable: true, basis: 'turnover_above' });
		expect(above.get('contract_fees_commission_by_individual')).toMatchObject({
			liable: false,
			basis: 'liable_under_other',
		});
		expect(above.get('rent_by_individual')?.liable).toBe(false);
	});

	it('a profession above ₹50 lakh counts as well', () => {
		const duty = sections(proprietor(1_000_000, 5_000_001), '2025-06-10');
		expect(duty.get('professional_fees')).toMatchObject({ liable: true, basis: 'turnover_above' });
		expect(sections(proprietor(1_000_000, 5_000_000), '2025-06-10').get('professional_fees')?.liable).toBe(false);
	});

	it('an unconfirmed turnover is taken as owed until the owner or the CA confirms it', () => {
		const duty = sections(proprietor(null), '2025-06-10');
		expect(duty.get('commission')).toMatchObject({ liable: true, basis: 'turnover_unconfirmed' });
		expect(duty.get('contract_fees_commission_by_individual')).toMatchObject({ liable: false });
	});

	it('194M and 194-IB went from 5% to 2% on 1 October 2024 (documents on each side keep their own)', () => {
		expect(sections(proprietor(1), '2024-09-30').get('contract_fees_commission_by_individual')?.rate).toBe(5);
		expect(sections(proprietor(1), '2024-10-01').get('contract_fees_commission_by_individual')?.rate).toBe(2);
		expect(sections(proprietor(1), '2024-09-30').get('rent_by_individual')?.rate).toBe(5);
		expect(sections(proprietor(1), '2024-10-01').get('rent_by_individual')?.rate).toBe(2);
		const m = entries.find((e) => e.key === 'rent_by_individual') as TaxRuleEntry;
		expect(m.tds).toMatchObject({ form: '26QC', tanNeeded: false, deductAt: 'year_or_tenancy_end' });
		const n = entries.find((e) => e.key === 'contract_fees_commission_by_individual') as TaxRuleEntry;
		expect(n.tds).toMatchObject({ form: '26QD', tanNeeded: false, deductAt: 'payment_or_credit' });
		expect(n.limitINR).toBe(5_000_000);
	});

	it('the 2025 Act’s s.393 takes over from 1 April 2026 with the same test', () => {
		expect(sections(proprietor(20_000_000), '2026-03-31').get('commission')?.code).toBe('194H');
		expect(sections(proprietor(20_000_000), '2026-04-01').get('commission')).toMatchObject({
			code: '393',
			liable: true,
		});
		expect(sections(proprietor(1), '2026-04-01').get('commission')?.liable).toBe(false);
	});
});

describe('firms, LLPs and companies deduct whatever their turnover', () => {
	it('deducts under every section, 194T for a firm only, and never under 194M or 194-IB', () => {
		for (const kind of ['partnership', 'llp', 'private_limited_opc', 'private_limited'] as const) {
			const facts: DeductorFacts = { deductor: kindEffects(kind).tdsDeductorClass, turnover: null, limits };
			const duty = sections(facts, '2025-06-10', kind as never);
			expect(duty.get('contractor_individual_payment')).toMatchObject({ liable: true, basis: 'always' });
			expect(duty.get('interest_other')?.liable).toBe(true);
			expect(duty.has('contract_fees_commission_by_individual')).toBe(false);
			expect(duty.has('rent_by_individual')).toBe(false);
			expect(duty.has('partner_payments')).toBe(kindEffects(kind).tdsDeductorClass === 'firm');
		}
	});
});

describe('194Q: any buyer above ₹10 crore last year', () => {
	it('reads the buyer’s turnover, taxes only the excess and sets its own no-PAN rate', () => {
		const firm = (businessINR: number | null): DeductorFacts => ({
			deductor: 'firm',
			turnover: businessINR === null ? null : { businessINR, professionINR: 0 },
			limits,
		});
		expect(sections(firm(100_000_000), '2025-06-10', 'partnership' as never).get('purchase_of_goods')?.liable).toBe(
			false,
		);
		expect(sections(firm(100_000_001), '2025-06-10', 'partnership' as never).get('purchase_of_goods')?.liable).toBe(
			true,
		);
		const q = entries.find((e) => e.key === 'purchase_of_goods') as TaxRuleEntry;
		expect(q.tds).toMatchObject({ onExcess: true, noPanRatePercent: 5 });
		// Before 194Q began (1 July 2021) there is no entry.
		expect(sections(firm(1e9), '2021-06-30', 'partnership' as never).has('purchase_of_goods')).toBe(false);
	});
});

describe('rules that ended on 31 March 2025', () => {
	it('206AB, 206CCA and 206C(1H) stop after 31 March 2025; 206AA stays', () => {
		const scope = { kind: 'private_limited' as const, deductor: 'company' as const };
		expect(tdsEntriesOf(entries, 'higher_rate', '2025-03-31', scope).map((e) => e.code)).toEqual([
			'206AA',
			'206AB',
			'206CCA',
		]);
		expect(tdsEntriesOf(entries, 'higher_rate', '2025-04-01', scope).map((e) => e.code)).toEqual(['206AA']);
		expect(tdsEntriesOf(entries, 'collect', '2025-03-31', scope).map((e) => e.code)).toEqual(['206C(1H)']);
		expect(tdsEntriesOf(entries, 'collect', '2025-04-01', scope)).toEqual([]);
		expect(tdsEntriesOf(entries, 'deduct', '2025-04-01', scope).length).toBeGreaterThan(0);
		// Higher-rate and collection entries are never offered as a section.
		const facts: DeductorFacts = { deductor: 'company', turnover: null, limits };
		expect(tdsSectionsFor(entries, facts, '2025-03-31', scope).some((s) => s.entry.code === '206AB')).toBe(false);
	});
});

describe('what a customer deducts from us (H7, 2 Jan 2027)', () => {
	const fromUs = (day: string) => tdsSectionsFromUs(TDS_SECTIONS_V5.entries, day).map((s) => [s.code, s.key]);
	const SECTIONS = [
		['194Q', 'purchase_of_goods'],
		['194C', 'contractor_individual_payment'],
		['194C', 'contractor_other_payment'],
		['194J', 'professional_fees'],
		['194J', 'technical_fees'],
		['194H', 'commission'],
		['194-O', 'ecommerce_operator_sales'],
	];

	it('offers the sections of the day the money came, each once: the 1961 Act’s to 31 March 2026, then 393', () => {
		expect(fromUs('2026-03-31')).toEqual(SECTIONS);
		expect(fromUs('2026-04-01')).toEqual(SECTIONS.map(([, key]) => ['393', key]));
		// Goods were under no section before 1 July 2021.
		expect(fromUs('2021-06-30')).toEqual(SECTIONS.slice(1));
		expect(tdsSectionsFromUs(TDS_SECTIONS_V5.entries, '2026-04-01')[2]).toEqual({
			key: 'contractor_other_payment',
			name: 'Contractor, others',
			code: '393',
		});
		// A rule set from before the operator's section was in it still offers the rest.
		expect(tdsSectionsFromUs(TDS_SECTIONS_V4.entries, '2026-03-31')).toHaveLength(6);
	});

	it('keeps what an operator deducts from us off every payment of our own, in any class', () => {
		const added = TDS_SECTIONS_V5.entries.slice(TDS_SECTIONS_V4.entries.length);
		expect(TDS_SECTIONS_V5.entries.slice(0, TDS_SECTIONS_V4.entries.length)).toEqual(TDS_SECTIONS_V4.entries);
		expect(added.map((e) => [e.key, e.code, e.from, e.to, e.ratePercent, e.limitINR, e.tds?.deductedFrom])).toEqual(
			[
				['ecommerce_operator_sales', '194-O', '2021-04-01', '2024-09-30', 1, 0, 'us'],
				['ecommerce_operator_sales', '194-O', '2024-10-01', '2026-03-31', 0.1, 0, 'us'],
				['ecommerce_operator_sales', '393', '2026-04-01', null, 0.1, 0, 'us'],
			],
		);
		expect(added.every((e) => e.caReview === 'pending' && e.source.length > 20)).toBe(true);
		for (const kind of ['proprietorship', 'partnership', 'private_limited'] as const)
			for (const day of ['2024-09-30', '2026-03-31', '2026-04-01']) {
				const scope = { kind, deductor: kindEffects(kind).tdsDeductorClass };
				const facts: DeductorFacts = { deductor: scope.deductor, turnover: null, limits };
				expect(tdsSectionsFor(TDS_SECTIONS_V5.entries, facts, day, scope)).toEqual(
					tdsSectionsFor(TDS_SECTIONS_V4.entries, facts, day, scope),
				);
				expect(tdsEntriesOf(TDS_SECTIONS_V5.entries, 'deduct', day, scope)).toEqual(
					tdsEntriesOf(TDS_SECTIONS_V4.entries, 'deduct', day, scope),
				);
			}
	});
});

describe('the test reads only what is in force, and older entries without terms', () => {
	const terms = (over: Partial<TdsTerms>): TdsTerms => ({
		effect: 'deduct',
		deductors: null,
		test: { test: 'always' },
		onExcess: false,
		noPanRatePercent: null,
		form: '26Q',
		tanNeeded: true,
		deductAt: 'payment_or_credit',
		...over,
	});
	const e = (key: string, tds: TdsTerms | null): TaxRuleEntry => ({
		key,
		name: key,
		code: '',
		ratePercent: 1,
		expenseRole: null,
		kinds: null,
		from: '2020-01-01',
		to: null,
		source: '',
		caReview: 'pending',
		limitINR: 0,
		limitPer: null,
		due: null,
		tds,
	});

	it('an entry without terms is a section every class deducts under, always', () => {
		const facts: DeductorFacts = { deductor: 'individual_huf', turnover: null, limits: [] };
		expect(tdsDuty(e('old', null), [], facts, '2025-01-01')).toEqual({ liable: true, basis: 'always' });
		expect(forDeductor(e('old', null), 'firm')).toBe(true);
		expect(tdsSectionsFor([e('old', null)], facts, '2025-01-01', { kind: 'llp' })).toHaveLength(1);
		expect(tdsEntriesOf([e('old', null)], 'deduct', '2025-01-01', { kind: 'llp' })).toHaveLength(1);
		expect(tdsEntriesOf([e('old', null)], 'higher_rate', '2025-01-01', { kind: 'llp' })).toEqual([]);
		expect(tdsSectionsFromUs([e('commission', null)], '2025-01-01')).toHaveLength(1);
	});

	it('a named limit not in force, or without an amount, is not crossed', () => {
		const facts: DeductorFacts = {
			deductor: 'individual_huf',
			turnover: { businessINR: 1e12, professionINR: 0 },
			limits: [
				{ ...e('no_amount', null), limitINR: null },
				{ ...e('later', null), from: '2030-01-01', limitINR: 1 },
			],
		};
		const test = terms({ test: { test: 'prev_year_turnover_above', limits: ['missing', 'no_amount', 'later'] } });
		expect(tdsDuty(e('x', test), [], facts, '2025-01-01')).toEqual({ liable: false, basis: 'turnover_not_above' });
	});

	it('an older limits set without any named limit takes the duty as owed', () => {
		const facts: DeductorFacts = { deductor: 'individual_huf', turnover: null, limits: [] };
		const test = terms({ test: { test: 'prev_year_turnover_above', limits: ['tds_deductor_turnover_business'] } });
		expect(tdsDuty(e('x', test), [], facts, '2025-01-01')).toEqual({ liable: true, basis: 'limit_unknown' });
	});

	it('entries naming each other count as no duty there, and only entries for the same deductor count', () => {
		const a = e('a', terms({ test: { test: 'not_liable_under', keys: ['b'] } }));
		const b = e('b', terms({ test: { test: 'not_liable_under', keys: ['a'] } }));
		const firmOnly = e('c', terms({ deductors: ['firm'] }));
		const d = e('d', terms({ test: { test: 'not_liable_under', keys: ['c'] } }));
		const facts: DeductorFacts = { deductor: 'individual_huf', turnover: null, limits: [] };
		expect(tdsDuty(a, [a, b], facts, '2025-01-01')).toEqual({ liable: false, basis: 'liable_under_other' });
		expect(tdsDuty(d, [firmOnly, d], facts, '2025-01-01')).toEqual({
			liable: true,
			basis: 'not_liable_under_other',
		});
	});
});
