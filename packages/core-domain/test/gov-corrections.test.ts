import type { GovCorrection, GovCorrectionPayment, GovCorrectionSplit } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { kindEffects } from '../src/company/company-rules';
import {
	addSplits,
	belongsToLabel,
	contingentRows,
	correctionFigures,
	correctionNarration,
	correctionProblems,
	decisionPosting,
	decisionProblems,
	disputable,
	disputedAsAt,
	GOV_CORRECTION_CHART_LEDGERS,
	GOV_CORRECTION_LEDGERS,
	partRole,
	paymentPosting,
	paymentProblems,
	periodEnd,
	periodLabel,
	priorPeriodRows,
	PRIOR_PERIOD_GROUP,
	splitTotal,
	statusAfter,
	upheldSplit,
} from '../src/gov-corrections/gov-correction-rules';

/** Government corrections (brief "Refunds, fees and draft entries" round 3, E7/E9/E10, approved 19 Dec 2026). */

const split = (taxPaise = 0, interestPaise = 0, lateFeePaise = 0, penaltyPaise = 0): GovCorrectionSplit => ({
	taxPaise,
	interestPaise,
	lateFeePaise,
	penaltyPaise,
});
const ZERO = split();
const firm = kindEffects('partnership');
const proprietor = kindEffects('proprietorship');

/** The picture's sample: the FY 2023-24 assessment order, ₹2,23,200 split into tax, interest and penalty, under appeal. */
const sample = (over: Partial<GovCorrection> = {}): GovCorrection => ({
	id: 'gc_1',
	number: 'GC/26-27/0001',
	tax: 'income_tax',
	form: 'assessment_order',
	period: { kind: 'year', year: '2023-24' },
	returnType: null,
	foundBy: 'department',
	order: { date: '2026-11-12', reference: 'DIN on file' },
	whatWasWrong: 'Cash deposits of ₹4,00,000 not explained',
	demand: split(12_000_000, 4_320_000, 0, 6_000_000),
	status: 'under_appeal',
	appeal: { filedOn: '2026-12-05', note: 'the share the law asks paid under protest' },
	locationId: 'loc_kol',
	payments: [],
	decision: null,
	version: 0,
	createdAt: '2026-11-14T10:00:00.000Z',
	createdBy: 'adm_accountant',
	updatedAt: '2026-11-14T10:00:00.000Z',
	updatedBy: 'adm_accountant',
	...over,
});
const payment = (over: Partial<GovCorrectionPayment> = {}): GovCorrectionPayment => ({
	id: 'gcp_1',
	kind: 'protest',
	against: 'demand',
	split: split(2_400_000, 864_000, 0, 1_200_000),
	refundInterestPaise: 0,
	challan: 'BSR 0510308 / 00412',
	paidOn: '2026-12-06',
	bankLedgerId: 'led_hdfc',
	journalVoucherId: 'jv_412',
	journalNumber: 'JV/26-27/000412',
	narration: 'Paid under protest against the FY 2023-24 assessment order (GC/26-27/0001)',
	lines: [
		{
			ledgerId: 'led_protest',
			role: 'tax_paid_under_protest',
			locationId: 'loc_kol',
			debitPaise: 4_464_000,
			creditPaise: 0,
		},
		{ ledgerId: 'led_hdfc', role: 'bank', locationId: 'loc_kol', debitPaise: 0, creditPaise: 4_464_000 },
	],
	at: '2026-12-06T09:00:00.000Z',
	by: 'adm_owner',
	...over,
});
const protested = (over: Partial<GovCorrection> = {}) => sample({ payments: [payment()], ...over });
const decided = (upheld: GovCorrectionSplit, more: GovCorrectionPayment[] = []) =>
	protested({
		payments: [payment(), ...more],
		decision: {
			outcome: 'partly',
			decidedOn: '2027-02-10',
			reference: 'CIT(A) order 41',
			upheld,
			journalVoucherId: 'jv_500',
			journalNumber: 'JV/26-27/000500',
			narration: '',
			lines: [],
			at: '2027-02-10T09:00:00.000Z',
			by: 'adm_owner',
		},
	});

