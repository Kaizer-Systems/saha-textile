import { describe, expect, it, vi } from 'vitest';

import { AccountsPrints } from '../src/ledger/accounts-prints';

/** The picks bar's Print (accounts brief A1): picked documents of one tab, one PDF, drafts and by-hand left out. */

const seller = { name: 'K.R. Marketing', lines: [] };
const store = <T>(rows: Record<string, T>) => ({
	get: vi.fn(async (id: string) => rows[id] ?? null),
	findById: vi.fn(async (id: string) => rows[id] ?? null),
});

const PAYMENTS = {
	pay_1: {
		id: 'pay_1',
		orderId: 'ord_1',
		receiptNumber: 'RC/26-27/000014',
		amountINR: 9560,
		method: 'upi',
		state: 'received',
		receivedOn: '2026-11-23',
		recordedAt: '2026-11-23T05:00:00.000Z',
		currency: 'INR',
		amount: 9560,
		reference: '4021',
	},
	pay_2: { id: 'pay_2', orderId: 'ord_gone', receiptNumber: 'RC/26-27/000013' },
	pay_3: { id: 'pay_3', orderId: 'ord_1', receiptNumber: null },
	pay_4: { id: 'pay_4', orderId: 'ord_2', receiptNumber: 'RC/26-27/000015', recordedAt: 'x' },
};
const EXTRA_CHARGE = {
	id: 'dn_2',
	kind: 'extra_charge',
	orderId: 'ord_1',
	totalINR: 9560,
	createdAt: '2026-11-23T04:00:00.000Z',
	paidAhead: { amountINR: 0, payments: [], owedBeforeINR: 0 },
};

function setup() {
	const formats = {
		sellerOf: vi.fn(async () => seller),
		homeCountry: vi.fn(async () => 'IN'),
		issuedReceipt: vi.fn(async () => null),
		renderEachActive: vi.fn(async (pages: unknown[]) => new Uint8Array(pages.length)),
	};
	const order = {
		id: 'ord_1',
		orderNumber: 'ST-2611-514203',
		buyer: { name: 'Meera' },
		addresses: {},
		totalINR: 9560,
		history: [],
	};
	const prints = new AccountsPrints(
		formats as never,
		{
			...store(PAYMENTS),
			listByOrder: vi.fn(async (orderId: string) => (orderId === 'ord_1' ? [PAYMENTS.pay_1] : [])),
		} as never,
		store({ ord_1: order, ord_2: { ...order, id: 'ord_2', shipsFromLocationId: 'loc_gar' } }) as never,
		store({
			pv_1: {
				id: 'pv_1',
				number: 'PV/1',
				date: '2026-11-18',
				locationId: 'loc_mad',
				gstRegistrationId: 'reg_wb',
				createdAt: '2026-11-20T05:00:00.000Z',
			},
		}) as never,
		store({ cn_1: { id: 'cn_1', number: 'CN/1' }, cn_2: { id: 'cn_2', number: null } }) as never,
		store({
			dn_1: { id: 'dn_1', number: 'DN/1', createdAt: '2026-11-21T05:00:00.000Z' },
			dn_2: { ...EXTRA_CHARGE, number: 'DN/2' },
		}) as never,
		store({ rf_1: { id: 'rf_1' } }) as never,
		store({ si_1: { id: 'si_1', number: 'SI/1' }, si_2: { id: 'si_2', number: null } }) as never,
		store({
			sa_1: {
				id: 'sa_1',
				kind: 'adjustment',
				number: 'SA/1',
				title: 'Petticoat',
				soldBy: 'piece',
				action: 'remove',
				quantity: 2,
				requestedAt: '2026-11-22T05:00:00.000Z',
				decidedAt: null,
			},
			sa_2: { id: 'sa_2', kind: 'adjustment', number: null },
			cnt_1: { id: 'cnt_1', kind: 'count', number: 'SC/1' },
		}) as never,
		{
			ofVoucher: vi.fn(async (voucher: { id: string }) => (voucher.id === 'pv_1' ? { code: '393' } : null)),
		} as never,
		{ ledgerName: vi.fn(async () => 'SBI current') } as never,
	);
	return { prints, formats };
}

vi.mock('../src/documents/credit-note-print', () => ({
	creditNoteData: (note: { id: string }) => ({ doc: 'creditNote', id: note.id }),
	debitNoteData: (note: { id: string; kind?: string }, _seller: unknown, payment: string | null) => ({
		doc: note.kind === 'extra_charge' ? 'supplementaryInvoice' : 'debitNote',
		id: note.id,
		payment,
	}),
}));
vi.mock('../src/documents/refund-voucher-print', () => ({
	refundVoucherData: (voucher: { id: string }) => ({ doc: 'refundVoucher', id: voucher.id }),
}));
vi.mock('../src/documents/self-invoice-print', () => ({
	selfInvoiceData: (invoice: { id: string }) => ({ doc: 'selfInvoice', id: invoice.id }),
	paymentVoucherData: (voucher: { id: string }, _seller: unknown, tds: unknown) => ({
		doc: 'paymentVoucher',
		id: voucher.id,
		tds,
	}),
}));
vi.mock('../src/documents/record-prints', async (original) => ({
	...(await original<object>()),
	orderReceiptData: (_order: unknown, payment: { id: string }) => ({ doc: 'receipt', id: payment.id }),
}));

