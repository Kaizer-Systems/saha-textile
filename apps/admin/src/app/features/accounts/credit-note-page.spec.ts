import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter, Router } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CASH_SHORT, CASH_SHORT_SAID, refused, speak } from '@core/accounts/cash-short.testing';
import { DocumentLocksGateway } from '@core/accounts/document-locks.gateway';
import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { RefundVouchersGateway } from '@core/accounts/refund-vouchers.gateway';
import { ReturnsGateway } from '@core/accounts/returns.gateway';
import { setDateLanguage } from '@core/i18n/date-language';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { CreditNotePage } from './credit-note-page';

import type { CreditNoteRefundSplit, CreditNoteView, SetOffView } from '@saha-textile/contracts';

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

/** A note as its page opens it; its refund, while due, may give back all of it unless a test says less. */
const note = (patch: Partial<CreditNoteView> = {}) =>
	({
		id: 'cn_1',
		orderId: 'ord_1',
		status: 'draft',
		kind: 'goods_returned',
		commercial: false,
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
		refundableINR: patch.refund?.status === 'due' ? (patch.totalINR ?? 0) : 0,
		refundedINR: patch.refund && patch.refund.status !== 'due' ? (patch.totalINR ?? 0) : 0,
		lines: [
			{ lineId: 'delivery', delivery: true, ratePercent: 0 },
			{ lineId: 'a', delivery: false, ratePercent: 5 },
		],
		...patch,
	}) as unknown as CreditNoteView;

function setup(
	options: {
		fail?: boolean;
		checks?: Record<string, unknown>;
		id?: string | null;
		current?: CreditNoteView;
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
					/** Each payment the rest goes back to, one row each (19 Dec 2026). */
					rest?: CreditNoteRefundSplit['rest'];
			  }
			| 'down';
		/** W24: what the set-off read answers (nothing owed by default), or 'down' when it fails. */
		setOff?: SetOffView | 'down';
		/** The chart of accounts can't be read. */
		chartDown?: boolean;
		/** The books hold a cash ledger too, and it is the cash box of a location this person doesn't work at. */
		cashElsewhere?: boolean;
		/** A cash box of the person's own location. */
		ownTill?: boolean;
		/** B7-ED5: what the refund's entry reads, and what the Reverse this refund pop-up closes with. */
		voucher?: unknown;
		undone?: unknown;
	} = {},
) {
	const notifier = { showError: vi.fn(), showSuccess: vi.fn() };
	const opened: unknown[] = [];
	const started: unknown[][] = [];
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
				refundSending: false,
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
			{ id: 'g_cash', systemKey: 'cash_in_hand', parentId: 'g_ca' },
		],
		ledgers: [
			{ id: 'led_hdfc', name: 'HDFC', groupId: 'g_hdfc', active: true },
			{ id: 'led_old', name: 'Old', groupId: 'g_bank', active: false },
			{ id: 'led_rent', name: 'Rent', groupId: 'g_exp', active: true },
			{ id: 'led_lost', name: 'Lost', groupId: 'g_gone', active: true },
			...(options.cashElsewhere || options.ownTill
				? [{ id: 'led_till', name: 'Till', groupId: 'g_cash', active: true }]
				: []),
		],
		othersCashBoxes: options.cashElsewhere ? ['led_till'] : [],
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
			// A read that fails is not asked again, so its words show at once.
			provideTanStackQuery(
				new QueryClient(options.chartDown ? { defaultOptions: { queries: { retry: false } } } : {}),
			),
			{
				provide: ActivatedRoute,
				useValue: { paramMap: of(convertToParamMap(options.id === null ? {} : { id: options.id ?? 'cn_1' })) },
			},
			{ provide: ReturnsGateway, useValue: gateway },
			{ provide: RefundVouchersGateway, useValue: refunds },
			{
				provide: NgbModal,
				useValue: {
					open: (template: unknown) => (
						opened.push(template),
						{
							close: () => undefined,
							componentInstance: {
								start: vi.fn(async (...args: unknown[]) => void started.push(args)),
							},
							get result() {
								return options.undone
									? Promise.resolve(options.undone)
									: Promise.reject(new Error('closed'));
							},
						}
					),
				},
			},
			{ provide: NotificationService, useValue: notifier },
			{
				provide: LedgerGateway,
				useValue: {
					chart: () => (options.chartDown ? throwError(() => new Error('down')) : of(chart)),
					voucher: () => of(options.voucher ?? null),
				},
			},
			{
				provide: AuthStore,
				useValue: {
					permissions: signal(options.permissions ?? ['accounts.index', 'refund.action']),
					user: signal({ id: 'adm_1' }),
				},
			},
			{ provide: DocumentLocksGateway, useValue: locks },
		],
	});
	const fixture = TestBed.createComponent(CreditNotePage);
	const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
	return { fixture, page: fixture.componentInstance, gateway, notifier, navigate, opened, refunds, started };
}