describe('periods and names', () => {
	it('names a year, a quarter and a month, with the return when there is one', () => {
		expect(periodLabel({ kind: 'year', year: '2023-24' })).toBe('FY 2023-24');
		expect(periodLabel({ kind: 'quarter', year: '2026-27', quarter: 2 })).toBe('Q2 2026-27');
		expect(periodLabel({ kind: 'month', month: '2025-10' })).toBe('Oct 2025');
		expect(belongsToLabel({ period: { kind: 'month', month: '2025-10' }, returnType: 'GSTR-1' })).toBe(
			'Oct 2025 · GSTR-1',
		);
		expect(belongsToLabel({ period: { kind: 'year', year: '2023-24' }, returnType: null })).toBe('FY 2023-24');
	});

	it('ends a period on its last day by the company’s own year start', () => {
		expect(periodEnd({ kind: 'year', year: '2023-24' }, 4)).toBe('2024-03-31');
		expect(periodEnd({ kind: 'year', year: '2026' }, 1)).toBe('2026-12-31');
		expect(periodEnd({ kind: 'quarter', year: '2026-27', quarter: 2 }, 4)).toBe('2026-09-30');
		expect(periodEnd({ kind: 'quarter', year: '2026-27', quarter: 4 }, 4)).toBe('2027-03-31');
		expect(periodEnd({ kind: 'month', month: '2024-02' }, 4)).toBe('2024-02-29');
	});

	it('adds splits part by part', () => {
		expect(addSplits(split(1, 2, 3, 4), split(10, 20, 30, 40))).toEqual(split(11, 22, 33, 44));
		expect(splitTotal(split(1, 2, 3, 4))).toBe(10);
	});

	it('ships the register’s ledgers and group as chart data, each playing its own role', () => {
		expect(PRIOR_PERIOD_GROUP).toMatchObject({ key: 'prior_period_items', parentKey: 'indirect_expenses' });
		expect(GOV_CORRECTION_CHART_LEDGERS).toHaveLength(GOV_CORRECTION_LEDGERS.length);
		expect(GOV_CORRECTION_CHART_LEDGERS[0]).toEqual({
			key: 'tax_earlier_years',
			name: 'Tax for earlier years',
			groupKey: 'prior_period_items',
			handPosting: true,
			roles: ['tax_earlier_years'],
			ruleSetCode: null,
			source: '',
		});
	});
});

describe('figures', () => {
	it('keeps the disputed rest as the contingent liability while the appeal runs', () => {
		const figures = correctionFigures(protested());
		expect(figures.protest).toEqual(split(2_400_000, 864_000, 0, 1_200_000));
		expect(figures.disputed).toEqual(split(9_600_000, 3_456_000, 0, 4_800_000));
		expect(splitTotal(figures.disputed)).toBe(17_856_000);
		expect(figures).toMatchObject({ leftPaise: 0, payablePaise: 0, refundDuePaise: 0 });
	});

	it('counts what is left to pay outside an appeal, and nothing once closed', () => {
		const open = sample({
			status: 'open',
			appeal: null,
			payments: [payment({ kind: 'settle', split: split(12_000_000) })],
		});
		expect(correctionFigures(open)).toMatchObject({ leftPaise: 10_320_000, disputed: ZERO });
		expect(correctionFigures({ ...open, status: 'closed' }).leftPaise).toBe(0);
	});

	it('after the decision: what is still to pay, and what is still to come back', () => {
		const owes = decided(split(12_000_000, 4_320_000));
		expect(correctionFigures(owes)).toMatchObject({ payablePaise: 11_856_000, refundDuePaise: 0, disputed: ZERO });
		const paidRest = decided(split(12_000_000, 4_320_000), [
			payment({ id: 'gcp_2', kind: 'settle', against: 'decision', split: split(11_856_000) }),
		]);
		expect(correctionFigures(paidRest).payablePaise).toBe(0);
		const back = decided(split(1_000_000));
		expect(correctionFigures(back)).toMatchObject({ payablePaise: 0, refundDuePaise: 3_464_000 });
		const refunded = decided(split(1_000_000), [
			payment({ id: 'gcp_3', kind: 'refund', against: 'decision', split: split(3_464_000) }),
		]);
		expect(correctionFigures(refunded).refundDuePaise).toBe(0);
	});

	it('what may be disputed is the demand less what was paid towards it', () => {
		const partPaid = sample({ payments: [payment({ kind: 'settle', split: split(0, 4_320_000) })] });
		expect(disputable(partPaid)).toEqual(split(12_000_000, 0, 0, 6_000_000));
		expect(upheldSplit('upheld', disputable(partPaid), ZERO)).toEqual(split(12_000_000, 0, 0, 6_000_000));
		expect(upheldSplit('won', disputable(partPaid), split(1))).toEqual(ZERO);
		expect(upheldSplit('partly', disputable(partPaid), split(5))).toEqual(split(5));
	});
});

