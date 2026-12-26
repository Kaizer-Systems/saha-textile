import { Reflector } from '@nestjs/core';
import { describe, expect, it, vi } from 'vitest';

import { PERMISSIONS_KEY } from '../src/auth/session.guard';
import { CreditReturns } from '../src/gst/credit-returns';
import { GstAnnualController } from '../src/gst/gst-annual.controller';
import { GstAnnualService } from '../src/gst/gst-annual.service';
import { GstBillCreditController } from '../src/gst/gst-bill-credit.controller';
import { GstOpeningController } from '../src/gst/gst-opening.controller';
import { LateInputClaims } from '../src/gst/late-input-claims';
import { starterRules } from './api-books-assets';

/** What stands claimed on one bill, the credit of bills booked late, and the GST years the pages offer. */

const needs = (controller: { prototype: object }, route: string) =>
	new Reflector().get(PERMISSIONS_KEY, (controller.prototype as Record<string, never>)[route] as never);

describe('the credit a return claimed on a bill', () => {
	const row = (billId: string, cgst: number) => ({ billId, why: 'claimed', tax: { igst: 0, cgst, sgst: cgst } });
	const draft = (month: string, credit: unknown, over = {}) => ({
		returnType: 'GSTR-3B',
		month,
		status: 'approved',
		credit,
		...over,
	});
	function credits(drafts: object[], options: { scheme?: string; fees?: object[] } = {}) {
		const terms = [{ from: '2026-04-01', kind: 'regular', scheme: options.scheme ?? 'monthly' }];
		return new CreditReturns(
			{ listForRegistration: async (id: string) => (id === 'gst_wb' ? drafts : []) } as never,
			{ list: async () => [] } as never,
			{
				getRegistration: async (id: string) => ({ id, terms }),
				listRegistrations: async () => [{ id: 'gst_other' }, { id: 'gst_wb' }],
			} as never,
			{ feeInvoices: async () => options.fees ?? [] } as never,
		);
	}

	it('is of the month whose return claimed it, or its quarter’s last, whichever GSTIN’s it was', async () => {
		// A return worked out before credit was kept bill by bill has none to give.
		const drafts = [draft('2026-10', null), draft('2026-12', [row('pe_1', 12_500)])];
		expect(await credits(drafts).onBill('pe_1')).toEqual({ claimedIn: '2026-12', taxINR: 250 });
		expect(await credits(drafts).onBill('pe_9')).toEqual({ claimedIn: null, taxINR: 0 });
		expect(await credits(drafts).of('gst_wb')).toMatchObject([{ months: ['2026-12'] }]);
		expect(await credits(drafts, { scheme: 'qrmp' }).of('gst_wb')).toMatchObject([
			{ months: ['2026-10', '2026-11', '2026-12'] },
		]);
	});

	it('of a fee invoice’s own bill, is what the invoice claimed beyond the charges already kept', async () => {
		const invoice = (keptINR: number) => ({
			id: 'fee_1',
			expenseBillId: 'eb_1',
			interState: false,
			lines: [
				{ how: 'kept', gstINR: keptINR },
				{ how: 'toBePaid', gstINR: 150 },
			],
		});
		const drafts = [draft('2026-11', [row('fee_1', 12_500), row('eb_2', 4_500)])];
		expect(await credits(drafts, { fees: [invoice(100)] }).onExpenseBill('eb_1')).toEqual({
			claimedIn: '2026-11',
			taxINR: 150,
		});
		expect(await credits(drafts, { fees: [invoice(250)] }).onExpenseBill('eb_1')).toEqual({
			claimedIn: null,
			taxINR: 0,
		});
		// Any other expense bill is claimed on itself.
		expect(await credits(drafts, { fees: [invoice(100)] }).onExpenseBill('eb_2')).toEqual({
			claimedIn: '2026-11',
			taxINR: 90,
		});
	});

	it('is read by the pop-ups that cancel a bill', async () => {
		const service = { onBill: vi.fn(async () => 'bill'), onExpenseBill: vi.fn(async () => 'expense') };
		const controller = new GstBillCreditController(service as never);
		expect(await controller.purchase('pe_1')).toBe('bill');
		expect(await controller.expense('eb_1')).toBe('expense');
		expect(service.onBill).toHaveBeenCalledWith('pe_1');
		expect(service.onExpenseBill).toHaveBeenCalledWith('eb_1');
		expect(needs(GstBillCreditController, 'purchase')).toEqual([['purchase.index', 'accounts.index']]);
		expect(needs(GstBillCreditController, 'expense')).toEqual(['accounts.index']);
	});
});

