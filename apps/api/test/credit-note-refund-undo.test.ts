import { Reflector } from '@nestjs/core';
import { CreditNote, type CreditNoteRefund, DateRulesSettings } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { PERMISSIONS_KEY } from '../src/auth/session.guard';
import { DateFactsReader } from '../src/date-rules/date-facts';
import { DateRulesService } from '../src/date-rules/date-rules.service';
import { CreditNotesController } from '../src/returns/returns.controller';
import { ReturnsService } from '../src/returns/returns.service';
import { WalletService } from '../src/wallet/wallet.service';
import { cashPaymentsOver, person } from './cash-box-people';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('cn_undo_problem_', 'ret_problem_');

/**
 * B7-ED5 (brief "Refunds, fees and draft entries", round 7): Reverse this refund on a credit note. CN/25-26/000002 as
 * drawn: ₹2,500.00 refunded to Anjali Sharma on 18 Jun 2025 by bank transfer from HDFC current, REF-CN2, entry
 * JV/25-26/000062.
 */

const NOW = new Date('2026-12-22T06:10:00.000Z');
const TODAY = '2026-12-22';
const paid = (patch: Partial<CreditNoteRefund> = {}): CreditNoteRefund =>
	({
		status: 'paid',
		paidAt: '2025-06-18T05:30:00.000Z',
		paidBy: 'adm_owner',
		method: 'bank_transfer',
		reference: 'REF-CN2',
		voucherId: 'jv_62',
		paymentId: null,
		currency: null,
		amount: null,
		wallet: null,
		buyerAsked: null,
		...patch,
	}) as CreditNoteRefund;
const noteOf = (patch: Record<string, unknown> = {}) =>
	CreditNote.parse({
		id: 'cn_2',
		number: 'CN/25-26/000002',
		status: 'issued',
		kind: 'goods_returned',
		date: '2025-06-17',
		invoiceId: 'ti_10',
		invoiceNumber: 'TI/25-26/000010',
		invoiceDate: '2025-06-10',
		gstRegistrationId: 'reg_wb',
		gstin: '19AAAAA0000A1Z5',
		locationId: 'loc_kol',
		orderId: 'ord_1',
		orderNumber: 'ST-2506-493414',
		returnId: 'ret_1',
		buyer: { name: 'Anjali Sharma', stateCode: '19' },
		placeOfSupply: '19',
		interState: false,
		reason: 'Damaged, keep it',
		refundTo: 'original_payment',
		lines: [
			{
				lineId: 'l1',
				sku: 'ST-SEM-3001-3001-base',
				title: 'Maroon Temple Border Semi Crepe Saree',
				hsn: '5407',
				quantity: 1,
				unitPriceINR: 2_500,
				ratePercent: 5,
				taxableINR: 2_380.95,
				totalINR: 2_500,
			},
		],
		taxableINR: 2_380.95,
		cgstINR: 59.53,
		sgstINR: 59.52,
		igstINR: 0,
		roundOffINR: 0,
		totalINR: 2_500,
		deadline: '2026-11-30',
		createdAt: '2025-06-16T05:30:00.000Z',
		issuedAt: '2025-06-17T05:30:00.000Z',
		refund: paid(),
		...patch,
	});

interface Options {
	note?: CreditNote;
	held?: { bankMatched?: boolean; cashSheetClosed?: boolean };
	booksOpen?: boolean;
	business?: boolean;
	customerId?: string | null;
	available?: number;
	/** What the wallet answers when the money is taken back out of it. */
	walletFails?: Error;
	noWallet?: boolean;
	/** The gift card service: whether the refund's new lots are still whole (none wired when left out). */
	gift?: { whole: boolean };
	noReturn?: boolean;
}

const none = { list: async () => [] };
const dates = new DateRulesService(
	new DateFactsReader(
		{ get: async () => DateRulesSettings.parse({}) },
		{ getProfile: async () => ({ financialYearStartMonth: 4, booksStartOn: '2025-04-01' }) as never },
		{} as never,
		none,
		none,
		none,
		{} as never,
	),
	...(Array(4).fill({}) as [never, never, never, never]),
);
/** What a refused day answers: the reason, and the day it hit. */
const dayRefused = (code: string, boundary: string) => ({
	response: { issues: [expect.objectContaining({ code, params: expect.objectContaining({ boundary }) })] },
});