describe('contingent liabilities (E10)', () => {
	it('holds the disputed rest from the day the appeal is filed until the decision', () => {
		const c = protested();
		expect(disputedAsAt(c, '2026-12-04')).toBe(0);
		expect(disputedAsAt(c, '2026-12-05')).toBe(22_320_000);
		expect(disputedAsAt(c, '2027-03-31')).toBe(17_856_000);
		const done = decided(ZERO);
		expect(disputedAsAt(done, '2027-02-09')).toBe(17_856_000);
		expect(disputedAsAt(done, '2027-02-10')).toBe(0);
		expect(disputedAsAt(sample({ appeal: null, status: 'open' }), '2027-03-31')).toBe(0);
		expect(disputedAsAt(sample({ status: 'open' }), '2027-03-31')).toBe(0);
	});

	it('lists each demand under appeal on the day, largest first, at the locations covered', () => {
		const second = protested({
			id: 'gc_5',
			number: 'GC/26-27/0005',
			tax: 'gst',
			form: 'demand_order',
			period: { kind: 'month', month: '2025-10' },
			order: null,
			payments: [],
			demand: split(100),
		});
		const tied = { ...second, id: 'gc_6', number: 'GC/26-27/0004' };
		const elsewhere = { ...second, id: 'gc_7', number: 'GC/26-27/0007', locationId: 'loc_far' };
		const none = sample({ id: 'gc_8', appeal: null, status: 'open' });
		expect(
			contingentRows([second, protested(), tied, elsewhere, none], '2027-03-31', new Set(['loc_kol'])),
		).toEqual([
			{
				label: 'GC/26-27/0001 · Income tax, FY 2023-24: assessment order of 12 Nov 2026, under appeal',
				paise: 17_856_000,
			},
			{ label: 'GC/26-27/0004 · GST, Oct 2025: demand order, under appeal', paise: 100 },
			{ label: 'GC/26-27/0005 · GST, Oct 2025: demand order, under appeal', paise: 100 },
		]);
		expect(contingentRows([elsewhere], '2027-03-31', null)).toHaveLength(1);
	});
});

