import { RequestMethod } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { GstMonthQuery } from '@saha-textile/contracts';
import { locationsUnder, type HomeRegistration } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { PERMISSIONS_KEY } from '../src/auth/session.guard';
import { ZodValidationPipe } from '../src/common/zod-validation.pipe';
import { GstByMonthController } from '../src/gst/gst-by-month.controller';
import { GstByMonthService } from '../src/gst/gst-by-month.service';

/**
 * Brief 26 B11: input and output tax by month for one GSTIN, read from its locations' GST ledgers in the books; the
 * GSTR-3B set-off journals and challans are told apart, and each month's GSTR-2B credit sits beside the credit taken.
 */

const status = (error: unknown) => (error as { status?: number }).status;
const code = (error: unknown) => (error as { response?: { message?: string } }).response?.message;

/** Barasat and Gariahat bill under the West Bengal GSTIN; Pune under Maharashtra's; one has no GSTIN yet. */
const LOCATIONS = [
	{ id: 'loc_bar', stateCode: '19', gstRegistrationId: 'gst_wb' },
	{ id: 'loc_pune', stateCode: '27', gstRegistrationId: 'gst_mh' },
	{ id: 'loc_gariahat', stateCode: '19', gstRegistrationId: 'gst_wb' },
	{ id: 'loc_new', stateCode: '19', gstRegistrationId: null },
];
/** The GST ledgers by system key or role; no IGST ledgers set up yet. */
const CHART = {
	groups: [],
	ledgers: [
		{ id: 'led_cash', systemKey: null },
		{ id: 'led_out_c', systemKey: 'output_cgst' },
		{ id: 'led_out_s', systemKey: null, roles: ['output_sgst'] },
		{ id: 'led_in_c', systemKey: 'input_cgst', roles: [] },
		{ id: 'led_in_s', roles: ['input_sgst', 'gst_input'] },
	],
};
const line = (voucherId: string, date: string, side: 'debit' | 'credit', paise: number) => ({
	voucherId,
	number: voucherId,
	kind: 'journal',
	date,
	narration: '',
	locationId: 'loc_bar',
	debitPaise: side === 'debit' ? paise : 0,
	creditPaise: side === 'credit' ? paise : 0,
});
/**
 * October: sales tax, a credit note, purchases and a reversal. November: a sale, and October's GSTR-3B set off (the
 * set-off journal uses credit) and paid (the challan).
 */
const LINES: Record<string, ReturnType<typeof line>[]> = {
	led_out_c: [
		line('si_1', '2026-10-05', 'credit', 900),
		line('cn_1', '2026-10-20', 'debit', 100),
		line('si_2', '2026-11-03', 'credit', 600),
		line('jv_setoff_oct', '2026-11-20', 'debit', 500),
		line('pv_challan_oct', '2026-11-20', 'debit', 300),
	],
	led_out_s: [line('si_1', '2026-10-05', 'credit', 900), line('jv_setoff_oct', '2026-11-20', 'debit', 800)],
	led_in_c: [
		line('pi_1', '2026-10-10', 'debit', 400),
		line('jv_rev', '2026-10-25', 'credit', 30),
		line('jv_setoff_oct', '2026-11-20', 'credit', 200),
	],
	led_in_s: [line('pi_1', '2026-10-10', 'debit', 400), line('jv_setoff_oct', '2026-11-20', 'credit', 470)],
};
const OPENING: Record<string, number> = { led_in_c: 50, led_in_s: 70 };
/** October's GSTR-3B keeps its set-off journal and its challan on separate drafts; a third has posted neither. */
const DRAFTS = [
	{ id: 'g3b_oct', setOffVoucherId: 'jv_setoff_oct', challanVoucherId: null },
	{ id: 'g3b_oct_paid', setOffVoucherId: null, challanVoucherId: 'pv_challan_oct' },
	{ id: 'g3b_nov', setOffVoucherId: null, challanVoucherId: null },
];

function build(home: HomeRegistration | null = null) {
	const books = {
		chart: vi.fn(async () => CHART),
		statementLines: vi.fn(
			async (ledgerId: string, _from: string, _to: string, _locations: readonly string[]) =>
				LINES[ledgerId] ?? [],
		),
		balanceBefore: vi.fn(
			async (ledgerId: string, _day: string, _locations: readonly string[]) => OPENING[ledgerId] ?? 0,
		),
	};
	const drafts = { listForRegistration: vi.fn(async (_id: string) => DRAFTS) };
	const twoB = {
		view: vi.fn(async ({ month }: { month: string }) =>
			month === '2026-10'
				? { importId: 'g2b_oct', claim: { cgst: 390, sgst: 400, igst: 0 } }
				: { importId: null, claim: { cgst: 0, sgst: 0, igst: 0 } },
		),
	};
	const service = new GstByMonthService(
		books as never,
		{ under: async (id: string) => ({ all: LOCATIONS, home, here: locationsUnder(id, LOCATIONS, home) }) } as never,
		drafts as never,
		twoB as never,
	);
	return { service, books, drafts, twoB };
}
const query = (over: Partial<GstMonthQuery> = {}): GstMonthQuery => ({
	gstRegistrationId: 'gst_wb',
	from: '2026-10',
	to: '2026-11',
	...over,
});

