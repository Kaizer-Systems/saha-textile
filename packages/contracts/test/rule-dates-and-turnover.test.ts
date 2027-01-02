import { describe, expect, it } from 'vitest';

import {
	AccountsTemplate,
	BooksStartConfirm,
	BooksStartState,
	CompanyProfile,
	CompanyProfileWrite,
	RegistrationChecksQuery,
	RuleEntryRef,
	RuleImpactAnswer,
	TaxRuleEntry,
	TaxRuleSetContent,
	TemplateDraftWrite,
	TemplatePublished,
	TurnoverStatus,
	YearTurnover,
	YearTurnoverWrite,
} from '../src/index';

/** F-01 rule dates, MC-01 deductor terms and yearly turnover, DT-03 books start (owner-approved 12 Dec 2026). */

const base = {
	key: 'cash_payment_one_person',
	name: 'Cash paid to one person',
	ratePercent: 0,
	from: '2017-04-01',
	limitINR: 10_000,
	limitPer: 'payment',
};

describe('rule entries (F-01, MC-01)', () => {
	it('reads an entry saved before the new values unchanged', () => {
		const entry = TaxRuleEntry.parse(base);
		expect(entry).toMatchObject({ to: null, due: null, caReview: 'pending' });
		expect(entry.tds).toBeUndefined();
		expect(entry.days).toBeUndefined();
	});

	it('takes TDS terms with their defaults and each deductor test', () => {
		const entry = TaxRuleEntry.parse({ ...base, tds: {} });
		expect(entry.tds).toEqual({
			effect: 'deduct',
			deductors: null,
			test: { test: 'always' },
			onExcess: false,
			noPanRatePercent: null,
			form: '26Q',
			tanNeeded: true,
			deductAt: 'payment_or_credit',
		});
		const turnover = { test: 'prev_year_turnover_above', limits: ['tds_deductor_turnover_business'] };
		expect(TaxRuleEntry.parse({ ...base, tds: { test: turnover } }).tds?.test).toEqual(turnover);
		const other = { test: 'not_liable_under', keys: ['rent_building'] };
		expect(TaxRuleEntry.parse({ ...base, tds: { test: other, form: '26QC', tanNeeded: false } }).tds?.form).toBe(
			'26QC',
		);
		// A turnover test with no limit named is refused in the words of the rule editor: an entry needs its limit.
		const noLimit = { test: { test: 'prev_year_turnover_above', limits: [] } };
		const content = { kind: 'taxRules', list: 'tds', entries: [{ ...base, tds: noLimit }] };
		const draft = {
			content,
			validFrom: '2027-01-02',
			source: '',
			notes: '',
			expectedUpdatedAt: '2027-01-02T00:00:00.000Z',
		};
		expect(TemplateDraftWrite.safeParse(draft).error?.issues.map((issue) => issue.message)).toEqual([
			'template_entry_limit',
		]);
		expect(TaxRuleEntry.safeParse({ ...base, tds: { deductors: ['trust'] } }).success).toBe(false);
	});

	it('takes days, a year-end window, a document line and an HSN price band', () => {
		const entry = TaxRuleEntry.parse({
			...base,
			days: 180,
			window: { fromDayOfLastMonth: 1, daysAfterYearEnd: 15 },
			field: { documents: 'gst', line: 'pan', print: 'ticked' },
			hsnRate: { upToINR: 2_500 },
		});
		expect(entry.hsnRate).toEqual({ aboveINR: null, upToINR: 2_500, priceBasis: 'tax_included_unit_price' });
		expect(
			TaxRuleEntry.safeParse({ ...base, field: { documents: 'gst', line: 'pan', print: 'required' } }).success,
		).toBe(false);
		expect(TaxRuleSetContent.parse({ kind: 'taxRules', list: 'hsnRates' }).entries).toEqual([]);
		expect(TaxRuleSetContent.parse({ kind: 'taxRules', list: 'lawValues' }).list).toBe('lawValues');
		expect(TaxRuleSetContent.parse({ kind: 'taxRules', list: 'documentFields' }).list).toBe('documentFields');
	});

	it('keeps a document’s reference to its entry, and a publish answer with what it would change', () => {
		const ref = RuleEntryRef.parse({
			setCode: 'RS-TDS',
			version: 2,
			entry: 3,
			key: 'commission',
			from: '2024-10-01',
		});
		expect(ref.code).toBe('');
		const impact = RuleImpactAnswer.parse({
			setCode: 'RS-TDS',
			version: 2,
			documents: [
				{
					documentType: 'payment',
					documentId: 'pv_1',
					number: null,
					date: '2024-11-01',
					used: ref,
					usedName: 'Commission',
					wouldUse: null,
					wouldUseName: null,
				},
			],
			keptLocked: 1,
			listed: true,
		});
		const template = AccountsTemplate.parse({
			id: 'tpl_rs_tds',
			code: 'RS-TDS',
			kind: 'taxRules',
			name: 'TDS sections',
			appliesTo: { all: true, kinds: [] },
			versions: [],
			createdAt: '2026-12-12T00:00:00.000Z',
			updatedAt: '2026-12-12T00:00:00.000Z',
		});
		expect(TemplatePublished.parse({ ...template, impact }).impact?.keptLocked).toBe(1);
		expect(TemplatePublished.parse({ ...template, impact: null }).impact).toBeNull();
	});
});

