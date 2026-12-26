import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { GstReturnCredit } from '@saha-textile/contracts';
import { GST_LAW, LAW_YEARS, type CreditByReturn } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { PERMISSIONS_KEY } from '../src/auth/session.guard';
import { GstLapsedCreditController } from '../src/gst/gst-lapsed-credit.controller';
import { GstLapsedCreditService } from '../src/gst/gst-lapsed-credit.service';
import { inputTaxDocuments, type TestInputTax } from './input-tax-documents';

/**
 * Audit 2 C-07: credit the books took and can no longer claim under s.16(4) — never claimed by the day the claim ended,
 * or claimed in a GSTR-3B filed after it — by GSTIN and GST year, and its write-off, one journal per bill, dated in the
 * first month still open for input tax.
 */

const RANG = '27aakfr1234m1z5';
const NOW = new Date('2025-12-15T06:00:00.000Z');
const LOCATIONS = [
	{ id: 'loc_wh', active: true, warehouse: true, shipsOnline: true, createdAt: '2024-01-01' },
	{ id: 'loc_tr', active: true, warehouse: false, shipsOnline: false, createdAt: '2024-01-02' },
];
const purchase = (id: string, over: Record<string, unknown> = {}) => ({
	id,
	number: `PE/24-25/${id}`,
	locationId: 'loc_wh',
	itcClaimable: true,
	supplierGstin: RANG,
	supplierName: 'Rang Textiles',
	billNumber: `B-${id}`,
	billDate: '2024-06-10',
	goodsReceivedOn: over['billDate'] ?? '2024-06-10',
	totals: { taxableINR: 100, igstINR: 18, cgstINR: 0, sgstINR: 0 },
	...over,
});
const expense = (id: string, over: Record<string, unknown> = {}) => ({
	id,
	number: `EB/24-25/${id}`,
	locationId: 'loc_wh',
	supplierGstin: RANG,
	supplierName: 'Rang Textiles',
	billNumber: `E-${id}`,
	billDate: '2024-07-01',
	taxableINR: 1_000,
	igstINR: 0,
	cgstINR: 90,
	sgstINR: 90,
	blockedTaxINR: 0,
	...over,
});
/** A bill's whole credit as an approved return's list claims it. */
const claimed = (number: string, date: string): GstReturnCredit => ({
	why: 'claimed',
	supplierGstin: RANG.toUpperCase(),
	supplierName: 'Rang Textiles',
	number,
	date,
	billId: null,
	tax: { igst: 1_800, cgst: 0, sgst: 0 },
});

function build(
	options: {
		registration?: unknown;
		booksStartOn?: string | null;
		here?: string[];
		entries?: unknown[];
		expenseBills?: unknown[];
		filings?: unknown[];
		/** What the GSTIN's approved GSTR-3Bs claimed. */
		returns?: CreditByReturn[];
		vouchers?: Record<string, { id: string; number: string }>;
		closed?: string[];
		law?: unknown[];
		/** Fee invoices, petty cash bills and branch invoices. */
		books?: Omit<TestInputTax, 'places'>;
	} = {},
) {
	const posted: unknown[] = [];
	const ledger = {
		post: vi.fn(async (request: { idempotencyKey: string }, _context: unknown, _by: string | null) => {
			posted.push(request);
			return { id: `jv_${posted.length}`, number: `JV/25-26/00000${posted.length}` };
		}),
		ensureRoleLedger: vi.fn(async (role: string) => `led_${role}`),
		voucherByKey: vi.fn(async (key: string) => options.vouchers?.[key] ?? null),
		closedForInputTax: vi.fn(async () => new Set(options.closed ?? [])),
	};
	const transactions = {
		withTransaction: vi.fn(async <T>(work: (context: unknown) => Promise<T>) => work({ session: 'tx' })),
	};
	const entries = { postedBetween: vi.fn(async () => options.entries ?? []) };
	const expenseBills = { list: vi.fn(async () => options.expenseBills ?? []) };
	const service = new GstLapsedCreditService(
		{
			getRegistration: async (id: string) =>
				'registration' in options
					? options.registration
					: id === 'reg_wb'
						? { id: 'reg_wb', gstin: '19DBYPS6736R1ZZ', stateCode: '19', terms: [] }
						: null,
			getProfile: async () => ({ booksStartOn: 'booksStartOn' in options ? options.booksStartOn : '2024-04-01' }),
		} as never,
		{ list: async () => options.filings ?? [] } as never,
		{ of: async () => options.returns ?? [] },
		inputTaxDocuments({
			places: { under: async () => ({ here: new Set(options.here ?? ['loc_wh']), all: LOCATIONS }) },
			entries,
			expenseBills,
			...options.books,
		}),
		{ ruleSetEntries: async () => options.law ?? [...GST_LAW.entries, ...LAW_YEARS.entries] } as never,
		ledger as never,
		transactions as never,
	);
	return { service, ledger, entries, expenseBills, transactions };
}

