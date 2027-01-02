import { describe, expect, it } from 'vitest';

import {
	DEFAULT_SERIES,
	GovCorrectionDecisionWrite,
	GovCorrectionListQuery,
	GovCorrectionPaymentWrite,
	GovCorrectionPeriod,
	GovCorrectionWrite,
	ReportLine,
	ReportTemplateContent,
	StatementNote,
} from '../src/index';

/** Government corrections (E7, E9, E10, 19 Dec 2026): the shapes the register and the statements read. */
describe('government corrections contracts', () => {
	const write = {
		tax: 'income_tax',
		form: 'assessment_order',
		period: { kind: 'year', year: '2023-24' },
		foundBy: 'department',
		order: { date: '2026-11-12', reference: 'DIN on file' },
		whatWasWrong: 'Cash deposits of ₹4,00,000 not explained',
		demand: { taxPaise: 12_000_000, interestPaise: 4_320_000, penaltyPaise: 6_000_000 },
		locationId: 'loc_kol',
	};

	it('fills a correction’s defaults: open, no return, no appeal, each part nought unless given', () => {
		expect(GovCorrectionWrite.parse(write)).toMatchObject({
			status: 'open',
			returnType: null,
			appeal: null,
			version: null,
			demand: { taxPaise: 12_000_000, lateFeePaise: 0 },
		});
	});

	it('refuses a period, an amount or a status that cannot be', () => {
		expect(GovCorrectionPeriod.safeParse({ kind: 'month', month: '2025-13' }).success).toBe(false);
		expect(GovCorrectionPeriod.safeParse({ kind: 'quarter', year: '2026-27', quarter: 5 }).success).toBe(false);
		expect(GovCorrectionPeriod.safeParse({ kind: 'year', year: 'FY26' }).success).toBe(false);
		expect(GovCorrectionPeriod.parse({ kind: 'year', year: '2026' })).toEqual({ kind: 'year', year: '2026' });
		// Two years that don't follow each other name no year. One saved so before is still read.
		const about = (period: object) => GovCorrectionWrite.safeParse({ ...write, period }).success;
		expect(about({ kind: 'year', year: '2026-99' })).toBe(false);
		expect(about({ kind: 'quarter', year: '2026-28', quarter: 1 })).toBe(false);
		expect(about({ kind: 'quarter', year: '1999-00', quarter: 1 })).toBe(true);
		expect(about({ kind: 'year', year: '2026' })).toBe(true);
		expect(GovCorrectionPeriod.safeParse({ kind: 'year', year: '2026-99' }).success).toBe(true);
		expect(GovCorrectionWrite.safeParse({ ...write, status: 'paid' }).success).toBe(false);
		expect(GovCorrectionWrite.safeParse({ ...write, demand: { taxPaise: -1 } }).success).toBe(false);
		expect(GovCorrectionWrite.safeParse({ ...write, whatWasWrong: ' ' }).success).toBe(false);
	});

	it('reads a payment, a decision and the list’s query with their defaults', () => {
		expect(
			GovCorrectionPaymentWrite.parse({
				kind: 'protest',
				split: { taxPaise: 2_400_000 },
				challan: ' BSR 0510308 / 00412 ',
				paidOn: '2026-12-06',
				version: 1,
			}),
		).toMatchObject({ challan: 'BSR 0510308 / 00412', refundInterestPaise: 0, bankLedgerId: null });
		expect(
			GovCorrectionPaymentWrite.safeParse({
				kind: 'settle',
				split: {},
				challan: '',
				paidOn: '2026-12-06',
				version: 0,
			}).success,
		).toBe(false);
		expect(GovCorrectionDecisionWrite.parse({ outcome: 'won', decidedOn: '2027-02-10', version: 2 })).toMatchObject(
			{
				reference: '',
				upheld: { taxPaise: 0, interestPaise: 0, lateFeePaise: 0, penaltyPaise: 0 },
			},
		);
		expect(GovCorrectionListQuery.parse({ page: '2' })).toEqual({
			filter: 'all',
			search: '',
			page: 2,
			pageSize: 25,
		});
	});

	it('numbers corrections in their own GC series', () => {
		expect(DEFAULT_SERIES.govCorrection).toEqual({
			prefix: 'GC',
			separator: '/',
			includeFinancialYear: true,
			digits: 4,
			reset: 'fy',
		});
	});

	it('lets a layout leave sources to another line, note a line by period, and carry a contingent note', () => {
		expect(
			ReportLine.parse({
				key: 'other',
				label: 'Other expenses',
				except: [{ kind: 'group', key: 'prior_period_items' }],
				noteRows: 'periods',
			}),
		).toMatchObject({ except: [{ kind: 'group', key: 'prior_period_items' }], noteRows: 'periods' });
		expect(ReportLine.parse({ key: 'xy', label: 'X' })).not.toHaveProperty('except');
		expect(
			ReportTemplateContent.parse({ kind: 'report', contingentNote: 'Contingent liabilities' }).contingentNote,
		).toBe('Contingent liabilities');
		expect(
			StatementNote.parse({
				number: 9,
				key: 'contingent',
				title: 'Contingent liabilities',
				kind: 'contingent',
				rows: [],
				paise: 0,
				openingOn: null,
			}).kind,
		).toBe('contingent');
	});
});