describe('the credit of bills booked late', () => {
	const role = (id: string, roles: string[]) => ({ id, systemKey: null, roles, active: true });
	const LEDGERS = [
		role('led_wait', ['gst_input_awaiting_claim']),
		role('led_igst', ['input_igst']),
		role('led_cgst', ['input_cgst']),
		role('led_sgst', ['input_sgst']),
	];
	const claim = (id: string, over: object = {}) => ({
		id,
		date: '2026-12-01',
		source: { type: 'purchaseEntry', id: 'pe_1' },
		idempotencyKey: 'purchaseEntry:pe_1:claim',
		reversedById: null,
		reversalOfId: null,
		lines: [
			{ ledgerId: 'led_wait', locationId: 'loc_bar', debitPaise: 0, creditPaise: 30_000 },
			{ ledgerId: 'led_cgst', locationId: 'loc_bar', debitPaise: 15_000, creditPaise: 0 },
			{ ledgerId: 'led_sgst', locationId: 'loc_bar', debitPaise: 15_000, creditPaise: 0 },
			// Another GSTIN's place on the same voucher.
			{ ledgerId: 'led_cgst', locationId: 'loc_other', debitPaise: 9_000, creditPaise: 0 },
		],
		...over,
	});
	const claims = (vouchers: ReturnType<typeof claim>[], ledgers = LEDGERS) => {
		const statementLines = vi.fn(async () => [
			{ voucherId: 'jv_bill', creditPaise: 0 },
			{ voucherId: 'jv_gone', creditPaise: 30_000 },
			...vouchers.map((voucher) => ({ voucherId: voucher.id, creditPaise: 30_000 })),
		]);
		const service = new LateInputClaims({
			chart: async () => ({ ledgers }),
			statementLines,
			getVoucher: async (id: string) => vouchers.find((voucher) => voucher.id === id) ?? null,
		} as never);
		return { service, statementLines };
	};
	const HERE = new Set(['loc_bar']);

	it('is in the month its claim voucher moved it to, for the places asked about', async () => {
		const { service, statementLines } = claims([claim('jv_1')]);
		expect(await service.at(HERE)).toEqual([
			{
				billId: 'pe_1',
				sourceType: 'purchaseEntry',
				date: '2026-12-01',
				tax: { igst: 0, cgst: 15_000, sgst: 15_000 },
			},
		]);
		expect(statementLines).toHaveBeenCalledWith('led_wait', '0000-01-01', '9999-12-31', {
			every: false,
			ids: ['loc_bar'],
		});
	});

	it('leaves out a claim turned round, any other voucher on the ledger, and one naming no bill', async () => {
		const { service } = claims([
			claim('jv_1', { reversedById: 'jv_9' }),
			claim('jv_2', { reversalOfId: 'jv_1' }),
			claim('jv_3', { idempotencyKey: 'purchaseEntry:pe_1' }),
			claim('jv_4', { idempotencyKey: null }),
			claim('jv_5', { source: null }),
		]);
		expect(await service.at(HERE)).toEqual([]);
	});

	it('is nothing for no place, or in books without the waiting ledger or an input ledger', async () => {
		const { service, statementLines } = claims([claim('jv_1')]);
		expect(await service.at(new Set())).toEqual([]);
		expect(statementLines).not.toHaveBeenCalled();
		expect(await claims([claim('jv_1')], LEDGERS.slice(1)).service.at(HERE)).toEqual([]);
		expect(await claims([claim('jv_1')], LEDGERS.slice(0, 3)).service.at(HERE)).toEqual([]);
	});
});

describe('the GST years a page offers', () => {
	const years = (entries: unknown[]) =>
		new GstAnnualService(
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{ ruleSetEntries: async () => entries } as never,
		);
	const entries = starterRules()['RS-YEARS'] ?? [];

	it('are this one and the three before it, newest first, from the rules', async () => {
		const at = new Date('2026-12-10T06:00:00.000Z');
		const { current, past } = await years(entries).years(at);
		expect(current).toMatchObject({ from: '2026-04-01', to: '2027-03-31' });
		expect(past.map((year) => year.from)).toEqual(['2025-04-01', '2024-04-01', '2023-04-01']);
		// Rules that begin this year offer no year before it.
		const recent = entries.map((entry) => ({ ...entry, from: '2026-04-01' }));
		expect((await years(recent).years(at)).past).toEqual([]);
		await expect(years([]).years()).rejects.toMatchObject({ response: { message: 'gst_year_not_in_rules' } });
	});

	it('are read by whoever reads the accounts; the opening credit is recorded by who enters in them', async () => {
		const annual = new GstAnnualController({ years: async () => 'years' } as never);
		expect(await annual.years()).toBe('years');
		expect(needs(GstAnnualController, 'years')).toEqual(['accounts.index']);
		const service = { view: vi.fn(async () => 'view'), record: vi.fn(async () => 'recorded') };
		const opening = new GstOpeningController(service as never);
		const query = { gstRegistrationId: 'gst_wb', month: '2026-04' };
		const by = { userId: 'adm_1' } as never;
		expect(await opening.view(query)).toBe('view');
		expect(await opening.record(query as never, by)).toBe('recorded');
		expect(service.record).toHaveBeenCalledWith(query, by);
		expect(needs(GstOpeningController, 'view')).toEqual(['accounts.index']);
		expect(needs(GstOpeningController, 'record')).toEqual(['accounts.edit']);
	});
});