describe('credit lost under s.16(4), by GSTIN and GST year', () => {
	it('lists purchases and expense bills never claimed once their claim ended, with each year’s total', async () => {
		const { service, entries, expenseBills } = build({
			entries: [purchase('pe_1'), purchase('pe_new', { billDate: '2025-06-10' })],
			expenseBills: [expense('eb_1')],
		});
		const view = await service.list({ gstRegistrationId: 'reg_wb' }, NOW);
		expect(entries.postedBetween).toHaveBeenCalledWith('2024-04-01', '2025-12-15', true);
		expect(expenseBills.list).toHaveBeenCalledWith({ status: 'posted', from: '2024-04-01', to: '2025-12-15' });
		expect(view.gstin).toBe('19DBYPS6736R1ZZ');
		expect(view.rows).toEqual([
			{
				billId: 'pe_1',
				kind: 'purchase',
				number: 'PE/24-25/pe_1',
				billNumber: 'B-pe_1',
				billDate: '2024-06-10',
				supplierGstin: RANG.toUpperCase(),
				supplierName: 'Rang Textiles',
				gstYear: '2024-25',
				endsOn: '2025-11-30',
				lapsedOn: '2025-12-01',
				reason: 'not_claimed',
				claimedIn: null,
				claimFiledOn: null,
				locationId: 'loc_wh',
				tax: { igst: 1_800, cgst: 0, sgst: 0 },
				voucherId: null,
				voucherNumber: null,
			},
			expect.objectContaining({ billId: 'eb_1', kind: 'expense', tax: { igst: 0, cgst: 9_000, sgst: 9_000 } }),
		]);
		expect(view.years).toEqual([
			{ year: '2024-25', bills: 2, tax: { igst: 1_800, cgst: 9_000, sgst: 9_000 }, writtenOff: 0 },
		]);
	});

	it('reads claims from what the returns claimed and their filing: in time kept, late listed', async () => {
		const { service } = build({
			entries: [purchase('pe_ok'), purchase('pe_late', { billDate: '2024-06-12' })],
			returns: [
				{ months: ['2024-07'], credit: [claimed('B-pe_ok', '2024-06-10')] },
				{ months: ['2025-10'], credit: [claimed('B-pe_late', '2024-06-12')] },
			],
			filings: [
				{ gstRegistrationId: 'reg_wb', returnType: 'GSTR-3B', month: '2024-07', filedOn: '2024-08-20' },
				{ gstRegistrationId: 'reg_wb', returnType: 'GSTR-3B', month: '2025-10', filedOn: '2025-12-02' },
				{ gstRegistrationId: 'reg_other', returnType: 'GSTR-3B', month: '2025-11', filedOn: '2025-12-20' },
				{ gstRegistrationId: 'reg_wb', returnType: 'GSTR-1', month: '2025-10', filedOn: '2025-11-11' },
			],
		});
		const view = await service.list({ gstRegistrationId: 'reg_wb' }, NOW);
		expect(view.rows.map((r) => [r.billId, r.reason, r.claimedIn, r.claimFiledOn])).toEqual([
			['pe_late', 'claimed_late', '2025-10', '2025-12-02'],
		]);
	});

	it('keeps to the GSTIN’s own bills with credit, at the stock location when an entry names none', async () => {
		const { service } = build({
			here: ['loc_wh'],
			entries: [
				purchase('pe_stock', { locationId: null, number: null }),
				purchase('pe_tr', { locationId: 'loc_tr' }),
				purchase('pe_comp', { itcClaimable: false }),
				purchase('pe_unreg', { supplierGstin: null }),
				purchase('pe_nil', { totals: { taxableINR: 100, igstINR: 0, cgstINR: 0, sgstINR: 0 } }),
			],
			expenseBills: [
				expense('eb_tr', { locationId: 'loc_tr' }),
				expense('eb_unreg', { supplierGstin: null }),
				expense('eb_blocked', { cgstINR: 0, sgstINR: 0, number: null }),
				expense('eb_nonum', { number: null }),
			],
		});
		const view = await service.list({ gstRegistrationId: 'reg_wb' }, NOW);
		expect(view.rows.map((r) => [r.billId, r.locationId, r.number])).toEqual([
			['pe_stock', 'loc_wh', ''],
			['eb_nonum', 'loc_wh', ''],
		]);
		// With no stock location at all, an entry naming no location is no GSTIN's.
		const none = build();
		const placesless = new GstLapsedCreditService(
			{
				getRegistration: async () => ({ id: 'reg_wb', gstin: 'G', stateCode: '19', terms: [] }),
				getProfile: async () => ({ booksStartOn: '2024-04-01' }),
			} as never,
			{ list: async () => [] } as never,
			{ of: async () => [] },
			inputTaxDocuments({
				places: { under: async () => ({ here: new Set(['loc_wh']), all: [] }) },
				entries: { postedBetween: async () => [purchase('pe_stock', { locationId: null })] },
			}),
			{ ruleSetEntries: async () => [...GST_LAW.entries, ...LAW_YEARS.entries] } as never,
			none.ledger as never,
			none.transactions as never,
		);
		expect((await placesless.list({ gstRegistrationId: 'reg_wb' }, NOW)).rows).toEqual([]);
	});

	it('lists a provider’s fee invoice and a petty cash bill never claimed (R2-02, R4-14)', async () => {
		const { service } = build({
			books: {
				feeInvoices: [
					{
						id: 'fee_1',
						number: 'CC/06/118',
						date: '2024-06-30',
						supplierName: 'Infibeam Avenues Limited',
						supplierGstin: '27AAACI1234A1Z5',
						interState: true,
						status: 'matched',
						expenseBillId: null,
						lines: [{ what: 'Fees', taxableINR: 2_000, gstINR: 360, how: 'keptFromPayouts' }],
					},
				],
				petty: [
					{
						id: 'pc_1',
						number: 'PC/24-25/000412',
						date: '2024-06-12',
						locationId: 'loc_wh',
						gst: {
							supplierGstin: RANG,
							supplierName: 'Rang Textiles',
							billNumber: 'RP/77',
							billDate: '2024-06-10',
							taxablePaise: 100_000,
							cgstPaise: 9_000,
							sgstPaise: 9_000,
							igstPaise: 0,
							credit: 'claim',
						},
					} as never,
				],
			},
		});
		const view = await service.list({ gstRegistrationId: 'reg_wb' }, NOW);
		expect(view.rows.map((r) => [r.kind, r.billId, r.billNumber, r.locationId, r.tax.igst + r.tax.cgst])).toEqual([
			['petty', 'pc_1', 'RP/77', 'loc_wh', 9_000],
			['fee_invoice', 'fee_1', 'CC/06/118', 'loc_wh', 36_000],
		]);
	});

	it('picks one GST year, and lists nothing without the year’s rule, the books start, or a location', async () => {
		const bills = { entries: [purchase('pe_1'), purchase('pe_2', { billDate: '2023-06-01' })] };
		const { service } = build(bills);
		expect(
			(await service.list({ gstRegistrationId: 'reg_wb', year: '2023-24' }, NOW)).rows.map((r) => r.billId),
		).toEqual(['pe_2']);
		const noYears = build({ ...bills, law: [...GST_LAW.entries] });
		expect((await noYears.service.list({ gstRegistrationId: 'reg_wb', year: '2024-25' }, NOW)).rows).toEqual([]);
		const noStart = build({ ...bills, booksStartOn: null });
		expect(await noStart.service.list({ gstRegistrationId: 'reg_wb' }, NOW)).toEqual({
			gstin: '19DBYPS6736R1ZZ',
			rows: [],
			years: [],
		});
		const noPlaces = build({ ...bills, here: [] });
		expect((await noPlaces.service.list({ gstRegistrationId: 'reg_wb' }, NOW)).rows).toEqual([]);
		await expect(build().service.list({ gstRegistrationId: 'reg_gone' }, NOW)).rejects.toBeInstanceOf(
			NotFoundException,
		);
		// The clock's own day when none is given.
		expect((await service.list({ gstRegistrationId: 'reg_wb' })).gstin).toBe('19DBYPS6736R1ZZ');
	});
});