describe('a GSTIN’s input and output tax by month (B11)', () => {
	it('refuses a GSTIN no location bills under, rather than reading every location', async () => {
		const { service, books } = build();
		const refused = await service.months(query({ gstRegistrationId: 'gst_ka' })).catch((e: unknown) => e);
		expect([status(refused), code(refused)]).toEqual([400, 'gst_registration_no_location']);
		expect(books.chart).not.toHaveBeenCalled();
	});

	it('reads only the GSTIN’s locations, from each GST ledger found by its role, over the months asked', async () => {
		const { service, books, drafts } = build();
		await service.months(query());
		const stores = { every: false, ids: ['loc_bar', 'loc_gariahat'] };
		expect(books.statementLines.mock.calls.map(([id]) => id).sort()).toEqual([
			'led_in_c',
			'led_in_s',
			'led_out_c',
			'led_out_s',
		]);
		for (const [, from, to, locations] of books.statementLines.mock.calls)
			expect([from, to, locations]).toEqual(['2026-10-01', '2026-11-31', stores]);
		// Each input ledger's balance before the first month; none without an IGST ledger.
		expect(books.balanceBefore.mock.calls).toEqual([
			['led_in_c', '2026-10-01', stores],
			['led_in_s', '2026-10-01', stores],
		]);
		expect(drafts.listForRegistration).toHaveBeenCalledWith('gst_wb');
	});

	it('reads a store in the shop GSTIN’s State with no link of its own under that GSTIN (audit V-02)', async () => {
		const { service, books } = build({ id: 'gst_wb', stateCode: '19' });
		await service.months(query());
		expect(books.balanceBefore.mock.calls[0]).toEqual([
			'led_in_c',
			'2026-10-01',
			{ every: false, ids: ['loc_bar', 'loc_gariahat', 'loc_new'] },
		]);
	});

	it('works out each month: tax charged, credit taken and reversed, set-off told apart, cash paid, credit carried', async () => {
		const { service, twoB } = build();
		const [october, november] = await service.months(query());
		expect(october).toEqual({
			month: '2026-10',
			output: { cgst: 800, sgst: 900, igst: 0, total: 1_700 },
			input: { cgst: 400, sgst: 400, igst: 0, total: 800 },
			reversed: { cgst: 30, sgst: 0, igst: 0, total: 30 },
			paidInCashPaise: 0,
			carried: { cgst: 420, sgst: 470, igst: 0, total: 890 },
			// October's GSTR-2B is imported: its credit beside the credit taken.
			in2b: { cgst: 390, sgst: 400, igst: 0, total: 790 },
		});
		expect(november).toEqual({
			month: '2026-11',
			// The set-off journal and the challan are neither tax charged nor credit taken.
			output: { cgst: 600, sgst: 0, igst: 0, total: 600 },
			input: { cgst: 0, sgst: 0, igst: 0, total: 0 },
			reversed: { cgst: 0, sgst: 0, igst: 0, total: 0 },
			// ₹16 of tax settled, ₹6.70 of it by credit: ₹9.30 in cash.
			paidInCashPaise: 930,
			carried: { cgst: 220, sgst: 0, igst: 0, total: 220 },
			// No GSTR-2B imported for November yet.
			in2b: null,
		});
		expect(twoB.view.mock.calls.map(([q]) => q)).toEqual([
			{ gstRegistrationId: 'gst_wb', month: '2026-10', chip: 'all' },
			{ gstRegistrationId: 'gst_wb', month: '2026-11', chip: 'all' },
		]);
	});
});

describe('the by-month route (B11)', () => {
	it('is GET admin/accounts/gst/by-month for those who may see the accounts, never cached', async () => {
		const gst = { months: vi.fn(async () => 'rows') };
		const controller = new GstByMonthController(gst as never);
		expect(await controller.months(query())).toBe('rows');
		expect(gst.months).toHaveBeenCalledWith(query());
		const handler = GstByMonthController.prototype.months;
		expect(new Reflector().get(PERMISSIONS_KEY, handler)).toEqual(['accounts.index']);
		expect([
			Reflect.getMetadata('path', GstByMonthController),
			Reflect.getMetadata('path', handler),
			Reflect.getMetadata('method', handler),
			Reflect.getMetadata('__headers__', handler),
		]).toEqual([
			'admin/accounts/gst/by-month',
			'/',
			RequestMethod.GET,
			[{ name: 'Cache-Control', value: 'no-store' }],
		]);
	});

	it('takes a GSTIN and a range of months, refusing one that runs backwards', () => {
		const pipe = new ZodValidationPipe(GstMonthQuery);
		expect(pipe.transform({ gstRegistrationId: 'gst_wb', from: '2026-04', to: '2027-03' })).toEqual({
			gstRegistrationId: 'gst_wb',
			from: '2026-04',
			to: '2027-03',
		});
		expect(pipe.transform(query({ from: '2026-11', to: '2026-11' }))).toEqual(query({ from: '2026-11' }));
		const backwards = (() => {
			try {
				return pipe.transform(query({ from: '2026-12', to: '2026-10' }));
			} catch (error) {
				return error;
			}
		})();
		expect(status(backwards)).toBe(400);
		expect((backwards as { response: { issues: { message: string }[] } }).response.issues).toEqual([
			{ path: '', message: 'months_backwards' },
		]);
	});
});