describe('company records (MC-01, DT-03)', () => {
	const turnover = {
		financialYear: '2025-26',
		businessINR: 9_000_000,
		confirmedAt: '2026-04-02T05:00:00.000Z',
	};

	it('keeps a year’s turnover for the whole PAN and refuses a malformed year', () => {
		expect(YearTurnover.parse(turnover)).toMatchObject({ professionINR: 0, confirmedBy: null, note: '' });
		expect(YearTurnover.safeParse({ ...turnover, financialYear: '2025' }).success).toBe(false);
		expect(YearTurnoverWrite.parse({ financialYear: '2025-26', businessINR: 1, expectedUpdatedAt: null })).toEqual({
			financialYear: '2025-26',
			businessINR: 1,
			professionINR: 0,
			note: '',
			expectedUpdatedAt: null,
		});
		const eInvoice = { needed: false, limitINR: 50_000_000, since: '2017-18', missingYears: ['2017-18'] };
		const status = TurnoverStatus.parse({
			eInvoice,
			earlier: ['2024-25'],
			financialYear: '2025-26',
			record: null,
			years: [],
			readIn: '2026-27',
			rows: [{ financialYear: '2025-26', record: null, confirmedByName: null }],
			updatedAt: null,
		});
		expect([status.record, status.rows.length, status.updatedAt]).toEqual([null, 1, null]);
		expect([status.eInvoice, status.earlier]).toEqual([eInvoice, ['2024-25']]);
	});

	it('asks what a turnover sets for a registration with the figures of the form (SA-18)', () => {
		expect(RegistrationChecksQuery.parse({ turnover: '6240000', state: '19', day: '2026-05-08' })).toEqual({
			turnover: 6_240_000,
			state: '19',
			day: '2026-05-08',
		});
		expect(RegistrationChecksQuery.parse({ turnover: '0', day: '2026-05-08' }).state).toBeUndefined();
		for (const wrong of [{ turnover: '-1' }, { turnover: 'lots' }, { state: '1' }, { day: 'soon' }])
			expect(RegistrationChecksQuery.safeParse({ turnover: '1', day: '2026-05-08', ...wrong }).success).toBe(
				false,
			);
	});

	it('reads a profile saved before these fields, and never takes them from a profile save', () => {
		const profile = CompanyProfile.parse({});
		expect(profile.yearTurnovers).toBeUndefined();
		expect(profile.booksStartConfirmedAt).toBeUndefined();
		const write = CompanyProfileWrite.parse({
			booksStartOn: '2025-04-01',
			booksStartConfirmedAt: '2026-01-01T00:00:00.000Z',
			yearTurnovers: [turnover],
		});
		expect(write.booksStartOn).toBe('2025-04-01');
		expect('booksStartConfirmedAt' in write).toBe(false);
		expect('yearTurnovers' in write).toBe(false);
	});

	it('states and confirms the books start day', () => {
		expect(
			BooksStartState.parse({
				booksStartOn: null,
				confirmedAt: null,
				proposed: '2025-04-01',
				basis: 'opening_balances',
				earliestEntryOn: '2025-04-02',
				openingBalancesOn: '2025-03-31',
			}).basis,
		).toBe('opening_balances');
		expect(BooksStartConfirm.safeParse({ booksStartOn: '2025-04-01', expectedUpdatedAt: null }).success).toBe(true);
	});
});