describe('printing the picked documents', () => {
	it('prints each tab’s picked documents on its format, in the order picked, leaving out what has no print', async () => {
		const { prints, formats } = setup();
		const pages = async (tab: Parameters<AccountsPrints['picked']>[0], ids: string[]) => {
			const file = await prints.picked(tab, ids);
			const [sent] = formats.renderEachActive.mock.lastCall as [
				Array<{ doc: string; id?: string; number?: string }>,
			];
			return { file, kind: sent[0]?.doc, ids: sent.map((page) => page.id ?? page.number) };
		};
		expect(await pages('receipts', ['pay_3', 'pay_1', 'pay_2', 'le_1'])).toEqual({
			file: { fileName: 'receipts-1.pdf', data: new Uint8Array(1) },
			kind: 'receipt',
			ids: ['pay_1'],
		});
		expect((await pages('paymentVouchers', ['pv_1', 'jv_p'])).ids).toEqual(['pv_1']);
		// Revision 6, C4: each voucher prints with the TDS deducted from it.
		expect((formats.renderEachActive.mock.lastCall as [{ tds: unknown }[]])[0][0]!.tds).toEqual({
			code: '393',
		});
		expect((await pages('creditNotes', ['cn_2', 'cn_1'])).ids).toEqual(['cn_1']);
		expect((await pages('debitNotes', ['dn_1', 'dn_x'])).ids).toEqual(['dn_1']);
		// Picture 24: an extra charge picked with a debit note goes as a supplementary invoice, on that format.
		await prints.picked('debitNotes', ['dn_1', 'dn_2']);
		const printed = (formats.renderEachActive.mock.lastCall as [Array<{ doc: string; payment: string | null }>])[0];
		expect(printed.map((page) => [page.doc, page.payment])).toEqual([
			['debitNote', null],
			// Its charge was paid after it was made, and says how.
			['supplementaryInvoice', 'Paid · UPI · ref 4021'],
		]);
		expect((await pages('refundVouchers', ['rf_1', 'rf_x'])).ids).toEqual(['rf_1']);
		expect((await pages('selfInvoices', ['si_1', 'si_2', 'si_x'])).ids).toEqual(['si_1']);
		const stock = await pages('stockAdjustments', ['sa_1', 'sa_2', 'cnt_1', 'sa_x']);
		expect([stock.kind, stock.ids]).toEqual(['stockAdjustment', ['SA/1']]);
	});

	it('prints each picked document with its own location’s details, never the printer’s (locations brief §9b)', async () => {
		const { prints, formats } = setup();
		await prints.picked('receipts', ['pay_1']);
		// A receipt is the order's: its ship-from location (none recorded: the default one).
		expect(formats.sellerOf).toHaveBeenLastCalledWith({
			doc: 'receipt',
			id: 'pay_1',
			locationId: null,
			issuedAt: '2026-11-23T05:00:00.000Z',
		});
		await prints.picked('receipts', ['pay_4']);
		expect(formats.sellerOf).toHaveBeenLastCalledWith(
			expect.objectContaining({ doc: 'receipt', id: 'pay_4', locationId: 'loc_gar' }),
		);
		await prints.picked('paymentVouchers', ['pv_1']);
		expect(formats.sellerOf).toHaveBeenLastCalledWith({
			doc: 'paymentVoucher',
			id: 'pv_1',
			locationId: 'loc_mad',
			registrationId: 'reg_wb',
			issuedAt: '2026-11-20T05:00:00.000Z',
			day: '2026-11-18',
		});
		// A row that records neither: the default location, no registration.
		await prints.picked('debitNotes', ['dn_1']);
		expect(formats.sellerOf).toHaveBeenLastCalledWith({
			doc: 'debitNote',
			id: 'dn_1',
			locationId: null,
			registrationId: null,
			issuedAt: '2026-11-21T05:00:00.000Z',
			day: null,
		});
	});

	it('refuses a tab with no print, and a pick with nothing printable', async () => {
		const { prints } = setup();
		await expect(prints.picked('journal', ['jv_1'])).rejects.toMatchObject({
			response: { message: 'list_has_no_print' },
		});
		await expect(prints.picked('creditNotes', ['cn_2'])).rejects.toMatchObject({
			response: { message: 'nothing_to_print' },
		});
	});
});
