import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter, Router } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { DocumentLocksGateway } from '@core/accounts/document-locks.gateway';
import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { RefundVouchersGateway } from '@core/accounts/refund-vouchers.gateway';
import { ReturnsGateway } from '@core/accounts/returns.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { CreditNotePage } from './credit-note-page';

import type { CreditNote, SetOffView } from '@saha-textile/contracts';

/** W24: a business account that owes on two invoices, the older first. */
const owes = (patch: Partial<SetOffView> = {}): SetOffView => ({
	buyerName: 'Bose Boutique',
	rows: [
		{
			orderId: 'ord_b',
			orderNumber: 'ST-B',
			invoiceNumber: 'INV/26-27/000041',
			invoiceDate: '2026-11-02',
			dueOn: '2026-12-02',
			dueINR: 4_200,
		},
		{
			orderId: 'ord_a',
			orderNumber: 'ST-A',
			invoiceNumber: 'INV/26-27/000057',
			invoiceDate: '2026-11-18',
			dueOn: '2026-12-18',
			dueINR: 3_000,
		},
	],
	owedINR: 7_200,
	paypal: false,
	blocked: null,
	...patch,
});

const note = (patch: Partial<CreditNote> = {}) =>
	({
		id: 'cn_1',
		orderId: 'ord_1',
		status: 'draft',
		kind: 'goods_returned',
		version: 0,
		number: null,
		date: '2026-11-25',
		invoiceDate: '2026-11-18',
		invoiceNumber: 'TI/26-27/000145',
		orderNumber: 'ST-2611-482190',
		deadline: '2027-11-30',
		buyer: { name: 'Ananya Das' },
		placeOfSupply: '19',
		reason: 'Damaged',
		refundTo: 'original_payment',
		taxableINR: 0,
		cgstINR: 0,
		sgstINR: 0,
		igstINR: 0,
		totalINR: 0,
		lines: [
			{ lineId: 'delivery', delivery: true, ratePercent: 0 },
			{ lineId: 'a', delivery: false, ratePercent: 5 },
		],
		...patch,
	}) as unknown as CreditNote;

