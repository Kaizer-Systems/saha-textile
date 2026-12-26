import { provideHttpClient } from '@angular/common/http';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';

import { TranslocoService, TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CASH_SHORT, CASH_SHORT_SAID, refused, speak } from '@core/accounts/cash-short.testing';
import { ownChoice } from '@core/accounts/refund-choice';
import { ReturnsGateway } from '@core/accounts/returns.gateway';
import { setDateLanguage } from '@core/i18n/date-language';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { OrderReturnsCard } from './order-returns';

const view = {
	invoiceId: 'ti_1',
	invoiceNumber: 'TI/26-27/000145',
	deliveredOn: '2026-11-21',
	windowEnds: '2026-11-28',
	windowOpen: true,
	deadline: '2027-11-30',
	returnable: [],
	parcels: [
		{ shipmentId: 'shp_1', number: 'P1', courier: '', delivered: false, pieces: [] },
		{ shipmentId: 'shp_2', number: 'P2', courier: '', delivered: false, pieces: [] },
		{ shipmentId: 'shp_3', number: 'P3', courier: '', delivered: true, pieces: [] },
	],
	returns: [],
	creditNotes: [{ id: 'cn_1', shipmentId: 'shp_2', status: 'draft' }],
	debitNotes: [],
	documents: [],
};

function setup(fail = false, shown: unknown = view) {
	const notifier = { showError: vi.fn(), showSuccess: vi.fn() };
	const close = vi.fn();
	const gateway = {
		view: () => of(shown),
		start: vi.fn(() =>
			fail
				? throwError(() => ({ error: { error: { message: 'return_too_many:BAN-3' } } }))
				: of({ id: 'ret_1', number: 'R1' }),
		),
		priceAdjustment: vi.fn(() => (fail ? throwError(() => new Error('down')) : of({ id: 'cn_2' }))),
		undelivered: vi.fn(() => of({ id: 'cn_3' })),
	};
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [OrderReturnsCard, TranslocoTestingModule.forRoot({ langs: { en: {} } })],
		providers: [
			provideRouter([]),
			provideHttpClient(),
			provideTanStackQuery(new QueryClient()),
			{ provide: ReturnsGateway, useValue: gateway },
			{ provide: NgbModal, useValue: { open: () => ({ close }) } },
			{ provide: AuthStore, useValue: { permissions: signal(['order.return']) } },
			{ provide: NotificationService, useValue: notifier },
		],
	});
	const fixture = TestBed.createComponent(OrderReturnsCard);
	fixture.componentRef.setInput('orderId', 'ord_1');
	const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
	return { fixture, card: fixture.componentInstance, gateway, notifier, navigate, close };
}

