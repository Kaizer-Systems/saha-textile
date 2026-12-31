import { Reflector } from '@nestjs/core';
import {
	JournalVoucher,
	OldDaySignOffWrite,
	TdsChallan,
	type GstReturnFiling,
	type OldDaySignOff,
} from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { PERMISSIONS_KEY } from '../src/auth/session.guard';
import { OldDaysController, OldDaysService } from '../src/ledger/old-days';

/**
 * "Days to put right" (approved 26 December 2026) over the stores: which days are asked for, which month's filed return
 * holds an entry, and the sign-off. November 2026's GSTR-3B is filed; the books start on 1 April 2026.
 */
const NOW = new Date('2026-12-26T06:00:00.000Z');
const AT = '2026-12-01T06:00:00.000Z';
const CHART = {
	groups: [],
	ledgers: [
		{ id: 'led_igst', systemKey: 'input_igst' },
		{ id: 'led_stock', systemKey: 'stock' },
		{ id: 'led_creditors', systemKey: 'creditors' },
	],
};
const line = (ledgerId: string, debitPaise: number, creditPaise: number) => ({
	ledgerId,
	locationId: 'loc_hatibagan',
	gstRegistrationId: 'gst_wb',
	debitPaise,
	creditPaise,
});
/** A purchase with its GST: goods ₹5,500 and IGST ₹275 on the supplier's account, ₹5,775. */
const voucher = (id: string, date: string, over: Record<string, unknown> = {}) =>
	JournalVoucher.parse({
		id,
		number: `JV/26-27/${id}`,
		kind: 'document',
		date,
		lines: [line('led_stock', 550_000, 0), line('led_igst', 27_500, 0), line('led_creditors', 0, 577_500)],
		totalPaise: 577_500,
		createdAt: AT,
		...over,
	});
const bill = (id: string, billDate: string, goodsReceivedOn: string) => ({
	id,
	number: `PE/26-27/${id}`,
	billNumber: id,
	billDate,
	goodsReceivedOn,
	totals: { totalINR: 5_775 },
});
const filed = (month: string, filedOn: string): GstReturnFiling => ({
	gstRegistrationId: 'gst_wb',
	gstin: '19ABCDE1234F1Z5',
	returnType: 'GSTR-3B',
	month,
	arn: 'AA1911260000001',
	filedOn,
	acknowledgement: null,
	by: null,
	at: AT,
	months: [],
});

function setup(
	options: {
		vouchers?: JournalVoucher[];
		purchases?: ReturnType<typeof bill>[];
		challans?: TdsChallan[];
		filings?: GstReturnFiling[];
		booksStartOn?: string | null;
		/** Someone else signs it at the same moment. */
		signedMeanwhile?: boolean;
	} = {},
) {
	const vouchers = options.vouchers ?? [];
	const kept: OldDaySignOff[] = [];
	const books = {
		voucherDays: vi.fn(async () => [...new Set(vouchers.map((one) => one.date))]),
		standingOn: vi.fn(async (days: readonly string[]) =>
			vouchers.filter((one) => days.includes(one.date) && !one.reversedById && !one.reversalOfId),
		),
		vouchersOfSource: vi.fn(async (type: string, id: string) =>
			vouchers.filter((one) => one.source?.type === type && one.source.id === id),
		),
		getVoucher: vi.fn(async (id: string) => vouchers.find((one) => one.id === id) ?? null),
	};
	const purchases = {
		postedDays: vi.fn(async () => (options.purchases ?? []).flatMap((one) => [one.billDate, one.goodsReceivedOn])),
		postedOn: vi.fn(async (days: readonly string[]) =>
			(options.purchases ?? []).filter(
				(one) => days.includes(one.billDate) || days.includes(one.goodsReceivedOn),
			),
		),
	};
	const expenses = { postedDays: vi.fn(async () => ['2026-06-31']), postedOn: vi.fn(async () => []) };
	const store = {
		signOffs: vi.fn(async () => [...kept]),
		sign: vi.fn(async (signOff: OldDaySignOff, _context?: unknown) => {
			if (options.signedMeanwhile) kept.push({ ...signOff, byName: 'Mou Ghosh', reason: 'Seen first.' });
			if (kept.some((one) => one.id === signOff.id)) return false;
			kept.push(signOff);
			return true;
		}),
	};
	const log = { append: vi.fn(async (..._args: unknown[]) => undefined) };
	const booksStartOn = options.booksStartOn === undefined ? '2026-04-01' : options.booksStartOn;
	const service = new OldDaysService(
		books,
		purchases as never,
		expenses,
		{ challans: async () => options.challans ?? [] },
		{ list: async () => options.filings ?? [filed('2026-11', '2026-12-20')] },
		store,
		{ getProfile: async () => (booksStartOn ? ({ booksStartOn } as never) : null) },
		{ chart: async () => CHART as never, nameOf: async () => 'Anita Sen' },
		log,
		{ withTransaction: async <T>(work: (context: object) => Promise<T>) => work(STEP) },
	);
	return { service, books, purchases, expenses, store, log, kept };
}
/** The step a sign-off and its line in the edit log are saved in. */
const STEP = { session: 'tx' };
const administrator = { userId: 'adm_1', permissions: ['accounts.lock'] } as never;
/** The approved picture's third row: goods received on 31 November, in a month whose return is filed. */
const NOV_31 = () => ({
	purchases: [bill('000044', '2026-11-28', '2026-11-31')],
	vouchers: [voucher('v44', '2026-11-30', { source: { type: 'purchaseEntry', id: '000044' } })],
});
const REASON = 'The goods came on 30 November. The supplier’s challan says so.';