describe('prior-period items (E9)', () => {
	const posted = (over: Partial<GovCorrection>) =>
		sample({
			status: 'paid',
			appeal: null,
			payments: [
				payment({
					kind: 'settle',
					paidOn: '2026-11-20',
					lines: [
						{
							ledgerId: 'led_gst_ep',
							role: 'gst_earlier_periods',
							locationId: 'loc_kol',
							debitPaise: 1_800_000,
							creditPaise: 0,
						},
						{
							ledgerId: 'led_int',
							role: 'interest_on_taxes',
							locationId: 'loc_kol',
							debitPaise: 243_000,
							creditPaise: 0,
						},
						{
							ledgerId: 'led_hdfc',
							role: 'bank',
							locationId: 'loc_kol',
							debitPaise: 0,
							creditPaise: 2_043_000,
						},
					],
				}),
			],
			...over,
		});

	it('lists what the register posted to the line’s ledgers in the period, one row per correction', () => {
		const october = posted({
			id: 'gc_2',
			number: 'GC/26-27/0002',
			tax: 'gst',
			form: 'drc03',
			order: null,
			period: { kind: 'month', month: '2025-10' },
			returnType: 'GSTR-1',
		});
		const decidedOne = decided(split(500));
		decidedOne.decision = {
			...(decidedOne.decision as NonNullable<GovCorrection['decision']>),
			lines: [
				{
					ledgerId: 'led_gst_ep',
					role: 'gst_earlier_periods',
					locationId: 'loc_kol',
					debitPaise: 500,
					creditPaise: 0,
				},
				{
					ledgerId: 'led_gst_ep',
					role: 'gst_earlier_periods',
					locationId: 'loc_far',
					debitPaise: 900,
					creditPaise: 0,
				},
			],
		};
		const outside = posted({ id: 'gc_9', number: 'GC/26-27/0009' });
		(outside.payments[0] as GovCorrectionPayment).paidOn = '2027-05-01';
		const rows = priorPeriodRows(
			[decidedOne, october, outside],
			new Set(['led_gst_ep']),
			{ from: '2026-04-01', to: '2027-03-31' },
			new Set(['loc_kol']),
		);
		expect(rows).toEqual([
			{ label: 'FY 2023-24 · GC/26-27/0001', paise: 500 },
			{ label: 'Oct 2025 · GSTR-1 · GC/26-27/0002', paise: 1_800_000 },
		]);
		expect(
			priorPeriodRows([decidedOne], new Set(['led_gst_ep']), { from: '2027-01-01', to: '2027-03-31' }, null),
		).toEqual([{ label: 'FY 2023-24 · GC/26-27/0001', paise: 1_400 }]);
	});
});