describe('the order’s returns card (B1, B2, B10, B11)', () => {
	it('offers the parcels not delivered and without a note, and says when nothing is there yet', async () => {
		const { fixture, card } = setup();
		expect(card.empty()).toBe(true);
		expect(card.openParcels()).toEqual([]);
		fixture.detectChanges();
		await vi.waitFor(() => expect(card.view.data()).toBeTruthy());
		expect(card.openParcels().map((p) => p.shipmentId)).toEqual(['shp_1']);
		expect(card.empty()).toBe(false);
		expect(card.canReturn()).toBe(true);
		expect(card.day(null)).toBe('');
		expect(card.day('2026-11-28')).toBe('28 Nov 2026');
		expect(card.rupees(4680)).toBe('₹4,680.00');
	});

	it('says once the last day to lower GST has passed, and names the commercial notes (date rules, QG)', async () => {
		const notes = [
			{ id: 'cn_1', kind: 'goods_returned', status: 'issued', number: 'CN/1', totalINR: 100, commercial: false },
			{ id: 'cn_2', kind: 'goods_returned', status: 'issued', number: 'CC/1', totalINR: 100, commercial: true },
		];
		const undoing = [
			{ id: 'dn_1', creditNoteId: 'cn_1', number: 'DN/1', totalINR: 100, commercial: false },
			{ id: 'dn_2', creditNoteId: 'cn_2', number: 'CD/1', totalINR: 100, commercial: true },
		];
		const words = async (shown: unknown) => {
			const { fixture, card } = setup(false, shown);
			fixture.detectChanges();
			await vi.waitFor(() => expect(card.view.data()).toBeTruthy());
			fixture.detectChanges();
			const page = fixture.nativeElement as HTMLElement;
			return {
				info: page.querySelector('.alert-info')?.textContent ?? '',
				rows: [...page.querySelectorAll('tbody tr')].map((row) => row.querySelector('td')?.textContent?.trim()),
			};
		};
		const late = await words({ ...view, deadlinePassed: true, creditNotes: notes, debitNotes: undoing });
		expect(late.info).toContain('ret_deadline_passed');
		expect(late.rows).toEqual([
			'en.cn_kind_goods_returned',
			'en.cn_kind_goods_returned_commercial',
			'en.cn_debit_note',
			'en.doc_kind_commercialDebitNote',
		]);
		const open = await words({ ...view, deadlinePassed: false });
		expect(open.info).toContain('ret_deadline');
		expect(open.info).not.toContain('ret_deadline_passed');
	});

	it('starts a return with the pieces chosen and opens it', async () => {
		const { card, gateway, navigate, close } = setup();
		card.open({} as never);
		expect(card.picked()).toBe(false);
		card.setQuantity('a', 2.7);
		card.setQuantity('b', -1);
		card.setQuantity('c', Number.NaN);
		expect(card.quantities()).toEqual({ a: 2, b: 0, c: 0 });
		// Fabric is typed in metres and kept in tenths of a metre, as the invoice counts it.
		card.setQuantity('f', 2.3, 'MTR');
		expect([card.quantities()['f'], card.perShown({ unit: 'MTR' }), card.perShown({ unit: 'PCS' })]).toEqual([
			23, 10, 1,
		]);
		expect(card.picked()).toBe(true);
		await card.start();
		expect(gateway.start).toHaveBeenCalledWith(
			'ord_1',
			expect.objectContaining({ reason: 'damaged_on_arrival', how: 'pickup' }),
		);
		expect(navigate).toHaveBeenCalledWith(['/accounts/returns', 'ret_1']);
		expect(close).toHaveBeenCalled();
	});

	it('refuses a Return now below 0, not whole, or past what is left to return, in the form’s error look (B7-RF2)', async () => {
		const row = (lineId: string, patch: Record<string, unknown> = {}) => ({
			lineId,
			sku: `SKU-${lineId}`,
			title: `Saree ${lineId}`,
			bought: 3,
			returnedBefore: 1,
			unit: 'PCS',
			returnable: true,
			categoryName: null,
			unitPriceINR: 1_000,
			invoiced: { quantity: 3, totalINR: 3_000 },
			...patch,
		});
		const { fixture, card } = setup(false, {
			...view,
			returnable: [row('a'), row('f', { unit: 'MTR', bought: 25, returnedBefore: 5 })],
		});
		fixture.detectChanges();
		await vi.waitFor(() => expect(card.view.data()).toBeTruthy());
		const [pieces, fabric] = card.returnRows() as [never, never];
		card.open({} as never);
		expect([card.nowProblem(pieces), card.nowShown(pieces), card.nowWrong()]).toEqual([null, 0, false]);
		// Bought 3, returned 1 before: 2 can come back now; 3 is too many, -1 and 1.5 are never right.
		for (const [typed, problem] of [
			[-1, { key: 'ret_now_negative' }],
			[1.5, { key: 'ret_now_whole' }],
			[3, { key: 'ret_problem_return_too_many', params: { sku: 'SKU-a' } }],
		] as const) {
			card.setQuantity('a', typed);
			expect([card.nowShown(pieces), card.nowProblem(pieces), card.nowWrong()]).toEqual([typed, problem, true]);
			expect(card.startReady()).toBe(false);
		}
		card.setQuantity('a', 2);
		expect([card.nowProblem(pieces), card.startReady()]).toEqual([null, true]);
		// Fabric in metres, in steps of 0.1 m, up to 2 m left (2.5 m bought, 0.5 m back before).
		card.setQuantity('f', 1.25, 'MTR');
		expect(card.nowProblem(fabric)).toEqual({ key: 'ret_now_tenth' });
		card.setQuantity('f', 2.1, 'MTR');
		expect(card.nowProblem(fabric)).toEqual({ key: 'ret_problem_return_too_many', params: { sku: 'SKU-f' } });
		card.setQuantity('f', 2, 'MTR');
		expect([card.nowProblem(fabric), card.startReady()]).toEqual([null, true]);
		// The box shows what is picked until something is typed, and opening the form again clears it.
		card.open({} as never);
		expect([card.nowShown(fabric), card.nowWrong()]).toEqual([0, false]);
		card.quantities.set({ f: 15 });
		expect(card.nowShown(fabric)).toBe(1.5);
	});

	it('prices cloth from its invoice line’s total, and by the metre', async () => {
		// 2.3 m at ₹175.55 a metre: ₹403.77, where ₹17.56 a tenth of a metre made ₹403.88 of it.
		const cloth = {
			lineId: 'f',
			sku: 'COT-9',
			title: 'Cotton lining',
			bought: 23,
			returnedBefore: 0,
			unit: 'MTR' as const,
			returnable: true,
			categoryName: null,
			unitPriceINR: 17.56,
			invoiced: { quantity: 23, totalINR: 403.77 },
		};
		const { fixture, card } = setup(false, { ...view, returnable: [cloth] });
		fixture.detectChanges();
		await vi.waitFor(() => expect(card.view.data()).toBeTruthy());
		card.setQuantity('f', 2.3, 'MTR');
		expect(card.pickedINR()).toBe(403.77);
		card.setQuantity('f', 1, 'MTR');
		expect(card.pickedINR()).toBe(175.55);
		expect([card.priceOf(cloth), card.worth(cloth, 23)]).toEqual([175.55, 403.77]);
		const saree = { ...cloth, unit: 'PCS' as const, unitPriceINR: 750, invoiced: { quantity: 3, totalINR: 2_250 } };
		expect([card.priceOf(saree), card.worth(saree, 2)]).toEqual([750, 1_500]);
	});

	it('never prices a wrong Return now: the refund table and its share line count it as none (round 10)', async () => {
		const row = (lineId: string, patch: Record<string, unknown> = {}) => ({
			lineId,
			sku: `ST-PAR-${lineId}`,
			title: `Kurta ${lineId}`,
			bought: 2,
			returnedBefore: 0,
			unit: 'PCS',
			returnable: true,
			categoryName: null,
			unitPriceINR: 3_400,
			invoiced: { quantity: 2, totalINR: 6_800 },
			...patch,
		});
		const { fixture, card } = setup(false, {
			...view,
			returnable: [row('a'), row('b', { unitPriceINR: 500, invoiced: { quantity: 2, totalINR: 1_000 } })],
		});
		fixture.componentRef.setInput('payments', [
			{ id: 'pay_gc', method: 'giftCard', amountINR: 2_000, gateway: null, receiptNumber: 'RC/1' },
			{ id: 'pay_on', method: 'gateway', amountINR: 4_800, gateway: null, receiptNumber: 'RC/2' },
		]);
		fixture.detectChanges();
		await vi.waitFor(() => expect(card.view.data()).toBeTruthy());
		card.open({} as never);
		const backs = () => card.returnTable()?.rows.map((r) => [r.kind, r.backINR]);
		// ST-2601-125227 as drawn: 3 where 2 were bought. The box is red and its figure is priced as an empty box is:
		// nothing back, never "₹10,200 of ₹6,800 is 150%".
		card.setQuantity('a', 3);
		expect([card.nowWrong(), card.pickedINR(), backs()]).toEqual([true, 0, [['card', 0]]]);
		// The other box, right, is still priced; the wrong one put right is priced too.
		card.setQuantity('b', 1);
		expect(card.pickedINR()).toBe(500);
		card.setQuantity('b', 0);
		card.setQuantity('a', 2);
		expect([card.nowWrong(), card.pickedINR(), backs()]).toEqual([
			false,
			6_800,
			[
				['card', 2_000],
				['rupee', 4_800],
			],
		]);
	});

	it('drafts a price adjustment, kept on account or refunded, and a parcel brought back', async () => {
		const { card, gateway, navigate } = setup();
		card.setLowerBy('a', 500);
		card.setLowerBy('b', Number.NaN);
		expect(card.lowered()).toBe(true);
		card.refundTo.set('customer_account');
		await card.adjust();
		expect(gateway.priceAdjustment).toHaveBeenLastCalledWith(
			'ord_1',
			expect.objectContaining({ refundTo: 'customer_account' }),
		);
		card.refundTo.set('bank_transfer');
		await card.adjust();
		expect(gateway.priceAdjustment).toHaveBeenLastCalledWith(
			'ord_1',
			expect.objectContaining({ refundTo: 'original_payment' }),
		);
		await card.undelivered('shp_1');
		expect(navigate).toHaveBeenLastCalledWith(['/accounts/credit-notes', 'cn_3']);
	});

	it('offers Refund to as drawn: the way it was paid first, the wallet with the buyer’s words, a bank transfer (owner, 7 Dec 2026)', async () => {
		const { fixture, card, gateway } = setup();
		// No rupee money on the order: the original payment as before, and no wallet to ask for.
		expect(card.returnChoices()).toEqual(['original_payment', 'bank_transfer']);
		expect(card.refundLabel('original_payment')).toContain('ret_refund_original_payment');
		fixture.componentRef.setInput('walletAskable', true);
		fixture.componentRef.setInput('paidFrom', [{ method: 'upi', gateway: null, reference: 'UTR1' }]);
		expect(card.returnChoices()).toEqual(['original_payment', 'wallet', 'bank_transfer']);
		expect(card.refundLabel('original_payment')).toContain('rf_choose_original');
		expect(card.refundLabel('wallet')).toContain('rf_choose_wallet_asked');
		expect(card.refundLabel('bank_transfer')).toContain('rf_choose_bank_transfer');
		expect(['original_payment', 'wallet', 'bank_transfer'].map((r) => card.refundHelp(r as never))).toEqual([
			'ret_original_help_by_hand',
			'rf_wallet_asked_help',
			'ret_bank_help_by_hand',
		]);
		fixture.componentRef.setInput('paidFrom', [{ method: 'gateway', gateway: 'ccavenue', reference: '113000123' }]);
		expect([card.viaGateway(), card.refundHelp('original_payment'), card.refundHelp('bank_transfer')]).toEqual([
			true,
			'rf_original_help',
			'rf_bank_help',
		]);
		card.open({} as never);
		card.setQuantity('a', 1);
		card.refundTo.set('wallet');
		// The wallet waits for how the buyer asked and their words.
		expect(card.startReady()).toBe(false);
		card.askedHow.set('email');
		card.askedWords.set(' Keep it in my wallet ');
		expect(card.startReady()).toBe(true);
		await card.start();
		expect(gateway.start).toHaveBeenLastCalledWith(
			'ord_1',
			expect.objectContaining({
				refundTo: 'wallet',
				buyerAsked: { how: 'email', words: 'Keep it in my wallet' },
			}),
		);
		// Opening the form again starts from the original way, the fields empty.
		card.open({} as never);
		expect([card.refundTo(), card.askedHow(), card.askedWords(), card.startReady()]).toEqual([
			'original_payment',
			'',
			'',
			false,
		]);
		card.setQuantity('a', 1);
		expect(card.startReady()).toBe(true);
		await card.start();
		expect(gateway.start).toHaveBeenLastCalledWith(
			'ord_1',
			expect.objectContaining({ refundTo: 'original_payment', buyerAsked: null }),
		);
	});

	it('sends a gift card’s money back to the card, with nothing else to choose when cards paid all of it (brief "Gift cards" A3)', () => {
		const { fixture, card } = setup();
		fixture.componentRef.setInput('giftCardPaid', true);
		expect(card.giftCardOnly()).toBe(true);
		expect(card.returnChoices()).toEqual(['original_payment']);
		expect(card.refundLabel('original_payment')).toContain('rf_choose_original_plain');
		expect(card.refundHelp('original_payment')).toBe('ret_original_help_gift_card');
		// With rupee money too, its choices are as before: the card's share still goes back to the card.
		fixture.componentRef.setInput('paidFrom', [{ method: 'gateway', gateway: 'ccavenue', reference: '113000123' }]);
		expect([card.giftCardOnly(), card.returnChoices(), card.refundHelp('original_payment')]).toEqual([
			false,
			['original_payment', 'bank_transfer'],
			'rf_original_help',
		]);
		expect(card.refundLabel('original_payment')).toContain('rf_choose_original');
	});

	it('shows Refund to as the split table: the picked pieces’ share for each way it was paid (owner, 12 Dec 2026)', async () => {
		const returnable = [
			{
				lineId: 'a',
				sku: 'STL-1',
				title: 'Stole',
				bought: 3,
				returnedBefore: 0,
				unit: 'PCS',
				returnable: true,
				categoryName: null,
				unitPriceINR: 750,
				invoiced: { quantity: 3, totalINR: 2_250 },
			},
		];
		const { fixture, card } = setup(false, { ...view, returnable });
		expect(card.pickedINR()).toBe(0);
		fixture.detectChanges();
		await vi.waitFor(() => expect(card.view.data()).toBeTruthy());
		// No payments read: the choices as before, with no table.
		expect([card.returnTable(), card.pickedINR()]).toEqual([null, 0]);
		const pay = (id: string, method: string, amountINR: number) => ({ id, method, amountINR, gateway: null });
		fixture.componentRef.setInput('payments', [pay('gc', 'giftCard', 1_750), pay('u', 'upi', 500)]);
		card.setQuantity('a', 1);
		expect(card.pickedINR()).toBe(750);
		expect(card.returnTable()?.rows.map((r) => [r.kind, r.by, r.paidINR, r.backINR])).toEqual([
			['card', 'en.ord_method_giftCard', 1_750, 583.33],
			['rupee', 'en.ord_method_upi', 500, 166.67],
		]);
		expect(card.returnTable()?.rows[0]?.why).toBe('en.ret_original_help_gift_card');
		const translate = vi.spyOn(TestBed.inject(TranslocoService), 'translate');
		fixture.componentRef.setInput('payments', [pay('u', 'upi', 1_500)]);
		card.returnTable();
		expect(translate).toHaveBeenCalledWith('gc_split_share', { back: '₹750', paid: '₹1,500', percent: 50 });
		card.setQuantity('b', 2);
		expect(card.pickedINR()).toBe(750);
	});

	it('keeps each payment’s pick from the table for Refund now, the wallet with the buyer’s words (19 Dec 2026)', async () => {
		const returnable = [
			{
				lineId: 'a',
				sku: 'STL-1',
				title: 'Stole',
				bought: 3,
				returnedBefore: 0,
				unit: 'PCS',
				returnable: true,
				categoryName: null,
				unitPriceINR: 750,
				invoiced: { quantity: 3, totalINR: 2_250 },
			},
		];
		const { fixture, card, gateway } = setup(false, { ...view, returnable });
		fixture.detectChanges();
		await vi.waitFor(() => expect(card.view.data()).toBeTruthy());
		const pay = (id: string, method: string, amountINR: number) => ({ id, method, amountINR, gateway: null });
		fixture.componentRef.setInput('payments', [pay('u', 'upi', 500), pay('c', 'cash', 1_000)]);
		card.setQuantity('a', 1);
		// Nothing is paid yet: its own way needs no UTR here.
		expect(card.startReady()).toBe(true);
		await card.start();
		expect(gateway.start).toHaveBeenLastCalledWith(
			'ord_1',
			expect.objectContaining({
				refundTo: 'original_payment',
				buyerAsked: null,
				refundWays: [
					{ paymentId: 'u', how: 'own' },
					{ paymentId: 'c', how: 'own' },
				],
			}),
		);
		card.setQuantity('a', 1);
		const wallet = { ...ownChoice('upi'), open: true, how: 'wallet' as const };
		card.rowChoices.set({ u: wallet, c: { ...ownChoice('cash'), open: true, how: 'bank_transfer' } });
		expect(card.startReady()).toBe(false);
		card.rowChoices.update((all) => ({ ...all, u: { ...wallet, askedHow: 'phone', askedWords: 'Wallet please' } }));
		expect(card.startReady()).toBe(true);
		await card.start();
		expect(gateway.start).toHaveBeenLastCalledWith(
			'ord_1',
			expect.objectContaining({
				refundTo: 'wallet',
				buyerAsked: { how: 'phone', words: 'Wallet please' },
				refundWays: [
					{ paymentId: 'u', how: 'wallet' },
					{ paymentId: 'c', how: 'bank_transfer' },
				],
			}),
		);
	});

	it('says why a start or a draft was refused', async () => {
		const { card, notifier } = setup(true);
		await card.start();
		await card.adjust();
		expect(notifier.showError).toHaveBeenCalledTimes(2);
		expect(card.busy()).toBe(false);
	});
});