describe('a credit note’s page (B4, B5, B8, B9)', () => {
	it('says what the note changed: only lowered what is owed, kept on the buyer’s account, or a refund due', async () => {
		const read = async (current: CreditNoteView) => {
			const { fixture, page } = setup({ current });
			expect(page.effect()).toEqual({ state: 'due', amountINR: 0 });
			fixture.detectChanges();
			await vi.waitFor(() => expect(page.note.data()).toBeTruthy());
			return page.effect();
		};
		const due = { status: 'due' } as never;
		const owing = note({ status: 'issued', refund: due, totalINR: 1_200, refundableINR: 0 });
		expect(await read(owing)).toEqual({ state: 'lowered', amountINR: 1_200 });
		const kept = note({ refundTo: 'customer_account' as never, totalINR: 900 });
		expect(await read(kept)).toEqual({ state: 'kept', amountINR: 900 });
		expect(await read(note({ totalINR: 700 }))).toEqual({ state: 'due', amountINR: 700 });
	});

	it('says why a way back has no account: may not read them, could not be read, or none is set up', async () => {
		const refunding = { current: note({ status: 'issued', refund: { status: 'due' } as never, totalINR: 500 }) };
		expect(setup({ ...refunding, permissions: ['orders.index'] }).page.noLedgers()).toBe('not_allowed');
		const reading = setup(refunding);
		expect(reading.page.noLedgers()).toBeNull();
		reading.fixture.detectChanges();
		await vi.waitFor(() => expect(reading.page.noLedgers()).toBe('none'));
		const down = setup({ ...refunding, chartDown: true });
		down.fixture.detectChanges();
		await vi.waitFor(() => expect(down.page.noLedgers()).toBe('failed'));
		expect(down.page.noCash()).toBe('failed');
	});

	it('pays no cash out of a box of a location the person doesn’t work at, and says so (R4-18)', async () => {
		const refunding = { current: note({ status: 'issued', refund: { status: 'due' } as never, totalINR: 500 }) };
		const { fixture, page } = setup({ ...refunding, cashElsewhere: true });
		fixture.detectChanges();
		await vi.waitFor(() => expect(page.noCash()).toBe('none_here'));
		expect([page.cashLedgers(), page.bankLedgers().map((l) => l.id)]).toEqual([[], ['led_hdfc']]);
		expect(page.noLedgers()).toBe('none');
	});

	it('loads the note and works out what the page shows', async () => {
		const { fixture, page } = setup({ permissions: ['accounts.index', 'accounts.post', 'refund.action'] });
		expect([page.draft(), page.goodsKind(), page.taxHeads()]).toEqual([false, true, ['CGST', 'SGST']]);
		expect(page.history()).toEqual([]);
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

	it('says on a draft past the last day to lower GST that it is a commercial credit note, and issues it as one (QG)', async () => {
		const late = note({ commercial: true, totalINR: 5_250, cgstINR: 125, sgstINR: 125, deadline: '2026-11-30' });
		const { fixture, page, gateway } = setup({
			current: late,
			permissions: ['accounts.index', 'accounts.post', 'refund.action'],
		});
		fixture.detectChanges();
		await vi.waitFor(() => expect(page.note.data()).toBeTruthy());
		fixture.detectChanges();
		const shown = fixture.nativeElement as HTMLElement;
		expect(shown.querySelector('#cn_commercial')?.classList).toContain('alert-warning');
		for (const word of [
			'cn_title_commercial',
			'cn_commercial_draft',
			'cn_kind_goods_returned_commercial',
			'cn_effect_tax_commercial',
		])
			expect(shown.textContent).toContain(word);
		expect(shown.querySelector('#cn_issue')?.textContent).toContain('cn_issue_commercial');
		// No GST comes off, so no tax is taken off beside "Output tax".
		expect(shown.textContent).toContain('₹0.00');
		expect(shown.textContent).not.toContain('−₹250.00');
		await page.issue(late);
		expect(gateway.issue).toHaveBeenCalledWith('cn_1', 0, true);
	});

	it('names an issued commercial credit note, and what undoing it does (QG)', async () => {
		const issued = note({
			commercial: true,
			status: 'issued',
			number: 'CC/26-27/000001',
			kind: 'lost_in_transit',
			totalINR: 5_250,
		});
		const { fixture, page } = setup({ current: issued });
		fixture.detectChanges();
		await vi.waitFor(() => expect(page.note.data()).toBeTruthy());
		fixture.detectChanges();
		const shown = fixture.nativeElement as HTMLElement;
		expect(shown.querySelector('#cn_commercial')?.className).toBe('alert alert-light border');
		expect(shown.textContent).toContain('cn_commercial_issued');
		expect(shown.textContent).toContain('cn_issued_line_commercial');
		expect([page.kindWord('cn_debit_info', issued), page.kindWord('cn_debit_info', note())]).toEqual([
			'cn_debit_info_commercial',
			'cn_debit_info',
		]);
	});

	it('reads the note again when it became another kind while the page was open (QG)', async () => {
		const { fixture, page, gateway, notifier } = setup();
		fixture.detectChanges();
		await vi.waitFor(() => expect(page.note.data()?.commercial).toBe(false));
		gateway.issue.mockReturnValueOnce(
			throwError(() => ({ error: { error: { message: 'credit_note_kind_changed' } } })) as never,
		);
		gateway.creditNote = () => of(note({ commercial: true }));
		const words = speak('en');
		await page.issue(note());
		expect(notifier.showError).toHaveBeenCalledWith(words['ret_problem_credit_note_kind_changed']);
		expect(notifier.showSuccess).not.toHaveBeenCalled();
		await vi.waitFor(() => expect(page.note.data()?.commercial).toBe(true));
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
		const upiRow: NonNullable<CreditNoteRefundSplit['rest']>[number] = {
			paymentId: 'pm_upi',
			method: 'upi',
			gateway: null,
			reference: 'UTR1',
			instrumentName: null,
			paidINR: 6_680,
			backINR: 6_680,
		};
		const rupees = { walletINR: 0, restINR: 6_680, paidFrom: upi, walletAskable: true, rest: [upiRow] };
		const paidINR = { giftCard: 0, wallet: 0, rest: 6_680 };
		const planned = note({
			status: 'issued',
			refundTo: 'wallet',
			buyerAsked: request as never,
			refund: { status: 'due' } as never,
		});
		const made = setup({ current: planned, split: { ...rupees, paidINR } });
		await made.page.openRefund('refund' as never, planned);
		const choice = () => made.page.rowChoices()['pm_upi'];
		expect(choice()).toMatchObject({ open: true, how: 'wallet', askedHow: 'phone', askedWords: 'Keep it' });
		expect(made.page.refundTable()?.rows[0]?.label).toContain('rf_own_upi');
		made.page.rowChoices.update((all) => ({ pm_upi: { ...all['pm_upi']!, askedWords: '  ' } }));
		expect(made.page.canConfirm()).toBe(false);
		made.page.rowChoices.update((all) => ({ pm_upi: { ...all['pm_upi']!, askedWords: ' Keep it, please ' } }));
		expect(made.page.canConfirm()).toBe(true);
		await made.page.refund(planned);
		expect(made.gateway.refund).toHaveBeenLastCalledWith('cn_1', {
			how: 'each',
			payments: [
				{ paymentId: 'pm_upi', way: { how: 'wallet', buyerAsked: { how: 'phone', words: 'Keep it, please' } } },
			],
		});
		// The page shows the return's request while the wallet is planned.
		await vi.waitFor(() => expect(made.page.asked()).toEqual(request));

		// No request on the return and nothing taken by a gateway: by hand first, the fields empty.
		const plain = note({ status: 'issued', refund: { status: 'due' } as never });
		const hand = setup({ current: plain, split: { ...rupees, paidINR } });
		await hand.page.openRefund('refund' as never, plain);
		expect(hand.page.rowChoices()['pm_upi']).toMatchObject({ open: false, how: 'upi', askedHow: '' });
		// Its own way needs its UTR.
		expect(hand.page.canConfirm()).toBe(false);
		// A payment by the gateway: the gateway first, nothing to type.
		const online = setup({
			current: plain,
			split: {
				...rupees,
				paidINR,
				rest: [
					{ ...upiRow, paymentId: 'pm_on', method: 'gateway', gateway: 'ccavenue', reference: '113000123' },
				],
			},
		});
		// Before Refund now reads the split, there is no table.
		expect(online.page.refundTable()).toBeNull();
		await online.page.openRefund('refund' as never, plain);
		expect([online.page.rowChoices()['pm_on']?.how, online.page.canConfirm()]).toEqual(['gateway', true]);
		// A planned wallet with no customer account to hold it starts the usual way.
		const guest = setup({ current: planned, split: { ...rupees, paidINR, walletAskable: false } });
		await guest.page.openRefund('refund' as never, planned);
		expect(guest.page.rowChoices()['pm_upi']).toMatchObject({ how: 'upi', askedHow: '' });
		// Start a return's pick for the payment: Refund now opens on it.
		const picked = note({
			status: 'issued',
			refund: { status: 'due' } as never,
			refundWays: [{ paymentId: 'pm_upi', how: 'cash' }],
		});
		const cash = setup({ current: picked, split: { ...rupees, paidINR } });
		await cash.page.openRefund('refund' as never, picked);
		expect(cash.page.rowChoices()['pm_upi']).toMatchObject({ open: true, how: 'cash' });
		// A plan for the wallet with no request kept: its own way.
		const unasked = note({
			status: 'issued',
			refund: { status: 'due' } as never,
			refundWays: [{ paymentId: 'pm_upi', how: 'wallet' }],
		});
		const own = setup({ current: unasked, split: { ...rupees, paidINR } });
		await own.page.openRefund('refund' as never, unasked);
		expect(own.page.rowChoices()['pm_upi']).toMatchObject({ open: false, how: 'upi' });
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
				rest: [
					{
						paymentId: 'pm_upi',
						method: 'upi',
						gateway: null,
						reference: 'UTR1',
						instrumentName: null,
						paidINR: 4500,
						backINR: 1800,
					},
				],
			},
		});
		expect(mixed.page.refundTable()).toBeNull();
		await mixed.page.openRefund('refund' as never, due);
		expect(mixed.page.refundTable()?.rows.map((row) => [row.kind, row.by, row.paidINR, row.backINR])).toEqual([
			['card', 'gc_split_by_card', 3000, 1200],
			['rupee', 'ord_method_upi', 4500, 1800],
			['wallet', 'ord_method_wallet', 1500, 600],
		]);
		expect(mixed.page.refundTable()?.share).toBe('gc_split_share');
		expect(mixed.page.giftOnly()).toBe(false);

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
		expect([only.page.giftOnly(), only.page.canConfirm()]).toEqual([true, true]);
		expect(only.page.refundTable()?.rows).toHaveLength(1);
		await only.page.refund(due);
		expect(only.gateway.refund).toHaveBeenLastCalledWith('cn_1', { how: 'gateway' });
	});

	it('refunds a PayPal order’s note only to the customer’s wallet, and says where the rest of a mixed one goes (W10)', async () => {
		const due = note({ status: 'issued', refund: { status: 'due' } as never });
		const wallet = setup({ current: due, split: { walletINR: 6_680, restINR: 0 } });
		await wallet.page.openRefund('refund' as never, due);
		expect([wallet.page.walletOnly(), wallet.page.canConfirm()]).toEqual([true, true]);
		expect(wallet.opened).toEqual(['refund']);
		await wallet.page.refund(due);
		expect(wallet.gateway.refund).toHaveBeenLastCalledWith('cn_1', { how: 'wallet', buyerAsked: null });

		const mixed = setup({ current: due, split: { walletINR: 2_004, restINR: 4_676 } });
		await mixed.page.openRefund('refund' as never, due);
		expect([mixed.page.walletOnly(), mixed.page.split()?.walletINR]).toEqual([false, 2_004]);

		const down = setup({ current: due, split: 'down' });
		await down.page.openRefund('refund' as never, due);
		expect(down.opened).toEqual([]);
		expect(down.notifier.showError).toHaveBeenCalled();
	});

	it('words a refund refused by its own rules as Cancel and refund does (one way per payment, 19 Dec 2026)', async () => {
		const due = note({ status: 'issued', refund: { status: 'due' } as never });
		const refused = setup({ current: due, split: { walletINR: 6_680, restINR: 0 } });
		refused.gateway.refund.mockReturnValueOnce(
			throwError(() => ({ error: { error: { message: 'refund_payment_way_missing' } } })) as never,
		);
		const words = speak('en');
		await refused.page.openRefund('refund' as never, due);
		await refused.page.refund(due);
		expect(refused.notifier.showError).toHaveBeenCalledWith(words['rf_problem_refund_payment_way_missing']);
		expect(refused.page.busy()).toBe(false);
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
		// Pieces cancelled before they left have no return: the note's own kind is the reason.
		const cancelled = setup({
			current: due,
			split: { walletINR: 10_000, restINR: 0, markupINR: 0, markupPercent: 6, markupWhy: 'not_sent' },
		});
		await cancelled.page.openRefund('refund' as never, due);
		expect(cancelled.page.markup()?.why).toBe('cn_markup_why_not_sent');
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
		const due = note({ status: 'issued', totalINR: 6_680, refund: { status: 'due' } as never });
		const onlineRow: NonNullable<CreditNoteRefundSplit['rest']>[number] = {
			paymentId: 'pm_on',
			method: 'gateway',
			gateway: 'ccavenue',
			reference: '113000123',
			instrumentName: null,
			paidINR: 6_680,
			backINR: 6_680,
		};
		const { fixture, page, gateway, opened } = setup({
			current: due,
			split: {
				walletINR: 0,
				restINR: 6_680,
				rest: [onlineRow],
				paidINR: { giftCard: 0, wallet: 0, rest: 6_680 },
			},
		});
		expect([page.bankLedgers(), page.cashLedgers()]).toEqual([[], []]);
		fixture.detectChanges();
		await vi.waitFor(() => expect(page.canRefund()).toBe(true));
		await vi.waitFor(() => expect(page.bankLedgers().map((l) => l.id)).toEqual(['led_hdfc']));
		expect(page.cashLedgers()).toEqual([]);
		await page.openRefund('refund' as never, due);
		expect(opened).toEqual(['refund']);
		expect(page.walletOnly()).toBe(false);
		await page.refund(due);
		expect(gateway.refund).toHaveBeenLastCalledWith('cn_1', {
			how: 'each',
			payments: [{ paymentId: 'pm_on', way: { how: 'gateway' } }],
		});
		page.rowChoices.update((all) => ({
			pm_on: { ...all['pm_on']!, open: true, how: 'bank_transfer', reference: 'UTR123456' },
		}));
		await page.refund(due);
		expect(gateway.refund).toHaveBeenLastCalledWith('cn_1', {
			how: 'each',
			payments: [
				{ paymentId: 'pm_on', way: { how: 'bank_transfer', ledgerId: 'led_hdfc', reference: 'UTR123456' } },
			],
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
		// A row not ready doesn't hold back a set-off that pays nothing out.
		expect(whole.page.canConfirm()).toBe(true);
		await whole.page.refund(due);
		expect(whole.gateway.refund).toHaveBeenLastCalledWith('cn_1', { how: 'set_off', rest: null });
		expect(whole.notifier.showSuccess).toHaveBeenLastCalledWith('cn_set_off_done');

		// They owe less than the note: the rest goes back the way picked, a refund by hand naming its ledger.
		const part = setup({
			current: due,
			setOff: owes({ rows: [owes().rows[1] as never], owedINR: 3_000 }),
			split: {
				walletINR: 0,
				restINR: 6_000,
				paidINR: { giftCard: 0, wallet: 0, rest: 6_000 },
				rest: [
					{
						paymentId: 'pm_upi',
						method: 'upi',
						gateway: null,
						reference: 'UTR9',
						instrumentName: null,
						paidINR: 6_000,
						backINR: 6_000,
					},
				],
			},
		});
		part.fixture.detectChanges();
		await vi.waitFor(() => expect(part.page.bankLedgers()).toHaveLength(1));
		await part.page.openRefund('refund' as never, due);
		expect(part.page.setOffPlan()).toMatchObject({ offINR: 3_000, restINR: 3_000 });
		expect(part.page.payoutShown()).toBe(true);
		expect(part.page.canConfirm()).toBe(false);
		part.page.rowChoices.update((all) => ({ pm_upi: { ...all['pm_upi']!, reference: 'UTR123456' } }));
		expect(part.page.canConfirm()).toBe(true);
		await part.page.refund(due);
		const upiWay = {
			how: 'each',
			payments: [{ paymentId: 'pm_upi', way: { how: 'upi', ledgerId: 'led_hdfc', reference: 'UTR123456' } }],
		};
		expect(part.gateway.refund).toHaveBeenLastCalledWith('cn_1', { how: 'set_off', rest: upiWay });
		part.page.busy.set(true);
		expect(part.page.canConfirm()).toBe(false);
		part.page.busy.set(false);
		// Picking "Refund it" sends it back the usual way.
		part.page.setOffPick.set(false);
		await part.page.refund(due);
		expect(part.gateway.refund).toHaveBeenLastCalledWith('cn_1', upiWay);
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
		await vi.waitFor(() => expect(page.history()).toHaveLength(1));
		expect(page.history()[0]).toMatchObject({
			who: 'Meera',
			lines: ['vh_field_set'],
		});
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

describe('a refund of less than the note’s total', () => {
	/** ₹4,680 returned on an order that still owed ₹2,000: ₹2,680 can go back. */
	const partly = (refund: unknown, patch: Partial<CreditNoteView> = {}) =>
		note({ status: 'issued', number: 'CN/26-27/000012', totalINR: 4_680, refund: refund as never, ...patch });

	it('names what can go back on the button and in the pop-up, and sets off no more than that', async () => {
		const due = partly({ status: 'due' }, { refundableINR: 2_680 });
		const { fixture, page } = setup({ current: due, setOff: owes() });
		fixture.detectChanges();
		await vi.waitFor(() => expect(page.note.data()).toBeTruthy());
		await page.openRefund('refund' as never, due);
		expect(page.refundINR()).toBe(2_680);
		// ₹2,680 against the oldest invoice of ₹4,200, never the note’s ₹4,680 over two.
		expect(page.setOffPlan()).toMatchObject({
			offINR: 2_680,
			restINR: 0,
			shares: [{ amountINR: 2_680, leftINR: 1_520 }],
		});
	});

	it('says a refund is being sent, opens it as it was asked for, and offers no set-off until it is finished', async () => {
		const ways = [
			{ paymentId: 'pm_1', way: { how: 'gateway' } },
			{ paymentId: 'pm_2', way: { how: 'cash', ledgerId: 'led_till', reference: 'CASH-12' } },
			{ paymentId: 'pm_3', way: { how: 'card_machine', reference: 'RRN12345' } },
			{ paymentId: 'pm_4', way: { how: 'wallet', buyerAsked: { how: 'phone', words: 'Keep it in my wallet' } } },
		];
		const sending = {
			at: '2026-12-24T05:00:00.000Z',
			by: 'adm_1',
			claims: [],
			write: { how: 'each', payments: ways },
		};
		const due = partly({ status: 'due', sending }, { refundableINR: 4_000 });
		const paid = (paymentId: string, method: string, reference: string | null) => ({
			paymentId,
			method,
			gateway: reference ? 'ccavenue' : null,
			reference,
			instrumentName: null,
			paidINR: 1_000,
			backINR: 1_000,
		});
		const { fixture, page, gateway } = setup({
			current: due,
			ownTill: true,
			setOff: owes(),
			split: {
				walletINR: 0,
				restINR: 4_000,
				walletAskable: true,
				rest: [
					paid('pm_1', 'gateway', '113000123'),
					paid('pm_2', 'cash', null),
					paid('pm_3', 'card', null),
					paid('pm_4', 'gateway', '113000124'),
				] as never,
				paidINR: { giftCard: 0, wallet: 0, rest: 4_000 },
			},
		});
		fixture.detectChanges();
		await vi.waitFor(() => expect(page.note.data()).toBeTruthy());
		fixture.detectChanges();
		expect((fixture.nativeElement as HTMLElement).querySelector('#cn_refund_sending')).toBeTruthy();
		await page.openRefund('refund' as never, due);
		expect([page.setOffShown(), page.settingOff()]).toEqual([false, false]);
		await page.refund(due);
		expect(gateway.refund).toHaveBeenLastCalledWith('cn_1', sending.write);
	});

	it('offers no refund on a note that only lowered what is owed, and says so in What it changed', async () => {
		const { fixture, page } = setup({ current: partly({ status: 'due' }, { refundableINR: 0 }) });
		fixture.detectChanges();
		await vi.waitFor(() => expect(page.note.data()).toBeTruthy());
		expect([page.canRefund(), page.onlyLowered(), page.refundINR()]).toEqual([false, true, 0]);
		expect(page.effect()).toEqual({ state: 'lowered', amountINR: 4_680 });
		expect(setup({ current: note() }).page.effect()).toEqual({ state: 'due', amountINR: 0 });
	});

	it('offers Refund now on a person’s note once kept “on the account”, which nothing holds (F-17)', async () => {
		const kept = partly({ status: 'kept', method: null }, { refundTo: 'customer_account', refundableINR: 4_680 });
		const { fixture, page } = setup({ current: kept });
		fixture.detectChanges();
		await vi.waitFor(() => expect(page.canRefund()).toBe(true));
		expect(page.refundINR()).toBe(4_680);
	});

	it('says before a debit note what the buyer will owe again: what was given back, never what their account keeps', async () => {
		const owed = async (current: CreditNoteView) => {
			const { fixture, page } = setup({ current });
			fixture.detectChanges();
			await vi.waitFor(() => expect(page.note.data()).toBeTruthy());
			return page.wentBackINR();
		};
		const gaveBack = [
			{ way: 'upi', amountINR: 1_200.1 },
			{ way: 'wallet', amountINR: 800.2 },
			{ way: 'account', amountINR: 500 },
		];
		expect(await owed(partly({ status: 'paid', gaveBack }, { refundedINR: 2_500.3 }))).toBe(2_000.3);
		expect(await owed(partly({ status: 'paid' }, { refundedINR: 4_680 }))).toBe(4_680);
		expect(await owed(partly({ status: 'due' }, { refundableINR: 4_680 }))).toBe(0);
	});

	it('names what went back once it is paid, and the note’s total on a draft or a note undone', async () => {
		const shown = async (current: CreditNoteView) => {
			const { fixture, page } = setup({ current });
			fixture.detectChanges();
			await vi.waitFor(() => expect(page.note.data()).toBeTruthy());
			return [page.refundINR(), page.refundRow()?.amountINR];
		};
		const paid = { status: 'paid', paidAt: '2026-12-24T05:00:00.000Z', method: 'upi', reference: 'U1' };
		expect(await shown(partly(paid, { refundedINR: 2_680 }))).toEqual([2_680, 2_680]);
		const reversed = { status: 'due', undone: [{ how: 'never_left', amountINR: 2_680, voucherIds: [] }] };
		expect(await shown(partly(reversed, { refundableINR: 2_680 }))).toEqual([2_680, 2_680]);
		expect(await shown(partly({ status: 'due' }, { debitNoteId: 'dn_1', refundableINR: 0 }))).toEqual([
			4_680,
			undefined,
		]);
		expect(await shown(note({ totalINR: 4_680 }))).toEqual([4_680, undefined]);
	});
});

describe('Reverse this refund (B7-ED5)', () => {
	const paidRefund = {
		status: 'paid',
		paidAt: '2025-06-18T05:30:00.000Z',
		method: 'bank_transfer',
		reference: 'REF-CN2',
		voucherId: 'jv_62',
	};
	const voucher = {
		id: 'jv_62',
		number: 'JV/25-26/000062',
		lines: [
			{ ledgerId: 'led_rent', debitPaise: 250_000, creditPaise: 0 },
			{ ledgerId: 'led_hdfc', debitPaise: 0, creditPaise: 250_000 },
		],
	};
	const issued = (refund: unknown) =>
		note({ status: 'issued', number: 'CN/25-26/000002', totalINR: 2_500, refund: refund as never });

	it('offers it in Refund now’s place while paid, names the refund in What it changed, and opens its pop-up', async () => {
		const undone = issued({ status: 'due', undone: [{ how: 'never_left' }] });
		const { fixture, page, opened, notifier, started } = setup({ current: issued(paidRefund), voucher, undone });
		fixture.detectChanges();
		await vi.waitFor(() => expect(page.refundVoucher.data()).toBeTruthy());
		fixture.detectChanges();
		expect([page.canReverse(), page.canRefund(), page.refundFrom()]).toEqual([true, false, 'HDFC']);
		const row = fixture.nativeElement.querySelector('#cn_refund_row') as HTMLElement;
		expect(row.textContent).toContain('cn_refund_paid_from');
		expect(row.querySelector('a')?.textContent).toContain('JV/25-26/000062');
		(fixture.nativeElement.querySelector('#cn_refund_reverse') as HTMLButtonElement).click();
		await vi.waitFor(() => expect(notifier.showSuccess).toHaveBeenCalledWith('cn_undo_done'));
		expect(opened).toHaveLength(1);
		// Round 10: the pop-up is told the ledger the refund was paid from, so Into opens on it.
		expect(started[0]?.slice(1, 2)).toEqual(['HDFC']);
		expect(started[0]?.[3]).toBe('led_hdfc');
		const back = setup({
			current: issued(paidRefund),
			voucher,
			undone: issued({ status: 'due', undone: [{ how: 'came_back' }] }),
		});
		await back.page.openReverse(issued(paidRefund));
		expect(back.notifier.showSuccess).toHaveBeenCalledWith('cn_undo_done_back');
		const closed = setup({ current: issued(paidRefund) });
		await closed.page.openReverse(issued(paidRefund));
		expect(closed.notifier.showSuccess).not.toHaveBeenCalled();
		// Its entry not read: no ledger to open on.
		expect(closed.started[0]?.[3]).toBeNull();
		expect([started[0]?.[5], closed.started[0]?.[5]]).toEqual([false, false]);
		// Without refund.action, or before its entry is read: no button, and the row waits for its entry.
		const looker = setup({ current: issued(paidRefund), permissions: [] });
		looker.fixture.detectChanges();
		await vi.waitFor(() => expect(looker.page.note.data()).toBeTruthy());
		expect(looker.page.canReverse()).toBe(false);
		expect(looker.page.refundRow()).toMatchObject({ key: 'cn_refund_paid', entry: null });
	});

	it('tells the pop-up that the refund was paid from a cash box of another location, and leaves that box out (R4-18)', async () => {
		const fromTill = {
			...voucher,
			lines: voucher.lines.map((l) => (l.creditPaise ? { ...l, ledgerId: 'led_till' } : l)),
		};
		for (const elsewhere of [true, false]) {
			const { fixture, page, started } = setup({
				current: issued(paidRefund),
				voucher: fromTill,
				...(elsewhere ? { cashElsewhere: true } : { ownTill: true }),
			});
			fixture.detectChanges();
			await vi.waitFor(() => expect(page.refundFrom()).toBe('Till'));
			await page.openReverse(issued(paidRefund));
			const [, from, into, ledgerId, , other] = started[0] ?? [];
			expect([from, (into as { id: string }[]).map((l) => l.id), ledgerId, other]).toEqual([
				'Till',
				elsewhere ? ['led_hdfc'] : ['led_hdfc', 'led_till'],
				'led_till',
				elsewhere,
			]);
		}
	});

	it('reads the refund due again after it was reversed, or after the money came back into a ledger', async () => {
		const last = {
			how: 'never_left',
			on: '2026-12-22',
			paidAt: '2025-06-18T05:30:00.000Z',
			method: 'bank_transfer',
			reference: 'REF-CN2',
			ledgerId: null,
			voucherIds: ['jv_238'],
			voucherNumbers: ['JV/26-27/000238'],
		};
		const reversed = setup({ current: issued({ status: 'due', undone: [last] }) });
		reversed.fixture.detectChanges();
		await vi.waitFor(() => expect(reversed.page.refundRow()).toBeTruthy());
		reversed.fixture.detectChanges();
		const row = reversed.fixture.nativeElement.querySelector('#cn_refund_row') as HTMLElement;
		expect(row.textContent).toContain('cn_refund_due_reversed');
		expect(row.textContent).toContain('JV/26-27/000238cn_refund_due_reversed_tail');
		expect(row.querySelector('.ri-time-line')).not.toBeNull();
		const back = setup({
			current: issued({
				status: 'due',
				undone: [
					{
						...last,
						how: 'came_back',
						ledgerId: 'led_hdfc',
						method: null,
						paidAt: null,
						reference: null,
						voucherNumbers: [],
					},
				],
			}),
		});
		back.fixture.detectChanges();
		// The ledgers load only once the note says its refund was undone, so "into" is read once they are in.
		await vi.waitFor(() =>
			expect(back.page.refundRow()).toMatchObject({
				key: 'cn_refund_due_back',
				params: { into: 'HDFC', day: '—', reference: '—' },
				entry: { id: 'jv_238', number: '' },
				tail: 'cn_refund_due_back_tail',
			}),
		);
		const unknown = setup({
			current: issued({
				status: 'due',
				undone: [{ ...last, how: 'came_back', ledgerId: 'led_gone', voucherIds: [] }],
			}),
		});
		unknown.fixture.detectChanges();
		await vi.waitFor(() => expect(unknown.page.refundRow()).toBeTruthy());
		expect(unknown.page.refundRow()).toMatchObject({ params: { into: '—' }, entry: null });
		// Due with nothing undone, or paid with no method kept: as before, or "bank transfer".
		const due = setup({ current: issued({ status: 'due' }) });
		due.fixture.detectChanges();
		await vi.waitFor(() => expect(due.page.note.data()).toBeTruthy());
		expect(due.page.refundRow()).toBeNull();
		const plain = setup({
			current: issued({ ...paidRefund, method: null, reference: null, paidAt: null, voucherId: null }),
		});
		plain.fixture.detectChanges();
		await vi.waitFor(() => expect(plain.page.note.data()).toBeTruthy());
		expect(plain.page.refundRow()).toMatchObject({
			params: { way: 'cn_way_bank_transfer', reference: '—', day: '—' },
		});
		// R1-17: its wallet money was refunded in PayPal afterwards: the row names that refund and its entry.
		const inPaypal = setup({
			current: issued({
				...paidRefund,
				method: 'wallet',
				paidInPaypal: {
					recordId: 'ppr_1',
					transactionId: '8AB12345CD678901E',
					voucherId: 'jv_81',
					amountINR: 2_500,
					on: '2026-12-20',
				},
			}),
			voucher,
		});
		inPaypal.fixture.detectChanges();
		await vi.waitFor(() => expect(inPaypal.page.refundVoucher.data()).toBeTruthy());
		expect(inPaypal.page.refundRow()).toMatchObject({
			params: { way: 'cn_way_paypal', reference: '8AB12345CD678901E' },
		});
		const unread = setup({
			current: issued({ ...paidRefund, voucherId: null }),
			voucher: { ...voucher, lines: [] },
		});
		unread.fixture.detectChanges();
		await vi.waitFor(() => expect(unread.page.note.data()).toBeTruthy());
		expect(unread.page.refundFrom()).toBe('');
	});
});

describe('a credit note’s refund refused because the cash box is short', () => {
	afterEach(() => setDateLanguage('en'));

	it.each(CASH_SHORT_SAID)('names the box, the day and the amount (%s)', async (lang, said) => {
		const { page, gateway, notifier } = setup();
		const words = speak(lang);
		const due = note({ status: 'issued', totalINR: 4_680, refund: { status: 'due' } as never });
		gateway.refund.mockReturnValueOnce(throwError(() => CASH_SHORT));
		await page.refund(due);
		expect(notifier.showError).toHaveBeenLastCalledWith(expect.stringContaining(said));
		// Other refusals read as before: a refund's own, and a note's.
		for (const code of ['refund_needs_cash_or_bank', 'credit_note_changed']) {
			gateway.refund.mockReturnValueOnce(throwError(() => refused(code)));
			await page.refund(due);
			const key = code === 'credit_note_changed' ? `ret_problem_${code}` : `rf_problem_${code}`;
			expect(notifier.showError).toHaveBeenLastCalledWith(words[key]);
		}
	});
});