describe('entries', () => {
	it('sends a proprietor’s income tax to drawings, and each part to its own ledger otherwise', () => {
		expect(partRole('income_tax', 'taxPaise', proprietor)).toBe('drawings');
		expect(partRole('income_tax', 'penaltyPaise', proprietor)).toBe('drawings');
		expect(partRole('income_tax', 'taxPaise', firm)).toBe('tax_earlier_years');
		expect(partRole('gst', 'taxPaise', proprietor)).toBe('gst_earlier_periods');
		expect(partRole('tds', 'taxPaise', firm)).toBe('tds_earlier_periods');
		expect(partRole('gst', 'interestPaise', firm)).toBe('interest_on_taxes');
		expect(partRole('tds', 'lateFeePaise', firm)).toBe('late_fees');
		expect(partRole('gst', 'penaltyPaise', firm)).toBe('penalties');
	});

	it('names the period and the correction in every narration', () => {
		const order = sample();
		const filed = sample({
			form: 'drc03',
			tax: 'gst',
			period: { kind: 'month', month: '2025-10' },
			number: 'GC/26-27/0002',
		});
		expect(correctionNarration(order, { kind: 'protest', against: 'demand' })).toBe(
			'Paid under protest against the FY 2023-24 assessment order (GC/26-27/0001)',
		);
		expect(correctionNarration(order, { kind: 'settle', against: 'demand' })).toBe(
			'Paid against the FY 2023-24 assessment order (GC/26-27/0001)',
		);
		expect(correctionNarration(filed, { kind: 'settle', against: 'demand' })).toBe(
			'Paid with the DRC-03 for Oct 2025 (GC/26-27/0002)',
		);
		expect(correctionNarration(order, { kind: 'settle', against: 'decision' })).toBe(
			'Paid what the appeal decided on the FY 2023-24 assessment order (GC/26-27/0001)',
		);
		expect(correctionNarration(order, { kind: 'refund', against: 'decision' })).toBe(
			'Refund of the amount paid under protest against the FY 2023-24 assessment order (GC/26-27/0001)',
		);
		expect(correctionNarration(order, { decision: 'upheld' })).toBe(
			'Appeal decided, demand upheld: the FY 2023-24 assessment order (GC/26-27/0001)',
		);
		expect(correctionNarration(order, { decision: 'won' })).toContain('appeal won');
		expect(correctionNarration(order, { decision: 'partly' })).toContain('partly upheld');
	});

	it('posts a payment of the demand part by part, under protest whole, and after the decision against what it left', () => {
		const base = { challan: '25111900012345', refundInterestPaise: 0, bankLedgerId: 'led_hdfc' };
		const drc03 = sample({ tax: 'gst', form: 'drc03', period: { kind: 'month', month: '2025-10' } });
		expect(
			paymentPosting(
				drc03,
				{ ...base, kind: 'settle', against: 'demand', split: split(1_800_000, 243_000) },
				firm,
			),
		).toEqual([
			{
				ledger: { role: 'gst_earlier_periods' },
				debitPaise: 1_800_000,
				creditPaise: 0,
				narration: 'Tax for Oct 2025 · GC/26-27/0001',
			},
			{
				ledger: { role: 'interest_on_taxes' },
				debitPaise: 243_000,
				creditPaise: 0,
				narration: 'Interest for Oct 2025 · GC/26-27/0001',
			},
			{
				ledger: { id: 'led_hdfc' },
				debitPaise: 0,
				creditPaise: 2_043_000,
				narration: 'Challan 25111900012345 · GC/26-27/0001',
			},
		]);
		expect(
			paymentPosting(sample(), { ...base, kind: 'protest', against: 'demand', split: split(4_464_000) }, firm),
		).toEqual([
			{
				ledger: { role: 'tax_paid_under_protest' },
				debitPaise: 4_464_000,
				creditPaise: 0,
				narration: 'Under protest for FY 2023-24 · GC/26-27/0001',
			},
			{
				ledger: { id: 'led_hdfc' },
				debitPaise: 0,
				creditPaise: 4_464_000,
				narration: 'Challan 25111900012345 · GC/26-27/0001',
			},
		]);
		expect(
			paymentPosting(sample(), { ...base, kind: 'settle', against: 'decision', split: split(100) }, firm),
		).toEqual([
			{
				ledger: { role: 'tax_demands_payable' },
				debitPaise: 100,
				creditPaise: 0,
				narration: 'Demand for FY 2023-24 · GC/26-27/0001',
			},
			{
				ledger: { id: 'led_hdfc' },
				debitPaise: 0,
				creditPaise: 100,
				narration: 'Challan 25111900012345 · GC/26-27/0001',
			},
		]);
	});

	it('takes a refund off Tax refunds due, with its interest as income (a proprietor’s income tax: drawings)', () => {
		const refund = {
			kind: 'refund' as const,
			against: 'decision' as const,
			challan: 'RF-77',
			bankLedgerId: 'led_hdfc',
		};
		expect(paymentPosting(sample(), { ...refund, split: split(3_000), refundInterestPaise: 120 }, firm)).toEqual([
			{
				ledger: { id: 'led_hdfc' },
				debitPaise: 3_120,
				creditPaise: 0,
				narration: 'Refund RF-77 · GC/26-27/0001',
			},
			{
				ledger: { role: 'tax_refund_due' },
				debitPaise: 0,
				creditPaise: 3_000,
				narration: 'Refund for FY 2023-24 · GC/26-27/0001',
			},
			{
				ledger: { role: 'interest_on_tax_refunds' },
				debitPaise: 0,
				creditPaise: 120,
				narration: 'Interest on the refund for FY 2023-24 · GC/26-27/0001',
			},
		]);
		expect(paymentPosting(sample(), { ...refund, split: ZERO, refundInterestPaise: 50 }, proprietor)).toEqual([
			{ ledger: { id: 'led_hdfc' }, debitPaise: 50, creditPaise: 0, narration: 'Refund RF-77 · GC/26-27/0001' },
			{
				ledger: { role: 'drawings' },
				debitPaise: 0,
				creditPaise: 50,
				narration: 'Interest on the refund for FY 2023-24 · GC/26-27/0001',
			},
		]);
		expect(paymentPosting(sample(), { ...refund, split: split(10), refundInterestPaise: 0 }, firm)).toHaveLength(2);
	});

	it('books what the decision keeps against the protest money, the rest to pay or to come back', () => {
		const protest = split(2_400_000, 864_000, 0, 1_200_000);
		const upheld = decisionPosting(sample(), split(9_600_000, 3_456_000, 0, 4_800_000), protest, firm);
		expect(upheld.map((l) => [l.ledger, l.debitPaise, l.creditPaise])).toEqual([
			[{ role: 'tax_earlier_years' }, 9_600_000, 0],
			[{ role: 'interest_on_taxes' }, 3_456_000, 0],
			[{ role: 'penalties' }, 4_800_000, 0],
			[{ role: 'tax_paid_under_protest' }, 0, 4_464_000],
			[{ role: 'tax_demands_payable' }, 0, 13_392_000],
		]);
		const won = decisionPosting(sample(), ZERO, protest, firm);
		expect(won.map((l) => [l.ledger, l.debitPaise, l.creditPaise])).toEqual([
			[{ role: 'tax_paid_under_protest' }, 0, 4_464_000],
			[{ role: 'tax_refund_due' }, 4_464_000, 0],
		]);
		expect(decisionPosting(sample(), split(4_464_000), protest, firm)).toHaveLength(2);
		expect(decisionPosting(sample(), ZERO, ZERO, firm)).toEqual([]);
		expect(decisionPosting(sample(), split(10), ZERO, proprietor).map((l) => l.ledger)).toEqual([
			{ role: 'drawings' },
			{ role: 'tax_demands_payable' },
		]);
	});
});