function setup(o: Options = {}) {
	const notes = new Map([['cn_2', o.note ?? noteOf()]]);
	const reversed: [string, Record<string, unknown>][] = [];
	const posted: Record<string, unknown>[] = [];
	const accounts: Record<string, unknown>[] = [];
	const audit: Record<string, unknown>[] = [];
	const walletMoves: Record<string, unknown>[] = [];
	const undoAsked: unknown[][] = [];
	const takenBack: Record<string, unknown>[] = [];
	const savedPayments: Record<string, unknown>[] = [];
	/** The payments' caps this undo gave back. */
	const released: [string, number][] = [];
	const service = new ReturnsService(
		{
			findById: async () => ({
				id: 'ord_1',
				orderNumber: 'ST-2506-493414',
				...(o.business ? { placedWith: 'onAccount' } : {}),
				buyer: o.business
					? { kind: 'business', businessId: 'biz_1' }
					: o.customerId === null
						? null
						: { customerId: o.customerId ?? 'cus_1' },
			}),
		} as never,
		{} as never,
		{} as never,
		{ get: async (id: string) => (o.noReturn || id !== 'ret_1' ? null : { id }) } as never,
		{
			get: async (id: string) => notes.get(id) ?? null,
			save: async (note: CreditNote, version: number) => {
				const next = { ...note, version: version + 1 };
				notes.set(note.id, next);
				return next;
			},
		} as never,
		{} as never,
		{} as never,
		{} as never,
		{} as never,
		{} as never,
		{} as never,
		{} as never,
		{} as never,
		{ append: async (row: Record<string, unknown>) => void audit.push(row) } as never,
		{ withTransaction: async <T>(work: (context: never) => Promise<T>) => work({} as never) } as never,
		{} as never,
		{
			entryHolds: vi.fn(async (ids: string[]) => ({
				numbers: ids.map((id) => `JV/25-26/0000${id.slice(3)}`),
				bankMatched: !!o.held?.bankMatched,
				cashSheetClosed: !!o.held?.cashSheetClosed,
			})),
			dayOpenFor: vi.fn(async () => o.booksOpen ?? true),
			reverseForDocument: async (id: string, write: Record<string, unknown>) => (
				reversed.push([id, write]),
				{ id: `jv_rev_${id}`, number: `JV/26-27/000${238 + reversed.length - 1}` }
			),
			post: async (request: Record<string, unknown>) => (
				posted.push(request),
				{ id: `jv_${posted.length + 300}`, number: `JV/26-27/000${300 + posted.length}` }
			),
			chart: async () => ({
				ledgers: [
					{ id: 'led_hdfc', groupId: 'g_bank' },
					{ id: 'led_rent', groupId: 'g_exp' },
					{ id: 'led_cash', groupId: 'g_cash' },
				],
				groups: [
					{ id: 'g_bank', systemKey: 'bank_accounts', parentId: null },
					{ id: 'g_cash', systemKey: 'cash_in_hand', parentId: null },
					{ id: 'g_exp', systemKey: 'indirect_expenses', parentId: null },
				],
			}),
			nameOf: async (id: string) => (id === 'adm_owner' ? 'Owner' : id),
		} as never,
		{
			listByOrder: async () => [
				{ id: 'pay_gc', giftCardDraws: [{ cardId: 'gc_1' }] },
				{ id: 'pay_card', giftCardDraws: [] },
				{ id: 'pay_old' },
			],
			save: async (payment: Record<string, unknown>) => void savedPayments.push(payment),
			releaseRefund: async (id: string, paise: number) => void released.push([id, paise]),
		} as never,
		{ append: async (row: Record<string, unknown>) => (accounts.push(row), row) } as never,
		{} as never,
		null,
		o.noWallet
			? null
			: ({
					move: async (input: Record<string, unknown>) => {
						if (o.walletFails) throw o.walletFails;
						walletMoves.push(input);
						return input;
					},
					availableToUndo: async (...args: unknown[]) => (undoAsked.push(args), o.available ?? 0),
				} as never),
		null,
		(o.gift
			? {
					refundLotsWhole: async () => o.gift?.whole,
					takeBackRefund: async (
						pays: Record<string, unknown>[],
						lots: unknown[],
						input: Record<string, unknown>,
					) => (takenBack.push({ pays, lots, input }), pays.map((p) => ({ ...p, taken: true }))),
				}
			: null) as never,
	);
	// The real check of the day, on books open from 1 April 2025, and Baranagar's cash box (the constructor's last parts).
	const cash = cashPaymentsOver(async () => [{ ledgerId: 'led_cash', locationId: 'loc_bar' }]);
	Object.assign(service, { dates, cash });
	const saveReturn = vi
		.spyOn(service as unknown as { saveReturn: () => Promise<unknown> }, 'saveReturn')
		.mockImplementation(async () => ({}));
	return {
		service,
		notes,
		reversed,
		posted,
		accounts,
		audit,
		walletMoves,
		undoAsked,
		saveReturn,
		takenBack,
		savedPayments,
		released,
	};
}