describe('days to put right, over the stores', () => {
	it('asks each store only for the days a rule may refuse, and lists what stands on them', async () => {
		const { service, books, purchases, expenses } = setup({
			vouchers: [voucher('fine', '2026-10-05'), voucher('june', '2026-06-31'), voucher('eve', '2026-03-31')],
			purchases: [bill('ahead', '2027-01-03', '2026-12-20')],
		});
		expect((await service.list(NOW)).map((row) => [row.id, row.why, row.signOff])).toEqual([
			['purchase:ahead', 'bill_after_today', false],
			['document:june', 'no_such_day', false],
			['document:eve', 'before_books', false],
		]);
		expect(books.standingOn).toHaveBeenCalledWith(['2026-06-31', '2026-03-31']);
		expect(purchases.postedOn).toHaveBeenCalledWith(['2027-01-03']);
		expect(expenses.postedOn).toHaveBeenCalledWith(['2026-06-31']);
	});

	it('lists nothing before the books while their first day isn’t set', async () => {
		const { service } = setup({ vouchers: [voucher('eve', '2026-03-31')], booksStartOn: null });
		expect(await service.list(NOW)).toEqual([]);
	});

	it('reads a challan of month 13 and an entry of 31 June as they were saved', async () => {
		const challan = TdsChallan.parse({
			id: 'tdc_1',
			month: '2026-13',
			code: '393',
			amountINR: 800,
			paidOn: '2026-07-07',
			cin: '0510308 07072026 00019',
			paidFromLedgerId: 'led_bank',
			voucherId: 'v_tds',
			createdAt: AT,
			createdBy: null,
		});
		const { service } = setup({ challans: [challan], vouchers: [voucher('june', '2026-06-31')] });
		expect((await service.list(NOW)).map((row) => [row.day, row.number, row.amountPaise])).toEqual([
			['2026-13', '0510308 07072026 00019', 80_000],
			['2026-06-31', 'JV/26-27/june', 577_500],
		]);
	});

	it('signs off only an entry whose GST lines stand in a month whose return is filed for that GSTIN', async () => {
		const row = async (options: Parameters<typeof setup>[0]) => (await setup(options).service.list(NOW))[0];
		expect(await row(NOV_31())).toMatchObject({ signOff: true, month: '2026-11', signed: null });
		// The entry is turned round already, or the return of another month is the one that is filed.
		const undone = NOV_31();
		undone.vouchers[0] = { ...(undone.vouchers[0] as JournalVoucher), reversedById: 'v45' };
		undone.vouchers.push(
			voucher('v45', '2026-11-30', { reversalOfId: 'v44', source: { type: 'purchaseEntry', id: '000044' } }),
		);
		expect(await row(undone)).toMatchObject({ signOff: false, month: null });
		expect(await row({ ...NOV_31(), filings: [filed('2026-10', '2026-11-20')] })).toMatchObject({ signOff: false });
		// A voucher typed by hand is judged by its own lines; one that went meanwhile holds nothing.
		const typed = setup({ vouchers: [voucher('nov', '2026-11-31')] });
		expect((await typed.service.list(NOW))[0]).toMatchObject({ signOff: true, month: '2026-11' });
		typed.books.getVoucher.mockResolvedValueOnce(null);
		expect((await typed.service.list(NOW))[0]).toMatchObject({ signOff: false, month: null });
	});

	it('keeps who signed, when and why, writes the entry’s edit log, and answers the list', async () => {
		const { service, store, kept, log } = setup(NOV_31());
		const [row] = await service.signOff({ id: 'purchase:000044', reason: REASON }, administrator, NOW);
		expect(row?.signed).toEqual({ by: 'Anita Sen', on: '2026-12-26', reason: REASON });
		expect(kept).toEqual([
			{
				id: 'purchase:000044',
				kind: 'purchase',
				recordId: '000044',
				number: 'PE/26-27/000044',
				day: '2026-11-31',
				why: 'goods_no_such_day',
				reason: REASON,
				by: 'adm_1',
				byName: 'Anita Sen',
				at: NOW.toISOString(),
			},
		]);
		expect(log.append.mock.calls).toEqual([
			[
				'adm_1',
				'accounts.old_day.signed_off',
				'purchase_entry',
				'000044',
				[],
				{ number: 'PE/26-27/000044', day: '2026-11-31', why: 'goods_no_such_day', reason: REASON },
				STEP,
			],
		]);
		expect(store.sign.mock.calls[0]?.[1]).toBe(STEP);
	});

	it('logs a voucher under the entry itself, and one signed by nobody by no name', async () => {
		const { service, kept, log } = setup({ vouchers: [voucher('nov', '2026-11-31')] });
		await service.signOff({ id: 'document:nov', reason: REASON }, undefined, NOW);
		expect(kept[0]).toMatchObject({ by: null, byName: '' });
		expect(log.append.mock.calls[0]?.slice(0, 4)).toEqual([
			null,
			'accounts.old_day.signed_off',
			'journalVoucher',
			'nov',
		]);
	});

	it('signs once: pressed again, or by two people at the same moment, the first reason stands', async () => {
		const { service, store, log } = setup(NOV_31());
		await service.signOff({ id: 'purchase:000044', reason: REASON }, administrator, NOW);
		const again = await service.signOff({ id: 'purchase:000044', reason: 'Another reason' }, administrator, NOW);
		expect(again[0]?.signed?.reason).toBe(REASON);
		expect([store.sign.mock.calls.length, log.append.mock.calls.length]).toEqual([1, 1]);

		const raced = setup({ ...NOV_31(), signedMeanwhile: true });
		const [row] = await raced.service.signOff({ id: 'purchase:000044', reason: REASON }, administrator, NOW);
		expect(row?.signed).toMatchObject({ by: 'Mou Ghosh', reason: 'Seen first.' });
		expect(raced.log.append).not.toHaveBeenCalled();
	});

	it('refuses an entry that can be undone, and one that isn’t on the list', async () => {
		const { service, store } = setup({ vouchers: [voucher('june', '2026-06-31')] });
		const code = (id: string) =>
			service.signOff({ id, reason: REASON }, administrator, NOW).catch((error: Error) => error.message);
		expect(await code('document:june')).toBe('old_day_can_be_undone');
		expect(await code('document:gone')).toBe('old_day_not_listed');
		expect(store.sign).not.toHaveBeenCalled();
	});

	it('works on today’s day when none is given', async () => {
		vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
		const { service } = setup(NOV_31());
		expect((await service.list()).length).toBe(1);
		const [row] = await service.signOff({ id: 'purchase:000044', reason: REASON }, administrator);
		expect(row?.signed?.on).toBe('2026-12-26');
		vi.useRealTimers();
	});
});

describe('the routes', () => {
	it('let the books’ readers see the list, and only whoever may lock a month sign', async () => {
		const service = { list: vi.fn(async () => 'rows'), signOff: vi.fn(async () => 'signed') };
		const controller = new OldDaysController(service as never);
		expect(await controller.list()).toBe('rows');
		const body = { id: 'purchase:000044', reason: REASON };
		expect(await controller.signOff(body, administrator)).toBe('signed');
		expect(service.signOff).toHaveBeenCalledWith(body, administrator);
		const asks = (route: 'list' | 'signOff') =>
			new Reflector().get<string[]>(PERMISSIONS_KEY, OldDaysController.prototype[route]);
		expect([asks('list'), asks('signOff')]).toEqual([['accounts.index'], ['accounts.lock']]);
	});

	it('ask for a reason of three letters or more', () => {
		expect(OldDaySignOffWrite.safeParse({ id: 'purchase:1', reason: ' ok ' }).success).toBe(false);
		expect(OldDaySignOffWrite.parse({ id: 'purchase:1', reason: ' As filed ' }).reason).toBe('As filed');
	});
});