describe('refusals and status', () => {
	const today = '2026-12-19';
	const write = (over: Partial<Parameters<typeof correctionProblems>[0]> = {}) => {
		const { id, number, payments, decision, version, createdAt, createdBy, updatedAt, updatedBy, ...rest } =
			sample();
		void [id, number, payments, decision, version, createdAt, createdBy, updatedAt, updatedBy];
		return { ...rest, ...over } as Parameters<typeof correctionProblems>[0];
	};

	it('records a correction only as the law and the order allow', () => {
		expect(correctionProblems(write(), today)).toEqual([]);
		expect(correctionProblems(write({ form: 'drc03' }), today)).toEqual(['gc_form_tax', 'gc_appeal_needs_order']);
		expect(correctionProblems(write({ order: null }), today)).toEqual(['gc_order_needed']);
		expect(
			correctionProblems(
				write({ order: { date: '2026-12-20', reference: '' }, appeal: { filedOn: '2026-12-21', note: '' } }),
				today,
			),
		).toEqual(['gc_order_in_future', 'gc_appeal_in_future']);
		expect(correctionProblems(write({ demand: ZERO }), today)).toEqual(['gc_demand_empty']);
		expect(correctionProblems(write({ appeal: null }), today)).toEqual(['gc_appeal_needed']);
		expect(correctionProblems(write({ appeal: { filedOn: '2026-11-01', note: '' } }), today)).toEqual([
			'gc_appeal_before_order',
		]);
		expect(
			correctionProblems(write({ status: 'open', appeal: null, form: 'revised_itr', order: null }), today),
		).toEqual([]);
	});

	it('changes one only where its payments and decision allow', () => {
		const before = protested();
		expect(correctionProblems(write(), today, before)).toEqual([]);
		expect(correctionProblems(write(), today, decided(ZERO))).toContain('gc_decided');
		expect(correctionProblems(write({ locationId: 'loc_far' }), today, before)).toEqual(['gc_location_posted']);
		expect(correctionProblems(write({ tax: 'tds' }), today, before)).toEqual(['gc_tax_posted']);
		expect(correctionProblems(write({ demand: split(1_000_000, 4_320_000, 0, 6_000_000) }), today, before)).toEqual(
			['gc_demand_below_paid'],
		);
		expect(correctionProblems(write({ status: 'open', appeal: null }), today, before)).toEqual([
			'gc_appeal_protest_held',
		]);
		expect(correctionProblems(write({ locationId: 'loc_far', tax: 'tds' }), today, sample())).toEqual([]);
		expect(correctionProblems(write({ status: 'open' }), today, sample())).toEqual([]);
	});

	it('reads paid once the demand is met, and closed once a decision is settled', () => {
		const open = sample({ status: 'open', appeal: null });
		expect(statusAfter(open)).toBe('open');
		expect(statusAfter({ ...open, payments: [payment({ kind: 'settle', split: open.demand })] })).toBe('paid');
		expect(statusAfter(protested())).toBe('under_appeal');
		expect(statusAfter({ ...open, status: 'closed' })).toBe('closed');
		expect(statusAfter(decided(split(12_000_000)))).toBe('open');
		expect(statusAfter(decided(split(4_464_000)))).toBe('closed');
	});

	it('refuses a payment that does not fit where the correction stands', () => {
		const pay = (over: Partial<Parameters<typeof paymentProblems>[1]> = {}) => ({
			kind: 'protest' as const,
			paidOn: '2026-12-06',
			split: split(100),
			refundInterestPaise: 0,
			...over,
		});
		expect(paymentProblems(protested(), pay(), today)).toEqual([]);
		expect(paymentProblems(protested({ status: 'closed' }), pay(), today)).toEqual([
			'gc_closed',
			'gc_protest_needs_appeal',
		]);
		expect(paymentProblems(protested(), pay({ paidOn: '2026-12-20' }), today)).toEqual(['gc_paid_in_future']);
		expect(paymentProblems(protested(), pay({ split: ZERO }), today)).toEqual(['gc_payment_empty']);
		expect(paymentProblems(protested(), pay({ split: split(12_000_000) }), today)).toEqual(['gc_over_demand']);
		const open = sample({ status: 'open', appeal: null });
		expect(paymentProblems(open, pay({ kind: 'settle', split: open.demand }), today)).toEqual([]);
		expect(paymentProblems(open, pay({ kind: 'settle', split: split(0, 0, 1) }), today)).toEqual([
			'gc_over_demand',
		]);
		const owes = decided(split(12_000_000, 4_320_000));
		expect(
			paymentProblems(
				owes,
				pay({ kind: 'settle', paidOn: '2027-02-11', split: split(11_856_000) }),
				'2027-03-01',
			),
		).toEqual([]);
		expect(
			paymentProblems(
				owes,
				pay({ kind: 'settle', paidOn: '2027-02-09', split: split(11_856_001) }),
				'2027-03-01',
			),
		).toEqual(['gc_paid_before_decision', 'gc_over_payable']);
		expect(paymentProblems(owes, pay({ paidOn: '2027-02-11' }), '2027-03-01')).toEqual(['gc_protest_needs_appeal']);
		expect(paymentProblems(owes, pay({ kind: 'refund', paidOn: '2027-02-11' }), '2027-03-01')).toEqual([
			'gc_no_refund_due',
			'gc_over_refund',
		]);
		const back = decided(split(1_000_000));
		expect(
			paymentProblems(
				back,
				pay({ kind: 'refund', paidOn: '2027-02-11', split: ZERO, refundInterestPaise: 9 }),
				'2027-03-01',
			),
		).toEqual([]);
		expect(paymentProblems(open, pay({ kind: 'refund' }), today)).toEqual(['gc_no_refund_due', 'gc_over_refund']);
	});

	it('records a decision only on an appeal, on or after its filing, keeping no more than was disputed', () => {
		const decide = (over: Partial<Parameters<typeof decisionProblems>[1]> = {}) => ({
			outcome: 'partly' as const,
			decidedOn: '2026-12-10',
			upheld: split(100),
			...over,
		});
		expect(decisionProblems(protested(), decide(), today)).toEqual([]);
		expect(decisionProblems(decided(ZERO), decide(), today)).toEqual(['gc_not_under_appeal']);
		expect(decisionProblems(sample({ status: 'open', appeal: null }), decide(), today)).toEqual([
			'gc_not_under_appeal',
		]);
		expect(decisionProblems(protested(), decide({ decidedOn: '2026-12-20' }), today)).toEqual([
			'gc_decided_in_future',
		]);
		expect(decisionProblems(protested(), decide({ decidedOn: '2026-12-01' }), today)).toEqual([
			'gc_decided_before_appeal',
		]);
		expect(decisionProblems(protested(), decide({ upheld: split(0, 0, 1) }), today)).toEqual([
			'gc_upheld_over_demand',
		]);
		expect(decisionProblems(protested(), decide({ outcome: 'upheld', upheld: split(0, 0, 1) }), today)).toEqual([]);
	});
});