function setup(
	options: {
		fail?: boolean;
		checks?: Record<string, unknown>;
		id?: string | null;
		current?: CreditNote;
		permissions?: string[];
		/** W10: what the refund-split read answers, or 'down' when it fails. */
		split?:
			| {
					walletINR: number;
					restINR: number;
					markupINR?: number;
					markupPercent?: number;
					markupWhy?: string | null;
					paidFrom?: { method: string; gateway: string | null; reference: string | null }[];
					walletAskable?: boolean;
					/** Brief "Gift cards" A3: the gift card share, its lots and what each way paid. */
					giftCardINR?: number;
					giftCardLots?: unknown[];
					paidINR?: { giftCard: number; wallet: number; rest: number };
			  }
			| 'down';
		/** W24: what the set-off read answers (nothing owed by default), or 'down' when it fails. */
		setOff?: SetOffView | 'down';
	} = {},
) {
	const notifier = { showError: vi.fn(), showSuccess: vi.fn() };
	const opened: unknown[] = [];
	const fail = () => throwError(() => ({ error: { error: { message: 'credit_note_problem:past_deadline' } } }));
	const gateway = {
		creditNote: () => of(options.current ?? note()),
		saveDraft: vi.fn(() => (options.fail ? fail() : of(note()))),
		deleteDraft: vi.fn(() => of(undefined)),
		issue: vi.fn(() => (options.fail ? throwError(() => new Error('down')) : of(note({ status: 'issued' })))),
		creditNotePdf: vi.fn(() => of(new Blob(['%PDF']))),
		debitNotePdf: vi.fn(() => of(new Blob(['%PDF']))),
		cancelChecks: () =>
			of({
				monthFiled: false,
				booksClosed: false,
				refundPaid: false,
				superAdmin: true,
				allowed: true,
				month: '2026-11',
				...options.checks,
			}),
		cancel: vi.fn(() => of(note({ status: 'cancelled' }))),
		debitNote: vi.fn(() => of({ id: 'dn_1' })),
		refund: vi.fn(() => of(note({ status: 'issued' }))),
		refundSplit: vi.fn(() =>
			options.split === 'down'
				? throwError(() => new Error('down'))
				: of({
						markupINR: 0,
						markupPercent: 0,
						markupWhy: null,
						...(options.split ?? { walletINR: 0, restINR: 6_680 }),
					}),
		),
		getReturn: vi.fn(() => of({ id: 'ret_1', number: 'ST-2611-482190/R1' })),
		creditNoteLog: vi.fn(() =>
			of([
				{
					at: '2026-11-25T05:11:00.000Z',
					who: 'Meera',
					role: 'Store manager',
					action: 'creditNote.issue',
					diffs: [],
					metadata: { number: 'CN/26-27/000012' },
				},
			]),
		),
	};
	const refunds = {
		setOff: vi.fn(() =>
			options.setOff === 'down'
				? throwError(() => new Error('down'))
				: of(options.setOff ?? owes({ rows: [], owedINR: 0 })),
		),
	};
	const lock = {
		documentType: 'creditNote',
		documentId: 'cn_1',
		holderId: 'adm_1',
		holderName: 'Owner',
		since: '2026-11-25T05:00:00.000Z',
		lastActiveAt: '2026-11-25T05:00:00.000Z',
		releaseAskedBy: null,
		releaseAskedAt: null,
	};
	const locks = {
		claim: () => of(lock),
		current: () => of({ lock, role: null }),
		heartbeat: () => of({ held: true }),
		release: () => of(undefined),
	};
	const chart = {
		groups: [
			{ id: 'g_ca', systemKey: 'current_assets', parentId: null },
			{ id: 'g_bank', systemKey: 'bank_accounts', parentId: 'g_ca' },
			{ id: 'g_hdfc', systemKey: null, parentId: 'g_bank' },
			{ id: 'g_exp', systemKey: null, parentId: null },
		],
		ledgers: [
			{ id: 'led_hdfc', name: 'HDFC', groupId: 'g_hdfc', active: true },
			{ id: 'led_old', name: 'Old', groupId: 'g_bank', active: false },
			{ id: 'led_rent', name: 'Rent', groupId: 'g_exp', active: true },
			{ id: 'led_lost', name: 'Lost', groupId: 'g_gone', active: true },
		],
	};
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			CreditNotePage,
			TranslocoTestingModule.forRoot({
				langs: {
					en: {
						inv_outside_india: 'Outside India (96)',
						so_invoice_paid: '{{invoice}} paid',
						so_invoice_left: '{{invoice}} has {{left}} left',
					},
				},
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideRouter([]),
			provideTanStackQuery(new QueryClient()),
			{
				provide: ActivatedRoute,
				useValue: { paramMap: of(convertToParamMap(options.id === null ? {} : { id: options.id ?? 'cn_1' })) },
			},
			{ provide: ReturnsGateway, useValue: gateway },
			{ provide: RefundVouchersGateway, useValue: refunds },
			{
				provide: NgbModal,
				useValue: { open: (template: unknown) => (opened.push(template), { close: () => undefined }) },
			},
			{ provide: NotificationService, useValue: notifier },
			{ provide: LedgerGateway, useValue: { chart: () => of(chart) } },
			{
				provide: AuthStore,
				useValue: {
					permissions: signal(options.permissions ?? ['refund.action']),
					user: signal({ id: 'adm_1' }),
				},
			},
			{ provide: DocumentLocksGateway, useValue: locks },
		],
	});
	const fixture = TestBed.createComponent(CreditNotePage);
	const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
	return { fixture, page: fixture.componentInstance, gateway, notifier, navigate, opened, refunds };
}