describe('a split order’s returns card (OD11 A10–A11, Q3)', () => {
	const piece = (lineId: string, quantity: number) => ({ lineId, quantity });
	const splitView = {
		...view,
		returnable: [
			{
				lineId: 'a',
				sku: 'BAN-3',
				title: 'Banarasi',
				bought: 2,
				returnedBefore: 0,
				unit: 'PCS',
				returnable: true,
				invoiced: { quantity: 2, totalINR: 6_000 },
			},
			{
				lineId: 'b',
				sku: 'GEO-1',
				title: 'Georgette',
				bought: 1,
				returnedBefore: 0,
				unit: 'PCS',
				returnable: true,
				invoiced: { quantity: 1, totalINR: 1_500 },
			},
		],
		parcels: [
			{
				shipmentId: 'shp_1',
				number: 'ST-1/P1',
				courier: 'DTDC · D475',
				delivered: true,
				deliveredOn: '2026-11-22',
				windowEnds: '2026-11-29',
				windowOpen: true,
				pieces: [piece('a', 1), piece('b', 1)],
			},
			{
				shipmentId: 'shp_2',
				number: 'ST-1/P2',
				courier: 'Delhivery',
				delivered: true,
				deliveredOn: '2026-11-10',
				windowEnds: '2026-11-17',
				windowOpen: false,
				pieces: [piece('a', 1)],
			},
			{
				shipmentId: 'shp_3',
				number: 'ST-1/P3',
				courier: '',
				delivered: false,
				deliveredOn: null,
				windowEnds: null,
				windowOpen: false,
				pieces: [],
			},
		],
		creditNotes: [],
	};

	it('lists each parcel, its own window and its pieces, and starts a return from one parcel', async () => {
		const { fixture, card, gateway } = setup(false, splitView);
		expect([card.split(), card.parcelWindows(), card.returnRows()]).toEqual([false, '', []]);
		fixture.detectChanges();
		await vi.waitFor(() => expect(card.view.data()).toBeTruthy());
		expect(card.split()).toBe(true);
		expect(card.parcelWindows()).toBe('en.ret_parcel_window_open en.ret_parcel_window_closed');
		expect(card.parcelItems(splitView.parcels[0] as never)).toBe(2);
		expect(card.returnRows().map((row) => [row.lineId, row.bought])).toEqual([
			['a', 2],
			['b', 1],
		]);
		card.open({} as never, splitView.parcels[1] as never);
		expect(card.returnRows().map((row) => [row.lineId, row.bought])).toEqual([['a', 1]]);
		card.setQuantity('a', 1);
		await card.start();
		expect(gateway.start).toHaveBeenLastCalledWith('ord_1', expect.objectContaining({ shipmentId: 'shp_2' }));
		card.open({} as never);
		await card.start();
		expect(gateway.start).toHaveBeenLastCalledWith('ord_1', expect.objectContaining({ shipmentId: null }));
	});

	it('shows the card for pieces still at the shop, and lists one parcel as before', async () => {
		const one = setup(false, { ...view, parcels: [view.parcels[2]] });
		one.fixture.detectChanges();
		await vi.waitFor(() => expect(one.card.view.data()).toBeTruthy());
		expect(one.card.split()).toBe(false);
		one.fixture.componentRef.setInput('waitingPieces', '2 × Tant');
		expect(one.card.split()).toBe(true);
	});
});

describe('a return refused because the cash box is short', () => {
	afterEach(() => setDateLanguage('en'));

	it.each(CASH_SHORT_SAID)('names the box, the day and the amount (%s)', async (lang, said) => {
		const { card, gateway, notifier } = setup();
		const words = speak(lang);
		gateway.start.mockReturnValueOnce(throwError(() => CASH_SHORT));
		await card.start();
		expect(notifier.showError).toHaveBeenLastCalledWith(expect.stringContaining(said));
		// Another refusal reads as before, naming the piece.
		gateway.start.mockReturnValueOnce(throwError(() => refused('return_too_many:BAN-3')));
		await card.start();
		expect(notifier.showError).toHaveBeenLastCalledWith(
			String(words['ret_problem_return_too_many']).replace('{{sku}}', 'BAN-3'),
		);
	});
});