const write = (patch: Record<string, unknown> = {}) =>
	({
		how: 'never_left',
		on: null,
		ledgerId: null,
		reference: '',
		reason: 'REF-CN2 was typed here by mistake; that transfer was for another refund.',
		...patch,
	}) as never;

describe('Reverse this refund on a credit note (B7-ED5)', () => {
	it('gives the undone refund’s claims back to their payments, so the next refund can take them again (RR-02)', async () => {
		const claims = [
			{ paymentId: 'pay_card', paise: 200_000, gatewayReference: null },
			{ paymentId: 'pay_old', paise: 50_000, gatewayReference: null },
		];
		const s = setup({ note: noteOf({ refund: paid({ claims }) }) });
		const next = await s.service.undoRefund('cn_2', write(), 'adm_owner', NOW);
		expect(next.refund?.status).toBe('due');
		expect(s.released).toEqual([
			['pay_card', 200_000],
			['pay_old', 50_000],
		]);
	});

	it('checks a refund paid by bank transfer: both answers offered, its entry named, the books open', async () => {
		const s = setup();
		expect(await s.service.refundUndoChecks('cn_2', undefined, NOW)).toEqual({
			on: TODAY,
			paid: true,
			debitNote: false,
			bankMatched: false,
			cashSheetClosed: false,
			ways: ['bank_transfer'],
			walletShortINR: 0,
			giftCard: false,
			giftCardSpent: false,
			setOff: false,
			booksOpen: true,
			offered: ['never_left', 'came_back'],
			entries: ['JV/25-26/000062'],
			amountINR: 2_500,
		});
		// Not paid: nothing to reverse, nothing offered.
		const due = setup({ note: noteOf({ refund: { status: 'due' } }) });
		expect(await due.service.refundUndoChecks('cn_2', '2026-12-22')).toMatchObject({
			paid: false,
			offered: [],
			entries: [],
			amountINR: 0,
		});
		const none = setup({ note: noteOf({ refund: null }) });
		expect((await none.service.refundUndoChecks('cn_2', TODAY)).ways).toEqual([]);
	});

	it('"It never went out": the entry reversed today, the business account credited again, the refund due again', async () => {
		const s = setup({ business: true });
		const next = await s.service.undoRefund('cn_2', write(), 'adm_owner', NOW);
		expect(s.reversed).toEqual([
			[
				'jv_62',
				{
					date: TODAY,
					reason: 'REF-CN2 was typed here by mistake; that transfer was for another refund.',
					idempotencyKey: 'creditNoteRefund:cn_2:undo~1:jv_62',
				},
			],
		]);
		expect(next.refund).toMatchObject({
			status: 'due',
			undone: [
				{
					how: 'never_left',
					on: TODAY,
					by: 'adm_owner',
					byName: 'Owner',
					method: 'bank_transfer',
					reference: 'REF-CN2',
					paidAt: '2025-06-18T05:30:00.000Z',
					amountINR: 2_500,
					ledgerId: null,
					cameBackReference: '',
					voucherIds: ['jv_rev_jv_62'],
					voucherNumbers: ['JV/26-27/000238'],
				},
			],
		});
		expect(s.accounts).toEqual([
			expect.objectContaining({ kind: 'reversal', amountINR: -2_500, businessId: 'biz_1' }),
		]);
		expect(s.saveReturn).toHaveBeenCalledWith({ id: 'ret_1' }, { status: 'credit_note' }, 'adm_owner', NOW, {});
		expect(s.audit.at(-1)).toMatchObject({ action: 'creditNote.refund_reversed', entityId: 'cn_2' });
		expect(s.walletMoves).toEqual([]);
		// Reversed already: nothing paid to reverse.
		await expect(s.service.undoRefund('cn_2', write(), 'adm_owner', NOW)).rejects.toThrow(
			'credit_note_refund_undo_not_paid',
		);
	});

	it('"The buyer returned the money": the money in on its day, the refund’s own entry kept', async () => {
		const s = setup({ noReturn: true });
		await expect(s.service.undoRefund('cn_2', write({ how: 'came_back' }), 'adm_owner', NOW)).rejects.toThrow(
			'credit_note_refund_undo_date_needed',
		);
		await expect(
			s.service.undoRefund('cn_2', write({ how: 'came_back', on: '2025-06-17' }), 'adm_owner', NOW),
		).rejects.toMatchObject(dayRefused('date_before_event', '2025-06-18'));
		await expect(
			s.service.undoRefund('cn_2', write({ how: 'came_back', on: '2026-12-23' }), 'adm_owner', NOW),
		).rejects.toMatchObject(dayRefused('date_after_today', TODAY));
		await expect(
			s.service.undoRefund('cn_2', write({ how: 'came_back', on: TODAY, ledgerId: 'led_rent' }), null, NOW),
		).rejects.toThrow('credit_note_refund_needs_cash_or_bank');
		await expect(
			s.service.undoRefund('cn_2', write({ how: 'came_back', on: TODAY, ledgerId: 'led_none' }), null, NOW),
		).rejects.toThrow('credit_note_refund_needs_cash_or_bank');
		const next = await s.service.undoRefund(
			'cn_2',
			write({
				how: 'came_back',
				on: TODAY,
				ledgerId: 'led_hdfc',
				reference: 'N352261234567890',
				reason: 'The buyer’s bank sent the transfer back: account closed.',
			}),
			null,
			NOW,
		);
		expect(s.reversed).toEqual([]);
		expect(s.posted).toEqual([
			expect.objectContaining({
				date: TODAY,
				lines: [
					{ ledger: { id: 'led_hdfc' }, locationId: 'loc_kol', debitPaise: 250_000 },
					{ ledger: { role: 'debtors_control' }, locationId: 'loc_kol', creditPaise: 250_000 },
				],
				source: { type: 'creditNoteRefund', id: 'cn_2', number: 'CN/25-26/000002' },
				idempotencyKey: 'creditNoteRefund:cn_2:back~1',
			}),
		]);
		expect(String(s.posted[0]!['narration'])).toContain('N352261234567890');
		expect(next.refund?.undone?.[0]).toMatchObject({
			how: 'came_back',
			by: null,
			byName: '',
			ledgerId: 'led_hdfc',
			cameBackReference: 'N352261234567890',
			voucherNumbers: ['JV/26-27/000301'],
		});
		expect(s.accounts).toEqual([]);
		expect(s.saveReturn).not.toHaveBeenCalled();
		expect(s.audit.at(-1)).toMatchObject({ action: 'creditNote.refund_came_back' });
		// Paid with no time kept (never so today): from the day it was issued, else made.
		const unissued = setup({ note: noteOf({ refund: paid({ paidAt: null }), issuedAt: null, returnId: null }) });
		await expect(
			unissued.service.undoRefund('cn_2', write({ how: 'came_back', on: '2025-06-15' }), null, NOW),
		).rejects.toMatchObject(dayRefused('date_before_event', '2025-06-16'));
		await unissued.service.undoRefund(
			'cn_2',
			write({ how: 'came_back', on: '2025-06-16', ledgerId: 'led_hdfc' }),
			null,
			NOW,
		);
		const issued = setup({ note: noteOf({ refund: paid({ paidAt: null }) }) });
		await expect(
			issued.service.undoRefund(
				'cn_2',
				write({ how: 'came_back', on: '2025-06-16', ledgerId: 'led_hdfc' }),
				null,
				NOW,
			),
		).rejects.toMatchObject(dayRefused('date_before_event', '2025-06-17'));
		// With no reference typed, the narration names none.
		const plain = setup({ noReturn: true });
		await plain.service.undoRefund('cn_2', write({ how: 'came_back', on: TODAY, ledgerId: 'led_hdfc' }), null, NOW);
		expect(String(plain.posted[0]!['narration'])).not.toContain(' · ');
	});

	it('takes the wallet’s share back while its free balance covers it, the next refund round on its own key', async () => {
		const wallet = paid({
			method: 'bank_transfer',
			wallet: { amountINR: 500, paymentId: 'pay_pp', voucherId: 'jv_63', reference: 'WCNcn2' },
			markupINR: 20,
			undone: [
				{
					how: 'came_back',
					on: '2025-07-01',
					reason: 'Back once',
					at: '2025-07-01T05:00:00.000Z',
					by: 'adm_owner',
					byName: 'Owner',
					method: 'bank_transfer',
					reference: 'REF-CN1',
					paidAt: '2025-06-18T05:30:00.000Z',
					amountINR: 2_500,
					ledgerId: 'led_hdfc',
					cameBackReference: '',
					voucherIds: ['jv_99'],
					voucherNumbers: ['JV/25-26/000099'],
				},
			],
		});
		const short = setup({ note: noteOf({ refund: wallet }), available: 100 });
		expect(await short.service.refundUndoChecks('cn_2', TODAY)).toMatchObject({
			ways: ['bank_transfer', 'wallet'],
			walletShortINR: 420,
			offered: [],
		});
		await expect(short.service.undoRefund('cn_2', write(), 'adm_owner', NOW)).rejects.toThrow(
			'credit_note_refund_undo_refused:wallet_short',
		);
		// What a dispute holds of this very refund counts too, so the wallet is asked about the refund, not the balance.
		expect(short.undoAsked[0]).toEqual([
			'cus_1',
			{
				amountINR: 520,
				order: { id: 'ord_1', number: expect.any(String) },
				document: { type: 'creditNote', id: 'cn_2', number: 'CN/25-26/000002' },
				generation: 2,
			},
		]);
		const s = setup({ note: noteOf({ refund: wallet }), available: 900 });
		const next = await s.service.undoRefund('cn_2', write(), 'adm_owner', NOW);
		expect(s.reversed.map(([id, w]) => [id, w['idempotencyKey']])).toEqual([
			['jv_62', 'creditNoteRefund:cn_2:undo~2:jv_62'],
			['jv_63', 'creditNoteRefund:cn_2:undo~2:jv_63'],
		]);
		expect(s.walletMoves).toEqual([
			expect.objectContaining({
				customerId: 'cus_1',
				kind: 'refund_undone',
				amountINR: 520,
				generation: 2,
				document: { type: 'creditNote', id: 'cn_2', number: 'CN/25-26/000002' },
			}),
		]);
		expect(next.refund?.undone?.length).toBe(2);
		// The customer spends it between the checks and the undo: refused as the checks would have; a fault is no refusal.
		const undone = (walletFails: Error) =>
			setup({ note: noteOf({ refund: wallet }), available: 900, walletFails }).service.undoRefund(
				'cn_2',
				write(),
				'adm_owner',
				NOW,
			);
		await expect(undone(new Error('wallet_balance_short'))).rejects.toMatchObject({
			status: 409,
			response: { message: 'credit_note_refund_undo_refused:wallet_short' },
		});
		const fault = new Error('the disk is full');
		await expect(undone(fault)).rejects.toBe(fault);
		// All of it to the wallet: its amount and mark-up come back, and nothing else to check.
		const all = setup({
			note: noteOf({ refund: paid({ method: 'wallet', amount: 2_500, voucherId: 'jv_70' }) }),
			available: 3_000,
		});
		expect(await all.service.refundUndoChecks('cn_2', TODAY)).toMatchObject({
			ways: ['wallet'],
			offered: ['never_left'],
		});
		// A wallet share with no customer to read, or no wallet service: none of it free.
		const nobody = setup({ note: noteOf({ refund: wallet }), customerId: null });
		expect((await nobody.service.refundUndoChecks('cn_2', TODAY)).walletShortINR).toBe(520);
		const noService = setup({ note: noteOf({ refund: wallet }), noWallet: true });
		expect((await noService.service.refundUndoChecks('cn_2', TODAY)).walletShortINR).toBe(520);
		const zero = setup({ note: noteOf({ refund: paid({ method: 'wallet', amount: null, voucherId: null }) }) });
		expect(await zero.service.refundUndoChecks('cn_2', TODAY)).toMatchObject({ ways: [], entries: [] });
	});

	it('refuses, here as in the pop-up: a debit note, a gift card share, a set-off, closed books, money that left', async () => {
		const refused = async (o: Options, how: 'never_left' | 'came_back', why: string) => {
			const s = setup(o);
			await expect(
				s.service.undoRefund(
					'cn_2',
					write(how === 'came_back' ? { how, on: TODAY, ledgerId: 'led_hdfc' } : {}),
					'adm_owner',
					NOW,
				),
			).rejects.toThrow(`credit_note_refund_undo_refused:${why}`);
		};
		await refused({ note: noteOf({ debitNoteId: 'dn_1' }) }, 'never_left', 'debit_note');
		await refused({ note: noteOf({ status: 'cancelled' }) }, 'came_back', 'debit_note');
		const gift = paid({
			giftCard: { amountINR: 500, voucherId: 'jv_64', reference: 'GCN-CN/25-26/000002', lots: [] },
		});
		await refused({ note: noteOf({ refund: gift }) }, 'never_left', 'gift_card_spent');
		await refused({ note: noteOf({ refund: gift }), gift: { whole: false } }, 'never_left', 'gift_card_spent');
		// A gift card share is never money back.
		await refused({ note: noteOf({ refund: gift }), gift: { whole: true } }, 'came_back', 'not_money');
		await refused({ note: noteOf({ refund: paid({ setOffINR: 300 }) }) }, 'came_back', 'set_off');
		await refused({ note: noteOf({ refund: paid({ method: 'set_off' }) }) }, 'never_left', 'set_off');
		await refused({ booksOpen: false }, 'never_left', 'books_locked');
		await refused({ held: { bankMatched: true } }, 'never_left', 'bank_matched');
		await refused({ held: { cashSheetClosed: true } }, 'never_left', 'cash_sheet_closed');
		// An accepted gateway refund can't be taken back: only the money coming back is recorded.
		const gateway = noteOf({ refund: paid({ method: 'gateway', reference: 'CNcn2' }) });
		await refused({ note: gateway }, 'never_left', 'went_out');
		const s = setup({ note: gateway });
		expect((await s.service.refundUndoChecks('cn_2', TODAY)).offered).toEqual(['came_back']);
		// A wallet share is never "money back": it is taken back from the wallet or not at all.
		const wallet = noteOf({ refund: paid({ method: 'wallet', amount: 2_500 }) });
		await refused({ note: wallet, available: 3_000 }, 'came_back', 'not_money');
		// R1-17: the wallet's money was refunded in PayPal afterwards: it is not taken out of the wallet a second time.
		const paidInPaypal = {
			recordId: 'ppr_1',
			transactionId: '8AB12345CD678901E',
			voucherId: 'jv_81',
			amountINR: 2_500,
			on: '2026-12-20',
		};
		const there = noteOf({ refund: paid({ method: 'wallet', amount: 2_500, paidInPaypal }) });
		await refused({ note: there, available: 9_000 }, 'never_left', 'went_out');
		// Its mark-up is still in the wallet, so the money coming back is not the whole of it.
		const withMarkup = noteOf({ refund: paid({ method: 'wallet', amount: 2_500, markupINR: 150, paidInPaypal }) });
		await refused({ note: withMarkup, available: 9_000 }, 'came_back', 'not_money');
		// Matched to a bank line: it did leave, so only the money coming back is recorded.
		const matched = setup({ held: { bankMatched: true } });
		expect((await matched.service.refundUndoChecks('cn_2', TODAY)).offered).toEqual(['came_back']);
	});

	it('a wallet refund paid out in PayPal and sent back by the buyer is due again, and the wallet keeps its money', async () => {
		const paidInPaypal = {
			recordId: 'ppr_1',
			transactionId: '8AB12345CD678901E',
			voucherId: 'jv_81',
			amountINR: 2_500,
			on: '2026-12-20',
		};
		// A share of it was paid by hand as well: it stands beside the PayPal one, and the wallet's own share is not named.
		const parts = [
			{
				paymentId: 'pay_1',
				how: 'bank_transfer' as const,
				amountINR: 500,
				currency: 'INR',
				amount: 500,
				reference: 'U-1',
				ledgerId: 'led_bank',
				voucherId: 'jv_62',
			},
			{
				paymentId: 'pay_2',
				how: 'wallet' as const,
				amountINR: 2_500,
				currency: 'INR',
				amount: 2_500,
				reference: 'W-1',
				ledgerId: null,
				voucherId: 'jv_70',
			},
		];
		const two = setup({ note: noteOf({ refund: paid({ method: 'wallet', amount: 2_500, parts, paidInPaypal }) }) });
		expect(await two.service.refundUndoChecks('cn_2', TODAY)).toMatchObject({
			ways: ['bank_transfer', 'paypal'],
			walletShortINR: 0,
		});
		const s = setup({ note: noteOf({ refund: paid({ method: 'wallet', amount: 2_500, paidInPaypal }) }) });
		expect(await s.service.refundUndoChecks('cn_2', TODAY)).toMatchObject({
			ways: ['paypal'],
			offered: ['came_back'],
			walletShortINR: 0,
			amountINR: 2_500,
		});
		const next = await s.service.undoRefund(
			'cn_2',
			write({ how: 'came_back', on: TODAY, ledgerId: 'led_hdfc', reference: 'UTR-9' }),
			'adm_owner',
			NOW,
		);
		expect(s.walletMoves).toEqual([]);
		expect(next.refund).toMatchObject({
			status: 'due',
			undone: [{ how: 'came_back', method: 'paypal', reference: '8AB12345CD678901E', amountINR: 2_500 }],
		});
		expect(next.refund?.paidInPaypal).toBeUndefined();
	});

	it('says on the note that its wallet money went out in PayPal, and counts it there', async () => {
		const inPaypal = {
			recordId: 'ppr_1',
			transactionId: '8AB12345CD678901E',
			voucherId: 'jv_81',
			amountINR: 2_000,
			on: '2026-12-20',
		};
		const gaveBack = [
			{ way: 'wallet' as const, amountINR: 2_000 },
			{ way: 'gift_card' as const, amountINR: 500 },
		];
		const s = setup({ note: noteOf({ refund: paid({ method: 'wallet', amount: 2_000, gaveBack }) }) });
		const note = s.notes.get('cn_2') as CreditNote;
		const next = await s.service.walletPaidInPaypal(note, inPaypal, {} as never);
		expect(next.refund).toMatchObject({ status: 'paid', method: 'wallet', paidInPaypal: inPaypal });
		expect(next.refund?.gaveBack).toEqual([
			{ way: 'gift_card', amountINR: 500 },
			{ way: 'paypal', amountINR: 2_000 },
		]);
		// A refund saved before its amount was kept says nothing of it still.
		const old = setup({ note: noteOf({ refund: paid({ method: 'wallet', amount: null }) }) });
		const marked = await old.service.walletPaidInPaypal(old.notes.get('cn_2') as CreditNote, inPaypal, {} as never);
		expect(marked.refund?.paidInPaypal).toEqual(inPaypal);
		expect(marked.refund?.gaveBack).toBeUndefined();
	});

	it('takes a gift card share back off its cards while its new lots are whole, in the undo (the approved B1 rule)', async () => {
		const lots = [
			{
				cardId: 'gc_1',
				last4: '7Q4R',
				paidINR: 500,
				backINR: 500,
				until: '2027-04-05',
				why: { rule: 'once', lotExpiresOn: '2027-04-05' },
			},
		];
		const gift = paid({
			giftCard: { amountINR: 500, voucherId: 'jv_64', reference: 'GCN-CN/25-26/000002', lots } as never,
		});
		const s = setup({ note: noteOf({ refund: gift }), gift: { whole: true } });
		expect(await s.service.refundUndoChecks('cn_2', TODAY)).toMatchObject({
			ways: ['bank_transfer', 'gift_card'],
			giftCard: true,
			giftCardSpent: false,
			offered: ['never_left'],
		});
		await s.service.undoRefund('cn_2', write(), 'adm_owner', NOW);
		expect(s.reversed.map(([id]) => id)).toEqual(['jv_62', 'jv_64']);
		expect(s.takenBack).toEqual([
			{
				pays: [{ id: 'pay_gc', giftCardDraws: [{ cardId: 'gc_1' }] }],
				lots,
				input: {
					orderId: 'ord_1',
					orderNumber: 'ST-2506-493414',
					document: { type: 'creditNote', id: 'cn_2', number: 'CN/25-26/000002' },
					by: 'adm_owner',
					round: 1,
				},
			},
		]);
		expect(s.savedPayments).toEqual([{ id: 'pay_gc', giftCardDraws: [{ cardId: 'gc_1' }], taken: true }]);
	});

	it('reverses every part of a refund paid one way per payment', async () => {
		const parts = paid({
			parts: [
				{
					paymentId: 'pay_1',
					how: 'upi',
					amountINR: 1_500,
					currency: null,
					amount: null,
					reference: 'UPI-1',
					ledgerId: 'led_hdfc',
					voucherId: 'jv_62',
				},
				{
					paymentId: 'pay_2',
					how: 'cash',
					amountINR: 1_000,
					currency: null,
					amount: null,
					reference: 'CASH-1',
					ledgerId: 'led_cash',
					voucherId: 'jv_65',
				},
			],
		});
		const s = setup({ note: noteOf({ refund: parts }) });
		expect((await s.service.refundUndoChecks('cn_2', TODAY)).ways).toEqual(['upi', 'cash']);
		await s.service.undoRefund('cn_2', write(), 'adm_owner', NOW);
		expect(s.reversed.map(([id]) => id)).toEqual(['jv_62', 'jv_65']);
	});

	it('pays the next refund under a new round: its keys and gateway references carry the undos', async () => {
		const s = setup();
		await s.service.undoRefund('cn_2', write(), 'adm_owner', NOW);
		await s.service.refund(
			'cn_2',
			{ how: 'by_hand', method: 'bank_transfer', ledgerId: 'led_hdfc', reference: 'REF-CN3' } as never,
			'adm_owner',
			NOW,
		);
		expect(s.posted.at(-1)).toMatchObject({ idempotencyKey: 'creditNoteRefund:cn_2~1' });
		const again = s.notes.get('cn_2') as CreditNote;
		expect(again.refund).toMatchObject({ status: 'paid', reference: 'REF-CN3' });
		expect(again.refund?.undone).toHaveLength(1);
	});

	it('money the buyer returned in cash goes into a cash box only by somebody who works there (R4-18)', async () => {
		const came = write({ how: 'came_back', on: TODAY, ledgerId: 'led_cash' });
		const into = (made: ReturnType<typeof setup>, rights?: ReturnType<typeof person>) =>
			made.service.undoRefund('cn_2', came, rights?.userId ?? 'adm_gar', NOW, null, rights);
		const box = { issues: [{ code: 'location_out_of_scope', params: { cashBox: 1 } }] };
		for (const rights of [person('adm_gar'), undefined]) {
			const made = setup({ noReturn: true });
			await expect(into(made, rights)).rejects.toMatchObject({ status: 403, response: box });
			expect([made.posted, made.audit, made.notes.get('cn_2')?.refund?.status]).toEqual([[], [], 'paid']);
		}
		for (const rights of [person('adm_bar'), person('adm_owner', true)]) {
			const made = setup({ noReturn: true });
			expect((await into(made, rights)).refund?.undone).toMatchObject([{ ledgerId: 'led_cash' }]);
			expect(made.posted).toHaveLength(1);
		}
	});

	it('is behind refund.action, wired into the credit notes routes', async () => {
		const returns = { refundUndoChecks: vi.fn(async () => 'checks'), undoRefund: vi.fn(async () => 'undo') };
		const c = new CreditNotesController(returns as never, {} as never, {} as never);
		expect(await c.refundUndoChecks('cn_2', { on: TODAY })).toBe('checks');
		// Nobody known by the right that posts into a closed day: the undo is dated by the open days only.
		expect(returns.refundUndoChecks).toHaveBeenCalledWith('cn_2', TODAY, expect.any(Date), false);
		const rights = { accountant: false, mayPostWhenClosed: false };
		const by = { userId: 'adm_owner', permissions: [] } as never;
		expect(await c.undoRefund('cn_2', write(), by)).toBe('undo');
		// The person goes along, whose locations say which cash boxes are theirs (R4-18).
		expect(returns.undoRefund).toHaveBeenLastCalledWith(
			'cn_2',
			write(),
			'adm_owner',
			expect.any(Date),
			expect.objectContaining(rights),
			by,
		);
		expect(await c.undoRefund('cn_2', write(), undefined)).toBe('undo');
		expect(returns.undoRefund).toHaveBeenLastCalledWith('cn_2', write(), null, expect.any(Date), rights, undefined);
		const perm = (m: keyof CreditNotesController) =>
			new Reflector().get(PERMISSIONS_KEY, CreditNotesController.prototype[m]);
		expect([perm('refundUndoChecks'), perm('undoRefund')]).toEqual([['refund.action'], ['refund.action']]);
	});
});

describe('the wallet’s moves after an undo (B7-ED5)', () => {
	it('keys a document’s move again by its round, so it is never taken for the first', async () => {
		const applied: Record<string, unknown>[] = [];
		const wallet = new WalletService({
			findByKey: async () => null,
			apply: async (entry: Record<string, unknown>) => (applied.push(entry), entry),
		} as never);
		const base = {
			customerId: 'cus_1',
			kind: 'refund' as const,
			amountINR: 500,
			order: { id: 'ord_1', number: 'ST-1' },
			document: { type: 'creditNote' as const, id: 'cn_2', number: 'CN/1' },
			by: null,
		};
		await wallet.move(base, NOW);
		await wallet.move({ ...base, generation: 2 }, NOW);
		expect(applied.map((e) => e['key'])).toEqual(['creditNote:cn_2:refund', 'creditNote:cn_2:refund~2']);
	});
});