describe('a credit note’s page (B4, B5, B8, B9)', () => {
	it('loads the note and works out what the page shows', async () => {
		const { fixture, page } = setup();
		expect([page.draft(), page.goodsKind(), page.taxHeads()]).toEqual([false, true, ['CGST', 'SGST']]);
		expect(page.logRows()).toEqual([]);
		expect([page.goods(), page.inputTax()]).toEqual([[], 0]);
		fixture.detectChanges();
		await vi.waitFor(() => expect(page.note.data()).toBeTruthy());
		expect([page.draft(), page.goodsKind(), page.taxHeads()]).toEqual([true, true, ['CGST 2.5%', 'SGST 2.5%']]);
		fixture.detectChanges();
		await vi.waitFor(() => expect(page.canEdit()).toBe(true));
		const priced = setup({ current: note({ kind: 'price_adjustment', lines: [] }) });
		priced.fixture.detectChanges();
		await vi.waitFor(() => expect(priced.page.note.data()).toBeTruthy());
		expect([priced.page.goodsKind(), priced.page.taxHeads()]).toEqual([false, ['CGST', 'SGST']]);
		const igst = setup({
			current: note({
				interState: true,
				lines: [
					{ lineId: 'a', ratePercent: 5 },
					{ lineId: 'b', ratePercent: 12 },
				] as never,
			}),
		});
		igst.fixture.detectChanges();
		await vi.waitFor(() => expect(igst.page.note.data()).toBeTruthy());
		expect(igst.page.taxHeads()).toEqual(['IGST']);
		const oneRate = setup({
			current: note({ interState: true, lines: [{ lineId: 'a', ratePercent: 5 }] as never }),
		});
		oneRate.fixture.detectChanges();
		await vi.waitFor(() => expect(oneRate.page.note.data()).toBeTruthy());
		expect(oneRate.page.taxHeads()).toEqual(['IGST 5%']);
		expect(setup({ id: null }).page.id()).toBe('');
	});

	it('names States and days, and keeps a draft’s quantities within the line', () => {
		const { page } = setup();
		expect(page.state('27')).toBe('Maharashtra (27)');
		expect(page.state('00')).toBe('00 (00)');
		expect(page.state('96')).toBe('Outside India (96)');
		expect(page.day('2026-11-25')).toBe('25 Nov 2026');
		expect(page.quantity('a', 2)).toBe(2);
		page.setQuantity('a', 5, 2);
		page.setQuantity('b', Number.NaN, 2);
		expect([page.quantity('a', 2), page.quantity('b', 2)]).toEqual([2, 0]);
		// Fabric is typed in metres and kept in tenths of a metre.
		page.setQuantity('f', 1.7, 25, 'MTR');
		expect([page.quantity('f', 25), page.perShown({ unit: 'MTR' }), page.perShown({ unit: 'PCS' })]).toEqual([
			17, 10, 1,
		]);
		expect(page.inr(4680)).toBe('₹4,680.00');
	});

	it('saves, deletes, issues and prints', async () => {
		Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL: () => undefined });
		vi.spyOn(window, 'open').mockReturnValue(null);
		const { page, gateway, navigate, notifier } = setup();
		page.setQuantity('a', 1, 2);
		await page.save(note());
		expect(gateway.saveDraft).toHaveBeenCalledWith('cn_1', { version: 0, lines: [{ lineId: 'a', quantity: 1 }] });
		expect(page.quantities()).toEqual({});
		await page.remove(note());
		expect(navigate).toHaveBeenCalledWith(['/order/details', 'ord_1']);
		await page.issue(note());
		await page.print(note());
		await page.printDebit('dn_1');
		expect(gateway.debitNotePdf).toHaveBeenCalledWith('dn_1');
		expect(notifier.showSuccess).toHaveBeenCalledTimes(3);
	});

	it('opens the cancel pop-up while the month is open, the blocked one once it isn’t, then cancels or undoes', async () => {
		const open = setup();
		await open.page.openCancel('cancel' as never, 'blocked' as never, note());
		expect(open.opened).toEqual(['cancel']);
		open.page.reason.set('Wrong invoice');
		await open.page.cancel(note());
		expect(open.gateway.cancel).toHaveBeenCalledWith('cn_1', 'Wrong invoice');
		for (const checks of [{ monthFiled: true }, { booksClosed: true }]) {
			const blocked = setup({ checks });
			await blocked.page.openCancel('cancel' as never, 'blocked' as never, note());
			expect(blocked.opened).toEqual(['blocked']);
			blocked.page.openDebit('debit' as never);
			blocked.page.reason.set('October filed');
			await blocked.page.debit(note());
			expect(blocked.gateway.debitNote).toHaveBeenCalledWith('cn_1', 'October filed');
		}
		const fresh = setup();
		fresh.page.openDebit('debit' as never);
		expect(fresh.opened).toEqual(['debit']);
	});

	it('says why a save was refused', async () => {
		const { page, notifier } = setup({ fail: true });
		await page.save(note());
		await page.issue(note());
		expect(notifier.showError).toHaveBeenCalledTimes(2);
		expect(page.busy()).toBe(false);
	});

	it('pays a rupee note into the wallet only with the buyer’s request, starting from its return’s (owner, 7 Dec 2026)', async () => {
		const request = { how: 'phone', words: 'Keep it', recordedBy: null, recordedAt: '2026-12-07T05:00:00.000Z' };
		const upi = [{ method: 'upi', gateway: null, reference: 'UTR1' }];
		const planned = note({
			status: 'issued',
			refundTo: 'wallet',
			buyerAsked: request as never,
			refund: { status: 'due' } as never,
		});
		const made = setup({
			current: planned,
			split: { walletINR: 0, restINR: 6_680, paidFrom: upi, walletAskable: true },
		});
		await made.page.openRefund('refund' as never, planned);
		expect([
			made.page.refundHow(),
			made.page.askedHow(),
			made.page.askedWords(),
			made.page.viaGateway(),
			made.page.toWalletAsked(),
			made.page.toWalletAll(),
		]).toEqual(['wallet', 'phone', 'Keep it', false, true, 6_680]);
		expect(made.page.originalLabel()).toContain('rf_choose_original');
		made.page.askedWords.set('  ');
		expect(made.page.canConfirm()).toBe(false);
		made.page.askedWords.set(' Keep it, please ');
		expect(made.page.canConfirm()).toBe(true);
		await made.page.refund(planned);
		expect(made.gateway.refund).toHaveBeenLastCalledWith('cn_1', {
			how: 'wallet',
			buyerAsked: { how: 'phone', words: 'Keep it, please' },
		});
		// The page shows the return's request while the wallet is planned.
		await vi.waitFor(() => expect(made.page.asked()).toEqual(request));

		// No request on the return and nothing taken by a gateway: by hand first, the fields empty.
		const plain = note({ status: 'issued', refund: { status: 'due' } as never });
		const hand = setup({
			current: plain,
			split: { walletINR: 0, restINR: 6_680, paidFrom: upi, walletAskable: true },
		});
		await hand.page.openRefund('refund' as never, plain);
		expect([hand.page.refundHow(), hand.page.askedHow(), hand.page.askedWords()]).toEqual(['by_hand', '', '']);
		// A payment by the gateway: the gateway first.
		const online = setup({
			current: plain,
			split: {
				walletINR: 0,
				restINR: 6_680,
				paidFrom: [{ method: 'gateway', gateway: 'ccavenue', reference: '113000123' }],
				walletAskable: true,
			},
		});
		// Before Refund now reads the split, the first choice names no payment and the wallet gets nothing extra.
		expect([online.page.originalLabel(), online.page.toWalletAll()]).toEqual(['rf_choose_original_plain', 0]);
		await online.page.openRefund('refund' as never, plain);
		expect([online.page.refundHow(), online.page.canConfirm()]).toEqual(['gateway', true]);
		// A planned wallet with no customer account to hold it starts the usual way.
		const guest = setup({ current: planned, split: { walletINR: 0, restINR: 6_680, walletAskable: false } });
		await guest.page.openRefund('refund' as never, planned);
		expect([guest.page.refundHow(), guest.page.askedHow()]).toEqual(['gateway', '']);
		// Paid to the wallet at the buyer's request: the request kept with the refund is the one shown.
		const paid = setup({
			current: note({ status: 'issued', refund: { status: 'paid', buyerAsked: request } as never }),
		});
		await vi.waitFor(() => expect(paid.page.asked()).toEqual(request));
		const none = setup({ current: note({ status: 'issued', buyerAsked: request as never }) });
		await vi.waitFor(() => expect(none.page.note.data()).toBeTruthy());
		expect(none.page.asked()).toBeNull();
	});

	it('splits a refund by how the order was paid when a gift card paid some of it (brief "Gift cards" A3)', async () => {
		const due = note({ status: 'issued', refund: { status: 'due' } as never });
		const lots = [
			{
				cardId: 'gc1',
				last4: '7Q4R',
				paidINR: 3000,
				backINR: 1200,
				until: '2027-04-05',
				why: { rule: 'grace', days: 90, cardExpiresOn: '2027-01-10' },
			},
		];
		const mixed = setup({
			current: due,
			split: {
				walletINR: 600,
				restINR: 1800,
				paidFrom: [{ method: 'upi', gateway: null, reference: 'UTR1' }],
				walletAskable: true,
				giftCardINR: 1200,
				giftCardLots: lots,
				paidINR: { giftCard: 3000, wallet: 1500, rest: 4500 },
			},
		});
		expect(mixed.page.giftSplit()).toBeNull();
		await mixed.page.openRefund('refund' as never, due);
		const rows = () => mixed.page.giftSplit()?.rows.map((row) => [row.by, row.paidINR, row.backINR, row.to]);
		expect(rows()).toEqual([
			['gc_split_by_card', 3000, 1200, 'gc_split_to_card'],
			['ord_method_upi', 4500, 1800, 'cn_refund_how_by_hand'],
			['ord_method_wallet', 1500, 600, 'rf_how_wallet'],
		]);
		expect(mixed.page.giftSplit()?.share).toBe('gc_split_share');
		expect(mixed.page.giftOnly()).toBe(false);
		mixed.page.refundHow.set('wallet');
		expect(rows()?.[1]?.[3]).toBe('rf_how_wallet');
		mixed.page.refundHow.set('gateway');
		expect(rows()?.[1]?.[3]).toBe('rf_choose_original');

		// Paid wholly by gift card: all of it comes back as lots, with no way back to choose.
		const only = setup({
			current: due,
			split: {
				walletINR: 0,
				restINR: 0,
				walletAskable: true,
				giftCardINR: 6680,
				giftCardLots: [{ ...lots[0], paidINR: 6680, backINR: 6680 }],
				paidINR: { giftCard: 6680, wallet: 0, rest: 0 },
			},
		});
		await only.page.openRefund('refund' as never, due);
		expect([only.page.giftOnly(), only.page.refundHow(), only.page.canConfirm()]).toEqual([true, 'gateway', true]);
		expect(only.page.giftSplit()?.rows).toHaveLength(1);
		await only.page.refund(due);
		expect(only.gateway.refund).toHaveBeenLastCalledWith('cn_1', { how: 'gateway' });
	});

	it('refunds a PayPal order’s note only to the customer’s wallet, and says where the rest of a mixed one goes (W10)', async () => {
		const due = note({ status: 'issued', refund: { status: 'due' } as never });
		const wallet = setup({ current: due, split: { walletINR: 6_680, restINR: 0 } });
		await wallet.page.openRefund('refund' as never, due);
		expect([wallet.page.walletOnly(), wallet.page.refundHow(), wallet.page.canConfirm()]).toEqual([
			true,
			'wallet',
			true,
		]);
		expect(wallet.opened).toEqual(['refund']);
		await wallet.page.refund(due);
		expect(wallet.gateway.refund).toHaveBeenLastCalledWith('cn_1', { how: 'wallet', buyerAsked: null });

		const mixed = setup({ current: due, split: { walletINR: 2_004, restINR: 4_676 } });
		await mixed.page.openRefund('refund' as never, due);
		expect([mixed.page.walletOnly(), mixed.page.refundHow(), mixed.page.split()?.walletINR]).toEqual([
			false,
			'gateway',
			2_004,
		]);

		const down = setup({ current: due, split: 'down' });
		await down.page.openRefund('refund' as never, due);
		expect(down.opened).toEqual([]);
		expect(down.notifier.showError).toHaveBeenCalled();
	});

	it('shows the PayPal mark-up given back or kept, by the return’s reason, and what reaches the wallet (W10, version 4)', async () => {
		const due = note({ status: 'issued', refund: { status: 'due' } as never });
		const back = setup({
			current: due,
			split: { walletINR: 10_000, restINR: 0, markupINR: 600, markupPercent: 6, markupWhy: 'damaged_on_arrival' },
		});
		expect([back.page.markup(), back.page.toWallet()]).toEqual([null, 0]);
		await back.page.openRefund('refund' as never, due);
		expect(back.page.markup()).toEqual({
			percent: 6,
			back: true,
			amountINR: 600,
			why: 'ret_reason_damaged_on_arrival',
		});
		expect(back.page.toWallet()).toBe(10_600);
		const lost = setup({
			current: due,
			split: { walletINR: 10_000, restINR: 0, markupINR: 600, markupPercent: 6, markupWhy: 'lost_in_transit' },
		});
		await lost.page.openRefund('refund' as never, due);
		expect(lost.page.markup()?.why).toBe('cn_markup_why_lost_in_transit');
		const kept = setup({
			current: due,
			split: { walletINR: 10_000, restINR: 0, markupINR: 0, markupPercent: 6, markupWhy: 'changed_mind' },
		});
		await kept.page.openRefund('refund' as never, due);
		expect([kept.page.markup()?.back, kept.page.toWallet()]).toEqual([false, 10_000]);
		// No PayPal share, or an older server that sends no reason: no mark-up row.
		for (const split of [
			{ walletINR: 2_000, restINR: 0, markupINR: 0, markupPercent: 0, markupWhy: 'changed_mind' },
			{ walletINR: 2_000, restINR: 0, markupINR: 0, markupPercent: 6, markupWhy: null },
		]) {
			const plain = setup({ current: due, split });
			await plain.page.openRefund('refund' as never, due);
			expect(plain.page.markup()).toBeNull();
		}
	});

	it('offers Refund now on an issued note with a refund due, paying by gateway or by hand from a cash or bank ledger', async () => {
		const due = note({ status: 'issued', refund: { status: 'due' } as never });
		const { fixture, page, gateway, opened } = setup({ current: due });
		expect(page.payFrom()).toEqual([]);
		fixture.detectChanges();
		await vi.waitFor(() => expect(page.canRefund()).toBe(true));
		await vi.waitFor(() => expect(page.payFrom().map((l) => l.id)).toEqual(['led_hdfc']));
		await page.openRefund('refund' as never, due);
		expect(opened).toEqual(['refund']);
		expect([page.walletOnly(), page.refundHow()]).toEqual([false, 'gateway']);
		await page.refund(due);
		expect(gateway.refund).toHaveBeenLastCalledWith('cn_1', { how: 'gateway' });
		page.refundHow.set('by_hand');
		page.refundLedger.set('led_hdfc');
		page.refundReference.set('UTR123456');
		await page.refund(due);
		expect(gateway.refund).toHaveBeenLastCalledWith('cn_1', {
			how: 'by_hand',
			method: 'bank_transfer',
			ledgerId: 'led_hdfc',
			reference: 'UTR123456',
		});
		for (const current of [
			note({ status: 'issued', refund: { status: 'kept' } as never }),
			note({ status: 'issued', debitNoteId: 'dn_1', refund: { status: 'due' } as never }),
		]) {
			const other = setup({ current });
			other.fixture.detectChanges();
			await vi.waitFor(() => expect(other.page.note.data()).toBeTruthy());
			expect(other.page.canRefund()).toBe(false);
		}
		const noRight = setup({ current: due, permissions: [] });
		noRight.fixture.detectChanges();
		await vi.waitFor(() => expect(noRight.page.note.data()).toBeTruthy());
		expect(noRight.page.canRefund()).toBe(false);
	});

	it('sets a refund off against the business’s unpaid invoices, oldest first, in whole or in part (W24)', async () => {
		const due = note({
			status: 'issued',
			number: 'CN/26-27/000044',
			totalINR: 6_000,
			refund: { status: 'due' } as never,
		});
		// Before Refund now opens, nothing is set off.
		const whole = setup({ current: due, setOff: owes() });
		expect([whole.page.setOffShown(), whole.page.settingOff(), whole.page.setOffPlan().offINR]).toEqual([
			false,
			false,
			0,
		]);
		whole.fixture.detectChanges();
		await vi.waitFor(() => expect(whole.page.note.data()).toBeTruthy());
		await whole.page.openRefund('refund' as never, due);
		expect(whole.refunds.setOff).toHaveBeenCalledWith('ord_1');
		expect([whole.page.settingOff(), whole.page.payoutShown(), whole.page.canConfirm()]).toEqual([
			true,
			false,
			true,
		]);
		expect(whole.page.setOffPlan()).toMatchObject({ offINR: 6_000, restINR: 0 });
		expect(whole.page.setOffInvoices()).toBe('INV/26-27/000041 paid; INV/26-27/000057 has ₹1,200.00 left.');
		// A refund by hand with no ledger doesn't hold back a set-off that pays nothing out.
		whole.page.refundHow.set('by_hand');
		expect(whole.page.canConfirm()).toBe(true);
		await whole.page.refund(due);
		expect(whole.gateway.refund).toHaveBeenLastCalledWith('cn_1', { how: 'set_off', rest: null });
		expect(whole.notifier.showSuccess).toHaveBeenLastCalledWith('cn_set_off_done');

		// They owe less than the note: the rest goes back the way picked, a refund by hand naming its ledger.
		const part = setup({ current: due, setOff: owes({ rows: [owes().rows[1] as never], owedINR: 3_000 }) });
		part.fixture.detectChanges();
		await vi.waitFor(() => expect(part.page.note.data()).toBeTruthy());
		await part.page.openRefund('refund' as never, due);
		expect(part.page.setOffPlan()).toMatchObject({ offINR: 3_000, restINR: 3_000 });
		expect(part.page.payoutShown()).toBe(true);
		part.page.refundHow.set('by_hand');
		expect(part.page.canConfirm()).toBe(false);
		part.page.refundLedger.set('led_hdfc');
		part.page.refundReference.set('UTR123456');
		expect(part.page.canConfirm()).toBe(true);
		await part.page.refund(due);
		expect(part.gateway.refund).toHaveBeenLastCalledWith('cn_1', {
			how: 'set_off',
			rest: { how: 'by_hand', method: 'bank_transfer', ledgerId: 'led_hdfc', reference: 'UTR123456' },
		});
		part.page.busy.set(true);
		expect(part.page.canConfirm()).toBe(false);
		part.page.busy.set(false);
		// Picking "Refund it" sends it back the usual way.
		part.page.setOffPick.set(false);
		part.page.refundHow.set('gateway');
		await part.page.refund(due);
		expect(part.gateway.refund).toHaveBeenLastCalledWith('cn_1', { how: 'gateway' });
		expect(part.notifier.showSuccess).toHaveBeenLastCalledWith('cn_refunded');
	});

	it('sends a PayPal note’s rest to the wallet, keeps set-off greyed while its switch is off, and refunds when the read fails (W24)', async () => {
		const due = note({ status: 'issued', totalINR: 6_000, refund: { status: 'due' } as never });
		const wallet = { walletINR: 6_000, restINR: 0 };
		const allowed = setup({
			current: due,
			split: wallet,
			setOff: owes({ rows: [owes().rows[1] as never], owedINR: 3_000, paypal: true }),
		});
		allowed.fixture.detectChanges();
		await vi.waitFor(() => expect(allowed.page.note.data()).toBeTruthy());
		await allowed.page.openRefund('refund' as never, due);
		expect([allowed.page.settingOff(), allowed.page.payoutShown()]).toEqual([true, false]);
		await allowed.page.refund(due);
		expect(allowed.gateway.refund).toHaveBeenLastCalledWith('cn_1', {
			how: 'set_off',
			rest: { how: 'wallet', buyerAsked: null },
		});

		const blocked = setup({
			current: due,
			split: wallet,
			setOff: owes({ paypal: true, blocked: 'paypal_set_off_off' }),
		});
		await blocked.page.openRefund('refund' as never, due);
		expect([blocked.page.setOffShown(), blocked.page.settingOff(), blocked.page.payoutShown()]).toEqual([
			true,
			false,
			true,
		]);
		await blocked.page.refund(due);
		expect(blocked.gateway.refund).toHaveBeenLastCalledWith('cn_1', { how: 'wallet', buyerAsked: null });
		// The note isn't read here yet: nothing to set off.
		expect(blocked.page.setOffPlan().offINR).toBe(0);

		const down = setup({ current: due, setOff: 'down' });
		await down.page.openRefund('refund' as never, due);
		expect([down.opened, down.page.setOffView(), down.page.setOffShown()]).toEqual([['refund'], null, false]);
	});

	it('shows an issued note’s edit log, its return, and what it changed piece by piece', async () => {
		const issued = note({
			status: 'issued',
			returnId: 'ret_1',
			number: 'CN/26-27/000012',
			date: '2026-11-25',
			cgstINR: 111.43,
			sgstINR: 111.43,
			lines: [
				{ lineId: 'delivery', delivery: true, ratePercent: 0, quantity: 0 },
				{ lineId: 'a', title: 'Banarasi', quantity: 1, outcome: 'restock', unitCostINR: 3_120, ratePercent: 5 },
				{ lineId: 'b', title: 'Cotton', quantity: 2, outcome: 'write_off', unitCostINR: 1_000, ratePercent: 5 },
				{ lineId: 'c', title: 'Old', quantity: 1, outcome: 'write_off', unitCostINR: null, ratePercent: 5 },
				{ lineId: 'd', title: 'Price only', quantity: 1, outcome: null, ratePercent: 5 },
			] as never,
		});
		const { fixture, page } = setup({ current: issued });
		fixture.detectChanges();
		await vi.waitFor(() => expect(page.logRows()).toHaveLength(1));
		expect(page.logRows()[0]).toMatchObject({ who: 'Meera (Store manager)', after: 'CN/26-27/000012' });
		await vi.waitFor(() => expect(page.returnEntry.data()?.number).toBe('ST-2611-482190/R1'));
		expect(page.goods().map((l) => l.lineId)).toEqual(['a', 'b', 'c']);
		expect(page.inputTax()).toBe(100);
		expect(page.month()).toBe('November');
		expect(page.taxOf(issued)).toBe(222.86);
		expect(page.effectLine(issued.lines[1]!)).toEqual({
			key: 'cn_effect_line_restock',
			params: { qty: 1, title: 'Banarasi', cost: '₹3,120.00' },
		});
		expect(page.effectLine(issued.lines[3]!).params['cost']).toBe('₹0.00');
		page.editable.set(true);
		expect(page.canEdit()).toBe(false);
		fixture.detectChanges();
		const fresh = setup({ id: null });
		expect(fresh.page.month()).toBe('January');
		expect([fresh.page.monthLabel('2026-11'), fresh.page.monthLabel('')]).toEqual(['November 2026', '']);
	});
});