describe('writing lost credit off', () => {
	it('posts one journal: the time-barred ledger against the input heads at the bill’s location, on the day it was lost', async () => {
		const { service, ledger, transactions } = build({ expenseBills: [expense('eb_1')] });
		const row = await service.writeOff(
			{ gstRegistrationId: 'reg_wb', kind: 'expense', billId: 'eb_1' },
			{ userId: 'adm_acc', permissions: ['accounts.post'] } as never,
			NOW,
		);
		expect(ledger.closedForInputTax).toHaveBeenCalledWith('reg_wb');
		expect(ledger.ensureRoleLedger).toHaveBeenCalledWith(
			'input_tax_time_barred',
			'Input tax not claimable (time-barred)',
			'indirect_expenses',
			'adm_acc',
		);
		expect(transactions.withTransaction).toHaveBeenCalledTimes(1);
		expect(ledger.post.mock.calls[0]?.[0]).toEqual({
			kind: 'journal',
			date: '2025-12-01',
			narration:
				'Input tax time-barred (s.16(4)): Rang Textiles bill E-eb_1 of 2024-07-01, claim ended 2025-11-30',
			source: { type: 'gstLapsedCredit', id: 'eb_1', number: 'EB/24-25/eb_1' },
			idempotencyKey: 'gstLapsedCredit:expense:eb_1',
			mayPostWhenClosed: false,
			lines: [
				{ ledger: { id: 'led_input_tax_time_barred' }, locationId: 'loc_wh', debitPaise: 18_000 },
				{ ledger: { role: 'input_cgst' }, locationId: 'loc_wh', creditPaise: 9_000 },
				{ ledger: { role: 'input_sgst' }, locationId: 'loc_wh', creditPaise: 9_000 },
			],
		});
		expect(ledger.post.mock.calls[0]?.[2]).toBe('adm_acc');
		expect(row).toMatchObject({ billId: 'eb_1', voucherId: 'jv_1', voucherNumber: 'JV/25-26/000001' });
	});

	it('moves to the first open month, gives a bill written off its journal again, and names a bill with no number', async () => {
		const closedDec = build({ entries: [purchase('pe_1', { number: null })], closed: ['2025-12'] });
		await closedDec.service.writeOff(
			{ gstRegistrationId: 'reg_wb', kind: 'purchase', billId: 'pe_1' },
			undefined,
			new Date('2026-01-10T06:00:00.000Z'),
		);
		expect(closedDec.ledger.post.mock.calls[0]?.[0]).toMatchObject({
			date: '2026-01-01',
			source: { number: null },
		});
		expect(closedDec.ledger.post.mock.calls[0]?.[2]).toBeNull();
		const done = build({
			entries: [purchase('pe_1')],
			vouchers: { 'gstLapsedCredit:purchase:pe_1': { id: 'jv_9', number: 'JV/25-26/000009' } },
		});
		const again = await done.service.writeOff(
			{ gstRegistrationId: 'reg_wb', kind: 'purchase', billId: 'pe_1' },
			undefined,
			NOW,
		);
		expect(again).toMatchObject({ voucherId: 'jv_9', voucherNumber: 'JV/25-26/000009' });
		expect(done.ledger.post).not.toHaveBeenCalled();
		expect((await done.service.list({ gstRegistrationId: 'reg_wb' }, NOW)).years[0]?.writtenOff).toBe(1_800);
	});

	it('refuses a bill whose credit is not lost, and one with no open month to post in', async () => {
		const { service } = build({ entries: [purchase('pe_1'), purchase('pe_new', { billDate: '2025-06-10' })] });
		for (const billId of ['pe_new', 'pe_gone'])
			await expect(
				service.writeOff({ gstRegistrationId: 'reg_wb', kind: 'purchase', billId }, undefined, NOW),
			).rejects.toMatchObject({ response: { message: 'gst_lapse_unknown' } });
		await expect(
			service.writeOff({ gstRegistrationId: 'reg_wb', kind: 'expense', billId: 'pe_1' }, undefined, NOW),
		).rejects.toBeInstanceOf(BadRequestException);
		const closed = build({ entries: [purchase('pe_1')], closed: ['2025-12'] });
		await expect(
			closed.service.writeOff({ gstRegistrationId: 'reg_wb', kind: 'purchase', billId: 'pe_1' }, undefined, NOW),
		).rejects.toMatchObject({ response: { message: 'gst_lapse_no_open_month' } });
		// Goods that came after the limit: the books hold no credit on them before that day.
		const late = build({ entries: [purchase('pe_1', { goodsReceivedOn: '2025-12-05' })] });
		await late.service.writeOff({ gstRegistrationId: 'reg_wb', kind: 'purchase', billId: 'pe_1' }, undefined, NOW);
		expect(late.ledger.post.mock.calls[0]?.[0]).toMatchObject({ date: '2025-12-05' });
		// The clock's own day when none is given.
		const today = build({ entries: [purchase('pe_1')] });
		expect(
			await today.service.writeOff({ gstRegistrationId: 'reg_wb', kind: 'purchase', billId: 'pe_1' }, undefined),
		).toMatchObject({ voucherId: 'jv_1' });
	});
});

describe('the lapsed credit routes', () => {
	it('hand each call to the service: reading needs accounts.index, writing off accounts.post', async () => {
		const lapsed = {
			list: vi.fn(async () => ({ gstin: 'G', rows: [], years: [] })),
			writeOff: vi.fn(async () => ({ billId: 'pe_1' })),
		};
		const controller = new GstLapsedCreditController(lapsed as never);
		const query = { gstRegistrationId: 'reg_wb' };
		const body = { gstRegistrationId: 'reg_wb', kind: 'purchase' as const, billId: 'pe_1' };
		const person = { userId: 'adm_ca' } as never;
		expect(await controller.list(query)).toEqual({ gstin: 'G', rows: [], years: [] });
		expect(await controller.writeOff(body, person)).toEqual({ billId: 'pe_1' });
		expect(lapsed.list).toHaveBeenCalledWith(query);
		expect(lapsed.writeOff).toHaveBeenCalledWith(body, person);
		const perm = (m: 'list' | 'writeOff') =>
			new Reflector().get(PERMISSIONS_KEY, GstLapsedCreditController.prototype[m]);
		expect([perm('list'), perm('writeOff')]).toEqual([['accounts.index'], ['accounts.post']]);
	});
});
