import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';

import { TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { DisputeHoldReleaseWrite, PaymentDisputeDiscardWrite } from '@saha-textile/contracts';
import { BehaviorSubject, of, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { InvoicesGateway } from '@core/accounts/invoices.gateway';
import { DateRulesGateway } from '@core/date-rules/date-rules.gateway';
import { ORDER_REFUSALS, saysRefusals } from '@core/orders/order-refusals.testing';
import { OrdersGateway } from '@core/orders/orders.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { MIN_REASON } from '@features/purchasing/shared/reason-popup';

import { Details } from './details';

import type { AdminOrderDetail, OrderLine, PaymentRequest, RaiseEDocumentResult } from '@saha-textile/contracts';

const h = vi.hoisted(() => ({
	reason: 'Called the buyer' as unknown,
	comment: null as unknown,
	invalidate: vi.fn(async () => undefined),
	refetch: vi.fn(async () => ({ data: undefined as unknown })),
	/** The day the person picks in a reason window that asks one, and what the window was given for it. */
	day: '',
	dayAsked: null as unknown,
	/** The last reason window's words. */
	asked: null as AskedWords | null,
}));
/** What a reason window says, and the fewest letters it takes. */
interface AskedWords {
	body?: string;
	params?: Record<string, unknown>;
	least?: number;
}
const data = signal<AdminOrderDetail | undefined>(undefined);
const moneyRows = signal<
	| {
			walletEntries: unknown[];
			paypalRefunds: unknown[];
			disputes?: { disputes: unknown[]; canApproveWriteOff: boolean };
	  }
	| undefined
>(undefined);
vi.mock('@core/orders/orders.gateway', async (original) => ({
	...(await original<typeof import('@core/orders/orders.gateway')>()),
	injectOrderMoneyQuery: (id: () => string | null) => (id(), { data: moneyRows }),
	injectAdminOrderQuery: (id: () => string | null) => (
		id(),
		{ data, isPending: () => false, isError: () => false, refetch: h.refetch }
	),
}));
vi.mock('@tanstack/angular-query-experimental', async (original) => ({
	...(await original<typeof import('@tanstack/angular-query-experimental')>()),
	injectQueryClient: () => ({ invalidateQueries: h.invalidate }),
}));
vi.mock('@core/accounts/invoices.gateway', async (original) => ({
	...(await original<typeof import('@core/accounts/invoices.gateway')>()),
	injectOrderInvoicesQuery: (id: () => string | null) => (id(), { data: () => undefined }),
}));
vi.mock('@features/purchasing/shared/popups', () => ({
	askReason: async (
		_modals: unknown,
		ask: AskedWords & { act: (reason: string) => Promise<unknown>; day?: { value: { set(day: string): void } } },
	) => {
		const { act, day } = ask;
		h.asked = ask;
		h.dayAsked = day;
		day?.value.set(h.day);
		return typeof h.reason === 'string' ? act(h.reason) : h.reason;
	},
	askConfirmComment: async () => h.comment,
}));

const t = (key: string, params?: Record<string, unknown>) =>
	params && Object.keys(params).length ? `${key}(${Object.values(params).join('|')})` : key;

const line = (over: Partial<OrderLine> = {}): OrderLine =>
	({
		lineId: 'l1',
		parentLineId: null,
		role: 'product',
		title: { en: 'Silk' },
		quantity: 1,
		held: false,
		lineTotalINR: 1000,
		lineTotalPaid: 1000,
		unitPriceINR: 1000,
		unitPricePaid: 1000,
		...over,
	}) as unknown as OrderLine;

const detail = (order: Record<string, unknown> = {}, over: Record<string, unknown> = {}): AdminOrderDetail =>
	({
		order: {
			id: 'ord_1',
			orderNumber: 'ST-1',
			currency: 'INR',
			status: 'processing',
			revision: 4,
			channel: 'admin',
			lines: [],
			history: [],
			totalINR: 2000,
			paymentStatus: 'due',
			createdAt: '2026-11-19T10:00:00.000Z',
			...order,
		},
		payments: [],
		requests: [],
		shipments: [],
		allowedNext: [],
		attention: [],
		credit: null,
		staff: {},
		eDocuments: { shown: false },
		...over,
	}) as unknown as AdminOrderDetail;

const request = (over: Record<string, unknown> = {}): PaymentRequest =>
	({
		id: 'req_1',
		gateway: 'ccavenue',
		status: 'active',
		currency: 'INR',
		amount: 1200,
		amountINR: 1200,
		createdAt: '2026-11-19T10:00:00.000Z',
		expiresAt: '2026-11-26T10:00:00.000Z',
		createdBy: 'adm_1',
		sentTo: { email: null, mobile: null },
		attempts: [],
		lastCheckedAt: null,
		...over,
	}) as unknown as PaymentRequest;

function render(options: { lang?: string; popups?: unknown[]; permissions?: string[] } = {}) {
	const answers = [...(options.popups ?? [])];
	const instance = {
		start: vi.fn(async () => undefined),
		startParcel: vi.fn(),
		startUpdateParcel: vi.fn(),
		startCancelPieces: vi.fn(),
		// B7-RF3: Cancel and refund's answer, read when the popup is closed by its × or Esc (none by default).
		answer: vi.fn((): unknown => null),
		// Owner, 23 Dec 2026: whether the pop-up found the order changed (the page then reads it again on close).
		moved: vi.fn(() => false),
		// "Switch to ₹" on the request popup: the rupee order made there (none by default).
		remade: vi.fn((): unknown => null),
	};
	const modals = {
		open: vi.fn(() => {
			const answer = answers.length > 1 ? answers.shift() : answers[0];
			const result = answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
			result.catch(() => undefined);
			return { componentInstance: instance, result };
		}),
	};
	const gateway = {
		approveDisputeWriteOff: vi.fn(() => of({})),
		letDisputeHoldGo: vi.fn(() => of({})),
		discardDispute: vi.fn(() => of({})),
		comment: vi.fn(() => of({})),
		checkRequest: vi.fn(() => of({ recorded: false })),
		packTick: vi.fn(() => of({})),
		setShipOnOrAfter: vi.fn(() => of({})),
		packingSlip: vi.fn(() => of(new Blob(['%PDF']))),
		receiptPdf: vi.fn(() => of(new Blob(['%PDF']))),
		disputeReceiptPdf: vi.fn(() => of(new Blob(['%PDF']))),
		changeStatus: vi.fn(() => of({})),
		removeOpenLine: vi.fn(() => of({})),
		markReceived: vi.fn(() => of({})),
		paymentBounced: vi.fn(() => of({})),
		cancelRequest: vi.fn(() => of({})),
		raiseEInvoice: vi.fn(() => of({ outcome: 'raised' })),
		raiseEWayBill: vi.fn(() => of<RaiseEDocumentResult>({ outcome: 'notConnected', invoice: null })),
	};
	const invoices = { forOrder: vi.fn(() => of([])) };
	const notifier = { showSuccess: vi.fn(), showError: vi.fn(), showWarning: vi.fn() };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			// The API's day in India, for the steps that ask none.
			{ provide: DateRulesGateway, useValue: { bounds: () => of({ today: '2026-12-18' }) } },
			{ provide: OrdersGateway, useValue: gateway },
			{ provide: InvoicesGateway, useValue: invoices },
			{ provide: AuthStore, useValue: { permissions: signal(options.permissions ?? ['order.update']) } },
			{ provide: NotificationService, useValue: notifier },
			{ provide: NgbModal, useValue: modals },
			{
				provide: TranslocoService,
				useValue: { translate: saysRefusals(t), getActiveLang: () => options.lang ?? 'en' },
			},
			{
				provide: ActivatedRoute,
				useValue: { paramMap: new BehaviorSubject(convertToParamMap({ id: 'ord_1' })) },
			},
		],
	});
	TestBed.overrideComponent(Details, { set: { imports: [], template: '' } });
	const fixture = TestBed.createComponent(Details);
	fixture.detectChanges();
	return { page: fixture.componentInstance, gateway, invoices, notifier, modals, instance };
}

const urls = URL as unknown as Record<string, unknown>;
beforeEach(() => {
	urls['createObjectURL'] = vi.fn(() => 'blob:1');
	urls['revokeObjectURL'] = vi.fn();
});
afterEach(() => {
	data.set(undefined);
	moneyRows.set(undefined);
	h.reason = 'Called the buyer';
	h.comment = null;
	h.invalidate.mockClear();
	h.refetch.mockReset();
	delete urls['createObjectURL'];
	delete urls['revokeObjectURL'];
	vi.restoreAllMocks();
	vi.useRealTimers();
});

describe('the order page before its order loads', () => {
	it('heads the page with when the order was made; the day alone of one keyed later, whose time nobody knows', () => {
		const { page } = render();
		const made = {
			status: 'placed',
			channel: 'admin',
			orderNumber: 'ST-1',
			createdAt: '2026-11-19T10:00:00.000Z',
		} as const;
		expect(page.titleOf(made)).toMatchObject({ day: '19 Nov 2026', time: '3:30 pm' });
		expect(page.titleOf({ ...made, createdAt: '2026-11-13T18:30:00.000Z', orderedOn: '2026-11-14' })).toMatchObject(
			{
				day: '14 Nov 2026',
				time: '',
			},
		);
	});

	it('reads empty, and every action waits for the order', async () => {
		const { page, modals, gateway } = render();
		expect([page.totalWords(), page.stepAt(), page.statusPill(), page.foreign()]).toEqual([
			'',
			-1,
			'pending',
			false,
		]);
		expect([page.requests(), page.history(), page.historyRows(), page.packRows()]).toEqual([[], [], [], []]);
		expect([page.paypalRecord(), page.shipReason(), page.pricedAt(), page.activeRequest(), page.codDue()]).toEqual([
			null,
			'',
			null,
			null,
			null,
		]);
		expect([page.createdByName(), page.lapsedRequest(), page.openDays(), page.buyerFirstName()]).toEqual([
			null,
			null,
			0,
			'',
		]);
		expect([page.receivedCount(), page.heldPieces(), page.packing(), page.money(10)]).toEqual([0, 0, false, '—']);
		expect(page.childrenOf(line())).toEqual([]);
		expect(page.staffNames().size).toBe(0);
		for (const action of [
			() => page.updateStatus(),
			() => page.openInvoice({} as never),
			() => page.addComment(),
			() => page.recordPayment(),
			() => page.requestPayment(),
			() => page.tick(line(), true),
			() => page.printPackList(),
			() => page.printReceipt('p1'),
			() => page.markPacked(),
			() => page.addInvoiceAddress(),
			() => page.removeLine(line()),
			() => page.closeOrder(),
			() => page.markReceived({ id: 'p1', amountINR: 1 } as never),
			() => page.checkRequest(request()),
			() => page.sendMessage(request(), 'sms'),
			() => page.cancelRequest(request()),
			() => page.eDocument('eInvoice'),
		])
			await action();
		expect(modals.open).not.toHaveBeenCalled();
		expect(Object.values(gateway).every((call) => call.mock.calls.length === 0)).toBe(true);
	});
});

describe('the order page: words', () => {
	it('words the total: due, paid with nothing received, through a gateway or PayPal, or a method', () => {
		data.set(detail({ paymentStatus: 'paid' }));
		const { page } = render();
		expect(page.totalWords()).toBe('ord_total');
		data.set(
			detail(
				{ paymentStatus: 'paid' },
				{ payments: [{ state: 'received', method: 'gateway', gateway: { id: 'paypal' } }] },
			),
		);
		expect(page.totalWords()).toBe('ord_total_paid_via(ord_via_paypal)');
		data.set(
			detail({ paymentStatus: 'paid' }, { payments: [{ state: 'received', method: 'gateway', gateway: null }] }),
		);
		expect(page.totalWords()).toBe('ord_total_paid_via(ord_via_inr_gateway)');
		data.set(detail({ paymentStatus: 'paid' }, { payments: [{ state: 'received', method: 'upi' }] }));
		expect(page.totalWords()).toBe('ord_total_paid_via(ord_via_upi)');
		// B7-RF3: money given back since still reads as paid, by the way it came in.
		data.set(
			detail(
				{ paymentStatus: 'part_refunded' },
				{
					payments: [
						{ state: 'refunded', method: 'giftCard' },
						{ state: 'received', method: 'gateway', gateway: null },
					],
				},
			),
		);
		expect(page.totalWords()).toBe('ord_total_paid_via(ord_via_inr_gateway)');
		data.set(detail({ paymentStatus: 'refunded' }, { payments: [{ state: 'partRefunded', method: 'cash' }] }));
		expect(page.totalWords()).toBe('ord_total_paid_via(ord_via_cash)');
	});

	it('puts a gateway payment’s time under its date, and reads a refused refund and what is still due (B7-RF3)', () => {
		const refusedDue = {
			id: 'rf_18',
			number: 'RF/26-27/000018',
			paymentId: 'pay_on',
			status: 'failed',
			amountINR: 3_250,
			refusal: 'Invalid reference number',
		};
		data.set(
			detail(
				{},
				{
					refundsDue: [
						refusedDue,
						{
							...refusedDue,
							id: 'rf_19',
							paymentId: 'pay_gc',
							status: 'waiting_for_gateway',
							amountINR: 0.5,
						},
					],
				},
			),
		);
		const { page } = render();
		const gateway = { id: 'pay_on', gateway: { id: 'ccavenue' }, recordedAt: '2026-12-20T05:01:00.000Z' } as never;
		expect(page.receivedWhen(gateway)).toBe('20 Dec 2026');
		expect(page.receivedTime(gateway)).toBe('10:31 am');
		expect(page.receivedTime({ gateway: null, receivedOn: '2026-12-20' } as never)).toBeNull();
		expect(page.clock('2026-12-20T05:01:00.000Z')).toBe('10:31 am');
		expect(page.refundRefused(gateway)).toEqual(refusedDue);
		// Only a refusal reads "Refund refused"; one not answered yet counts in what is still due.
		expect(page.refundRefused({ id: 'pay_gc' } as never)).toBeNull();
		expect(page.refundStillDue()).toBe(3_250.5);
		data.set(detail());
		expect([page.refundRefused(gateway), page.refundStillDue()]).toEqual([null, 0]);
	});

	it('names a split’s extra delivery charge, whether it is due, and adds it to the Summary’s total (SC1)', () => {
		const { page } = render();
		expect([page.extraCharges(), page.summaryTotal()]).toEqual([[], '—']);
		const shipment = (over: Record<string, unknown>) => ({
			createdAt: '2026-11-30T05:00:00.000Z',
			createdBy: 'adm_1',
			extraDeliveryINR: 0,
			extraBilledBy: null,
			...over,
		});
		data.set(
			detail(
				{ totalPaid: 10_180, balance: { dueINR: 150 } },
				{
					staff: { adm_1: 'Meera Sen' },
					shipments: [
						shipment({ extraDeliveryINR: 150 }),
						shipment({
							extraDeliveryINR: 90,
							createdBy: null,
							extraBilledBy: { kind: 'taxInvoice', id: 't' },
						}),
						shipment({}),
					],
				},
			),
		);
		expect(page.extraCharges()).toEqual([
			{
				parcel: 2,
				amountINR: 150,
				asked: page.day('2026-11-30T05:00:00.000Z'),
				by: 'Meera',
				due: true,
				billed: false,
				supplementary: null,
			},
			{
				parcel: 3,
				amountINR: 90,
				asked: page.day('2026-11-30T05:00:00.000Z'),
				by: '—',
				due: true,
				billed: true,
				supplementary: null,
			},
		]);
		expect(page.summaryTotal()).toBe(page.money(10_420));
		// Paid: nothing due; a foreign order keeps its own total with the rupees beside it.
		data.set(detail({ totalPaid: 96.04, currency: 'GBP' }, { shipments: [shipment({ extraDeliveryINR: 150 })] }));
		expect(page.extraCharges()[0]?.due).toBe(false);
		expect(page.summaryTotal()).toBe(`${page.money(96.04)} + ${page.rupees(150)}`);
		data.set(detail({ totalPaid: 2_000 }));
		expect(page.summaryTotal()).toBe(page.money(2_000));
	});

	it('names the supplementary invoice that billed an extra charge, and shows the challan column (picture 17)', () => {
		const { page } = render();
		expect(page.challanColumn()).toBe(false);
		const shipment = (over: Record<string, unknown>) => ({
			createdAt: '2026-12-23T05:00:00.000Z',
			createdBy: null,
			extraDeliveryINR: 80,
			challans: [],
			...over,
		});
		data.set(
			detail(
				{},
				{
					shipments: [
						shipment({
							extraBilledBy: {
								kind: 'debitNote',
								id: 'dn_1',
								number: 'DN/26-27/000001',
								invoiceNumber: 'TI/26-27/000005',
							},
							challans: [{ id: 'dc_1' }],
						}),
						shipment({ extraBilledBy: { kind: 'debitNote', id: 'dn_2', number: 'DN/26-27/000002' } }),
						// Billed before numbers were kept: nothing to name.
						shipment({ extraBilledBy: { kind: 'debitNote', id: 'dn_0' } }),
						shipment({ extraBilledBy: { kind: 'taxInvoice', id: 'ti_1', number: 'TI/26-27/000006' } }),
					],
				},
			),
		);
		expect(page.extraCharges().map((extra) => extra.supplementary)).toEqual([
			{ number: 'DN/26-27/000001', invoice: 'TI/26-27/000005' },
			{ number: 'DN/26-27/000002', invoice: '' },
			null,
			null,
		]);
		expect(page.challanColumn()).toBe(true);
	});

	it('words the shipping reason in each language, and none while it is still being worked out', () => {
		const trace = [JSON.stringify({ result: 'free', lineIds: ['a'], units: 1 })];
		data.set(detail({ shipping: { pending: true, trace, pieces: [] } }));
		const { page } = render();
		expect(page.shipReason()).toBe('');
		data.set(detail({ shipping: { pending: false, trace, pieces: [] } }));
		expect(page.shipReason()).toBe('ord_ship_more_free(1)');
		const bn = render({ lang: 'bn' });
		expect(bn.page.shipReason()).toBe('Ord_ship_more_free(1)');
		data.set(detail({ shipping: { pending: false, trace: [], pieces: [] } }));
		expect(bn.page.shipReason()).toBe('');
	});

	it('cash on delivery: what is due, by whom, and nothing once collected', () => {
		data.set(
			detail(
				{ paymentStatus: 'due_on_delivery', createdBy: 'adm_1', balance: { dueINR: 900 } },
				{ staff: { adm_1: 'Moulik Patra' } },
			),
		);
		const { page } = render();
		expect(page.codDue()).toEqual({ amountINR: 900, by: 'Moulik' });
		data.set(detail({ paymentStatus: 'due_on_delivery', createdBy: 'adm_9' }));
		expect(page.codDue()).toEqual({ amountINR: 2000, by: null });
		data.set(
			detail(
				{ paymentStatus: 'due_on_delivery' },
				{ payments: [{ method: 'cashOnDelivery', state: 'received' }] },
			),
		);
		expect(page.codDue()).toBeNull();
		data.set(detail({ paymentStatus: 'due_on_delivery' }, { payments: [{ method: 'cash', state: 'received' }] }));
		expect(page.codDue()?.amountINR).toBe(2000);
	});

	it('formats money, rupees, days, times, addresses, phones and countries', () => {
		data.set(detail({ currency: 'GBP' }));
		const { page } = render({ lang: 'bn' });
		expect(page.money(null)).toBe('—');
		expect(page.money(12)).toBe('£12.00');
		expect(page.moneyIn(12, 'USD')).toBe('$12.00');
		expect(page.rupees(1200)).toBe('₹1,200');
		expect(page.day('2026-11-19')).toContain('Nov');
		expect(page.when('2026-11-19T10:00:00.000Z')).toContain('Nov');
		expect(page.address(null)).toBe('—');
		expect(page.address({ line1: '1 College St', line2: ' ', city: 'Kolkata', country: 'IN' } as never)).toContain(
			'1 College St, Kolkata, ',
		);
		expect(page.address({ line1: 'A', countryCode: 'GB', country: 'x' } as never)).toContain('A, ');
		expect(page.phone(null)).toBe('');
		expect(page.phone({ mobile: { countryCallingCode: '91', number: '98000' } } as never)).toBe('+91 98000');
		expect(page.country(null)).toBe('');
		expect(page.country('not a code')).toBe('not a code');
		expect(page.time(null)).toBe('');
		expect(page.time('2026-11-19T10:00:00.000Z')).toBe('15:30');
	});

	it('names payment and request states as chips', () => {
		const { page } = render();
		expect(
			['received', 'pending', 'refunded', 'partRefunded', 'failed'].map((state) =>
				page.paymentPill({ state } as never),
			),
		).toEqual(['success', 'pending', 'refund', 'refund', 'failed']);
		expect(
			['paid', 'active', 'expired', 'failed', 'cancelled'].map((status) => page.requestPill({ status } as never)),
		).toEqual(['success', 'pending', 'failed', 'failed', 'cancelled']);
	});

	it('words every kind of history line, and who did it', () => {
		data.set(detail({ channel: 'shop' }, { staff: { adm_1: 'Moulik Patra' } }));
		const { page } = render();
		const line = (entry: Record<string, unknown>) =>
			page.historyLine({ at: 'x', by: null, byName: null, messages: [], ...entry } as never);
		expect(line({ kind: 'status', to: 'shipped', detail: { courier: 'Blue Dart', proof: 'photo.jpg' } }).text).toBe(
			'Blue Dart · ord_hist_proof(photo.jpg)',
		);
		expect(line({ kind: 'created', detail: { items: '2 pieces', method: 'keepOpen' } }).text).toBe(
			'ord_hist_opened(2 pieces)',
		);
		expect(line({ kind: 'created', detail: { items: '2 pieces' } }).text).toBe('ord_hist_created_items(2 pieces)');
		expect(line({ kind: 'lineAdded', detail: { items: 'Silk' } }).text).toBe('ord_hist_added(Silk)');
		expect(line({ kind: 'lineAdded', detail: {} }).text).toBe('ord_history_lineAdded');
		expect(line({ kind: 'lineRemoved', detail: { title: 'Silk' } }).text).toBe('ord_hist_removed_one(1|Silk|₹0)');
		expect(line({ kind: 'lineRemoved', detail: { title: 'Silk', quantity: 2, amountINR: 500 } }).text).toBe(
			'ord_hist_removed_two(2|Silk|₹500)',
		);
		expect(line({ kind: 'lineRemoved', detail: { title: 'Silk', quantity: 3 } }).text).toContain(
			'ord_hist_removed_other',
		);
		expect(line({ kind: 'lineRemoved', detail: {} }).text).toBe('ord_history_lineRemoved');
		expect(line({ kind: 'comment', comment: 'Hi' })).toMatchObject({ text: 'ord_hist_comment(Hi)', comment: null });
		expect(line({ kind: 'comment' }).text).toBe('ord_hist_comment()');
		expect(
			line({ kind: 'payment', detail: { gateway: 'paypal', amountINR: 900, requestAt: '2026-11-19' } }).text,
		).toContain('ord_hist_paid_request(₹900|ord_req_gateway_paypal|');
		expect(line({ kind: 'payment', detail: { amountINR: 900, method: 'upi' } }).text).toBe(
			'ord_hist_payment_recorded(₹900|ord_method_upi)',
		);
		expect(line({ kind: 'payment', detail: { amountINR: 900 } }).text).toBe('ord_hist_payment_recorded(₹900|)');
		expect(line({ kind: 'payment', detail: { gateway: 'paypal' } }).text).toBe('ord_history_payment');
		expect(line({ kind: 'payment', detail: {} }).text).toBe('ord_history_payment');
		expect(line({ kind: 'invoiceAddress', comment: 'phoneCall' }).comment).toBe('ord_confirmed_phoneCall');
		expect(line({ kind: 'note', comment: 'just a note' }).comment).toBe('just a note');
		expect(page.historyComment({ kind: 'note' } as never)).toBe('');
		expect(line({ kind: 'note', by: 'adm_1' }).by).toBe('Moulik');
		expect(line({ kind: 'note', byName: 'Bina Das' }).by).toBe('Bina');
		expect(line({ kind: 'note' }).by).toBe('ord_by_shop');
		data.set(detail({ channel: 'admin' }));
		expect(line({ kind: 'note' }).by).toBe('ord_by_system');
	});

	it('words the shop’s own cancels, a refund and a payment after the not-paid cancel (owner, 2026-11-27)', () => {
		const lines = [
			line({ lineId: 'l1', title: { en: 'Silk' } }),
			line({ lineId: 'l2', title: { en: 'Cotton' } }),
			// Saved without an id: named by its SKU.
			line({ lineId: null, sku: 'SAR-9', title: { en: 'Linen' } } as never),
		];
		data.set(detail({ channel: 'shop', lines }));
		const { page } = render();
		const entry = (kind: string, detail: Record<string, unknown>) =>
			page.historyLine({ at: 'x', by: null, byName: null, messages: [], kind, to: 'cancelled', detail } as never);
		expect(entry('status', { reason: 'notPaid', auto: true, hours: 24 })).toMatchObject({
			lead: 'ord_status_cancelled',
			text: 'ord_hist_cancel_not_paid(24)',
		});
		// A person's "not paid" isn't the sweep's.
		expect(entry('status', { reason: 'notPaid' }).text).toBe('');
		// The shopper checked out again: the newer order is named, and it names this one. The coupon is said when it moved.
		expect(entry('status', { reason: 'notPaid', replacedBy: 'ST/26-27/0002' }).text).toBe(
			'ord_hist_cancel_replaced_by(ST/26-27/0002)',
		);
		expect(entry('status', { reason: 'notPaid', replacedBy: 'ST/26-27/0002', coupon: 'PUJA500' }).text).toBe(
			'ord_hist_cancel_replaced(ST/26-27/0002)',
		);
		// Staff switched it to rupees.
		expect(
			entry('status', { reason: 'paymentNotReceived', replacedBy: 'ST/26-27/0002', inRupees: true }).text,
		).toBe('ord_hist_cancel_in_rupees(ST/26-27/0002)');
		expect(entry('created', { channel: 'shop', replaces: 'ST/26-27/0001' }).text).toBe(
			'ord_history_created · ord_hist_replaces(ST/26-27/0001)',
		);
		expect(entry('status', { reason: 'soldOutBeforePayment', soldOutLines: 'l2' }).text).toBe(
			'ord_hist_sold_before_payment(Cotton)',
		);
		const refund = { refund: 'R1', gateway: 'ccavenue', amountINR: 900 };
		expect(entry('payment', { ...refund, outcome: 'accepted', soldOutLines: 'l1,l2,SAR-9' }).text).toBe(
			'ord_hist_refunded(₹900|ord_req_gateway_ccavenue) · ord_hist_sold_before_payment(Silk, Cotton, Linen)',
		);
		expect(entry('payment', { ...refund, outcome: 'duplicate' }).text).toBe(
			'ord_hist_refunded(₹900|ord_req_gateway_ccavenue)',
		);
		expect(entry('payment', { ...refund, outcome: 'refused' }).text).toBe(
			'ord_hist_refund_unconfirmed(₹900|ord_req_gateway_ccavenue)',
		);
		// Older refund rows kept no amount or gateway.
		expect(entry('payment', { refund: 'R1', outcome: 'accepted' }).text).toBe('ord_history_payment');
		expect(entry('payment', { gateway: 'paypal', amountINR: 900, afterCancel: true }).text).toBe(
			'ord_hist_paid_via(₹900|ord_req_gateway_paypal) · ord_hist_after_not_paid_cancel',
		);
		// No order read yet: no lines to name.
		data.set(undefined);
		expect(entry('status', { reason: 'soldOutBeforePayment', soldOutLines: 'l2' }).text).toBe(
			'ord_hist_sold_before_payment()',
		);
	});

	it('words payment requests: amounts, who it went to, how long it lasts, attempts and checks', () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date('2026-11-20T10:00:00.000Z'));
		data.set(detail({ lines: [line({ held: true, quantity: 2 })] }, { staff: { adm_1: 'Moulik Patra' } }));
		const { page } = render();
		expect(page.requestSentWords(request())).toContain('ord_req_sent_ccavenue');
		expect(
			page.requestedLine(
				request({ currency: 'USD', amount: 15, sentTo: { email: 'a@b.test', mobile: '+919800000000' } }),
			),
		).toContain('ord_req_to_both');
		expect(page.requestedLine(request({ sentTo: { email: 'a@b.test', mobile: null } }))).toContain(
			'a@b.test|Moulik',
		);
		expect(page.requestedLine(request({ createdBy: 'adm_9', sentTo: { email: null, mobile: '98' } }))).toContain(
			'98|ord_by_system',
		);
		expect(page.requestedLine(request())).toContain('—');
		expect(page.validLine(request({ status: 'expired' }))).toContain('ord_req_valid_expired');
		expect(page.validLine(request({ status: 'expired', gatewayCancelled: true }))).toContain(
			'ord_req_valid_expired_cancelled',
		);
		expect(page.validLine(request({ currency: 'USD' }))).toContain('ord_req_valid_fixed');
		expect(page.validLine(request())).toContain('ord_req_valid_held_other');
		data.set(detail({ lines: [line({ held: true })] }));
		expect(page.validLine(request())).toContain('ord_req_valid_held_one');
		data.set(detail());
		expect(page.validLine(request())).not.toContain('ord_req');
		expect(
			page.attemptsSummary(
				request({
					attempts: [
						{ state: 'failed', method: 'card', at: '2026-11-20T09:00:00.000Z' },
						{ state: 'failed', method: null, at: '2026-11-20T09:01:00.000Z' },
						{ state: 'captured', method: null, at: '2026-11-20T09:02:00.000Z' },
					],
				}),
			),
		).toContain('(ord_req_declined)');
		expect(page.paidAttempt(request())).toBeNull();
		expect(page.hasPendingAttempt(request({ attempts: [{ state: 'pending' }] }))).toBe(true);
		expect(page.checkedLine(request())).toBeNull();
		expect(page.checkedLine(request({ lastCheckedAt: '2026-11-20T09:59:30.000Z' }))).toContain(
			'ord_req_checked_just_now',
		);
		expect(page.checkedLine(request({ lastCheckedAt: '2026-11-20T09:00:00.000Z' }))).toContain(
			'ord_req_checked_at',
		);
		expect(page.smsReachable(request())).toBe(false);
		expect(page.smsReachable(request({ sentTo: { mobile: '+91 98000-00000' } }))).toBe(true);
		// Our own SMS goes abroad too (owner, 24 Dec 2026).
		expect(page.smsReachable(request({ sentTo: { mobile: '+44 7700900123' } }))).toBe(true);
	});

	it('says what a gateway payment should bring into a payout, or the payout that paid it (brief 26 revision 8, E3)', () => {
		data.set(
			detail(
				{},
				{
					payouts: {
						pay_paid: {
							payoutReference: 'PAYOUT-88',
							date: '2026-12-04',
							bankName: 'HDFC ··4521',
							matchedOn: null,
						},
						pay_matched: {
							payoutReference: 'PAYOUT-90',
							date: '2026-12-06',
							bankName: 'HDFC ··4521',
							matchedOn: '2026-12-07',
						},
						pay_nobank: { payoutReference: 'PAYOUT-89', date: '2026-12-05', bankName: '', matchedOn: null },
					},
				},
			),
		);
		const { page } = render();
		const expected = { chargesPaise: 20_640, gstPaise: 0, netPaise: 483_360, source: 'gateway' };
		const line = page.payoutLine({ id: 'pay_1', amountINR: 5_040, gateway: { id: 'paypal' }, expected } as never);
		expect(line).toContain('ord_payment_expected_gateway');
		expect(line).toContain('ord_payment_expected_gateway(PayPal|');
		// PayPal credits ₹5,100.00 for ₹5,040.00 paid: its fee ₹218.04, and ₹278.04 of exchange gain, each as kept.
		const gained = {
			chargesPaise: 21_804,
			gstPaise: 0,
			netPaise: 510_000,
			exchangePaise: 27_804,
			source: 'gateway',
		};
		expect(
			page.payoutLine({ id: 'pay_1', amountINR: 5_040, gateway: { id: 'paypal' }, expected: gained } as never),
		).toBe('ord_payment_expected_exchange_gain(PayPal|₹5,040|₹218.04|₹278.04|₹5,100)');
		// ₹4,700.00 credited: the fee ₹200.94 and an exchange loss of ₹139.06, shown as an amount.
		const lost = {
			chargesPaise: 20_094,
			gstPaise: 0,
			netPaise: 470_000,
			exchangePaise: -13_906,
			source: 'gateway',
		};
		expect(
			page.payoutLine({ id: 'pay_1', amountINR: 5_040, gateway: { id: 'paypal' }, expected: lost } as never),
		).toBe('ord_payment_expected_exchange_loss(PayPal|₹5,040|₹200.94|₹139.06|₹4,700)');
		expect(page.payoutLine({ id: 'pay_paid', gateway: { id: 'paypal' } } as never)).toContain(
			'ord_payment_paid_out_bank',
		);
		expect(page.payoutLine({ id: 'pay_nobank', gateway: { id: 'paypal' } } as never)).toContain(
			'ord_payment_paid_out(',
		);
		const matched = page.payoutLine({ id: 'pay_matched', gateway: { id: 'paypal' } } as never);
		expect(matched).toContain('ord_payment_paid_out_matched');
		expect(matched).toContain('PAYOUT-90');
		expect(page.payoutLine({ id: 'pay_2', gateway: { id: 'ccavenue' }, expected: null } as never)).toBeNull();
		expect(page.payoutLine({ id: 'pay_3', gateway: null, expected } as never)).toBeNull();
	});

	it('words payments: method, who recorded it and when, and line prices and the buyer’s phone', () => {
		data.set(
			detail(
				{ buyer: { name: 'Asha Roy', mobile: { countryCallingCode: '91', number: '98000 00000' } } },
				{ staff: { adm_1: 'Moulik' } },
			),
		);
		const { page } = render();
		expect(
			page.paymentMethodWords({ method: 'gateway', gateway: { id: 'paypal', requestId: 'r1' } } as never),
		).toBe('ord_pay_method_link(ord_gateway_paypal)');
		expect(
			page.paymentMethodWords({ method: 'gateway', gateway: { id: 'ccavenue', requestId: null } } as never),
		).toBe('ord_pay_method_shop(ord_gateway_ccavenue)');
		expect(page.paymentMethodWords({ method: 'gateway', gateway: null } as never)).toBe('ord_method_gateway');
		expect(page.recordedBy({ gateway: { id: 'paypal' } } as never)).toBe('PayPal');
		expect(page.recordedBy({ gateway: { id: 'ccavenue' } } as never)).toBe('ord_recorded_by_gateway');
		expect(page.recordedBy({ gateway: null, recordedBy: 'adm_1' } as never)).toBe('Moulik');
		expect(page.recordedBy({ gateway: null, recordedBy: 'adm_9' } as never)).toBe('—');
		expect(page.recordedBy({ gateway: null, recordedBy: null } as never)).toBe('—');
		expect(page.receivedWhen({ gateway: { id: 'x' }, recordedAt: '2026-11-19T10:00:00.000Z' } as never)).toContain(
			'Nov',
		);
		expect(page.receivedWhen({ gateway: null, receivedOn: '2026-11-19' } as never)).toContain('Nov');
		expect(page.receivedWhen({ gateway: null, receivedOn: null } as never)).toBe('—');
		expect(page.linePrice(line({ pricing: { mrpUnitINR: 1200 } } as never))).toContain('ord_line_mrp_price');
		expect(page.linePrice(line({ pricing: { mrpUnitINR: 900 } } as never))).toBe('₹1,000');
		expect(page.linePrice(line())).toBe('₹1,000');
		expect(page.buyerPhone()).toBe('+91 98000 00000');
		data.set(detail({ buyer: { name: 'A', mobile: { countryCallingCode: '44', number: '7700 900' } } }));
		expect(page.buyerPhone()).toBe('+44 7700900');
		// A counter bill's phone that can't be read as a number, as it was typed.
		data.set(detail({ buyer: { name: 'A', mobile: null, mobileAsTyped: '98311 2233' } }));
		expect(page.buyerPhone()).toBe('98311 2233');
		data.set(detail({ buyer: { name: 'A', mobile: null } }));
		expect(page.buyerPhone()).toBe('');
		data.set(detail({ buyer: null }));
		expect(page.buyerPhone()).toBe('');
		expect(page.buyerFirstName()).toBe('');
	});

	it('sets, pieces and free items in the Pack list, with their options and ticks', () => {
		const set = line({ lineId: 'set', role: 'bundle', title: { en: 'Wedding set' } });
		const piece = line({
			lineId: 'p1',
			parentLineId: 'set',
			role: 'piece',
			attributes: { colour: 'Red' },
			lineTotalPaid: 600,
		});
		const extra = line({ lineId: 'x1', parentLineId: 'set', role: 'extra', lineTotalPaid: 100 });
		const pieceFree = line({
			lineId: 'f1',
			parentLineId: 'p1',
			role: 'free',
			addons: [{ code: 'fall', label: null, value: 'yes' }],
		});
		const product = line({ lineId: 'prod', title: { en: 'Silk' } });
		const lineFree = line({ lineId: 'f2', parentLineId: 'prod', role: 'free' });
		const noId = line({ lineId: null as never, title: undefined as never });
		data.set(
			detail({
				status: 'placed',
				lines: [set, piece, extra, pieceFree, product, lineFree, noId],
				packTicks: ['p1'],
			}),
		);
		const { page } = render();
		expect(page.setCounts(set)).toBe('ord_set_pieces_one(1) ord_set_extras(1)');
		expect(page.setCounts(product)).toBe('ord_set_pieces(0)');
		expect(page.setTotalPaid(set)).toBe(700);
		expect(page.attributeValues(piece)).toEqual(['Red']);
		expect(page.attributeValues(product)).toEqual([]);
		expect(page.freeCount(product)).toBe(1);
		expect(page.depthOf(pieceFree)).toBe(2);
		expect(page.depthOf(lineFree)).toBe(1);
		expect(page.pieceNumber(product)).toBe(0);
		const keys = page.packRows().map((row) => row.from.key);
		expect(keys).toEqual([
			'ord_pack_from_piece',
			'ord_pack_from_extra',
			'ord_pack_from_free_piece',
			'ord_pack_from_line',
			'ord_pack_from_free_line',
			'ord_pack_from_line',
		]);
		expect(page.packRows()[2]?.options).toBe('fall: yes');
		expect(page.packRows()[0]?.ticked).toBe(true);
		expect(page.packRows()[5]?.ticked).toBe(false);
		expect(page.packing()).toBe(true);
		expect(page.packTicked()).toBe(1);
		data.set(
			detail({ status: 'placed', lines: [line({ lineId: 'gone', parentLineId: 'missing', role: 'piece' })] }),
		);
		expect(page.packRows()[0]?.from).toEqual({ key: 'ord_pack_from_line', params: { n: 0 } });
		data.set(detail({ status: undefined as never }));
		expect(page.packing()).toBe(false);
	});
});

describe('the order page: more words', () => {
	it('a due total, requests, attempts, a lapsed request, open days, payments received and held pieces', () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date('2026-11-20T00:00:00.000Z'));
		const held = line({ lineId: 'h', held: true, quantity: 2 });
		data.set(
			detail(
				{ openedAt: '2026-11-10T00:00:00.000Z', lines: [held, line({ lineId: 'n' })], history: undefined },
				{
					payments: [{ state: 'received' }, { state: 'pending' }],
					requests: [request({ id: 'old', status: 'active' }), request({ id: 'new', status: 'expired' })],
				},
			),
		);
		const { page } = render();
		expect(page.totalWords()).toBe('ord_total_due');
		expect(page.history()).toEqual([]);
		expect(page.activeRequest()?.id).toBe('old');
		expect(page.lapsedRequest()?.id).toBe('new');
		expect(page.openDays()).toBe(10);
		expect(page.receivedCount()).toBe(1);
		expect(page.heldPieces()).toBe(2);
		expect(page.packPieces()).toBe(3);
		expect(
			page.paidAttempt(request({ attempts: [{ state: 'failed' }, { state: 'captured', at: 'x' }] })),
		).toMatchObject({ state: 'captured' });
		data.set(detail({}, { requests: [request({ status: 'active' })] }));
		expect([page.packRows(), page.lapsedRequest(), page.heldPieces()]).toEqual([[], null, 0]);
	});

	it('B10-PROMO screens: names promotional gift card money apart from coupons, and what of it went back', () => {
		const draw = { lotId: 'gcl_1', cardId: 'gc_1', last4: 'PHMQ', lotKind: 'promotional', amountINR: 1000 };
		const back = (over: Record<string, unknown>) => ({
			drawLotId: 'gcl_1',
			cardId: 'gc_1',
			last4: 'PHMQ',
			amountINR: 1000,
			until: '2027-03-31',
			ended: false,
			undoneAt: null,
			...over,
		});
		data.set(
			detail({
				status: 'cancelled',
				balance: { couponINR: 1200 },
				giftCardDiscounts: [draw, { ...draw, lotId: 'gcl_2', last4: 'ZZ01', amountINR: 100 }],
				promoBacks: [back({}), back({ amountINR: 100, last4: 'ZZ01', ended: true }), back({ undoneAt: 'x' })],
			}),
		);
		const { page } = render();
		expect([page.promoDiscount(), page.couponsOnly(), page.promoGivenBack()]).toEqual([
			{ amountINR: 1100, cards: 'PHMQ, ZZ01' },
			100,
			1000,
		]);
		expect(page.promoBacks().map((b) => [b.last4, b.ended])).toEqual([
			['PHMQ', false],
			['ZZ01', true],
		]);
		data.set(detail({ balance: { couponINR: 0 } }));
		expect([page.promoDiscount(), page.couponsOnly(), page.promoBacks(), page.promoGivenBack()]).toEqual([
			null,
			0,
			[],
			0,
		]);
		data.set(detail({ balance: undefined }));
		expect(page.couponsOnly()).toBe(0);
	});

	it('of two pieces on a coupon and promotional money, one cancelled leaves each row at what the other piece had', () => {
		// Two sarees of ₹2,000 on a ₹400 coupon and ₹1,000 promotional: each has ₹200 and ₹500 off.
		const saree = (lineId: string) => line({ lineId, lineTotalINR: 2000, couponINR: 700, promoINR: 500 });
		const used = { lotId: 'gcl_1', cardId: 'gc_1', last4: 'PHMQ', lotKind: 'promotional', amountINR: 1000 };
		const order = (lines: OrderLine[], couponINR: number, over: Record<string, unknown> = {}) =>
			detail({ lines, balance: { couponINR }, giftCardDiscounts: [used], ...over });
		data.set(order([saree('l1'), saree('l2')], 1400));
		const { page } = render();
		expect([page.promoDiscount(), page.couponsOnly()]).toEqual([{ amountINR: 1000, cards: 'PHMQ' }, 400]);
		const back = { drawLotId: 'gcl_1', cardId: 'gc_1', last4: 'PHMQ', until: '2027-03-31', ended: false };
		const promoBacks = [{ ...back, amountINR: 500, undoneAt: null }];
		data.set(order([saree('l1')], 700, { promoBacks }));
		expect([page.promoDiscount(), page.couponsOnly(), page.promoGivenBack()]).toEqual([
			{ amountINR: 500, cards: 'PHMQ' },
			200,
			500,
		]);
		// The same order from before its lines said what the money paid of them: the cancel's share says it.
		const before = { ...saree('l1'), promoINR: undefined };
		const share = { ...promoBacks[0], reason: 'pieces_cancelled', document: null, round: 0 };
		data.set(order([before], 700, { promoBacks: [share] }));
		expect([page.promoDiscount()?.amountINR, page.couponsOnly(), page.promoGivenBack()]).toEqual([500, 200, 500]);
		// The last piece it paid for gone, too: no row, as for a coupon.
		data.set(order([line({ lineId: 'l3', promoINR: 0 })], 0));
		expect([page.promoDiscount(), page.couponsOnly()]).toEqual([null, 0]);
		data.set(undefined);
		expect(page.promoDiscount()).toBeNull();
	});

	it('a whole order cancelled shows all the promotional money used, and all of it given back, as pictured', () => {
		// The approved picture: ₹2,500 less ₹1,000 promotional is ₹1,500, refunded; the lines stay on the order.
		const used = { lotId: 'gcl_1', cardId: 'gc_1', last4: 'PHMQ', lotKind: 'promotional', amountINR: 1000 };
		const back = { ...used, until: '2027-03-31', ended: false, undoneAt: null, round: 0, document: null };
		const cancelled = (promoINR?: number) =>
			detail({
				status: 'cancelled',
				lines: [line({ lineTotalINR: 2500, couponINR: 1000, promoINR })],
				subtotalPaid: 2500,
				totalINR: 1500,
				balance: { couponINR: 1000, paidINR: 1500, refundedINR: 1500 },
				giftCardDiscounts: [used],
				promoBacks: [{ ...back, reason: 'order_cancelled' }],
			});
		const { page } = render();
		for (const order of [cancelled(1000), cancelled()]) {
			data.set(order);
			expect([page.promoDiscount(), page.couponsOnly(), page.promoGivenBack()]).toEqual([
				{ amountINR: 1000, cards: 'PHMQ' },
				0,
				1000,
			]);
		}
	});

	it('a free item whose piece has no set, and a piece of a set with no name', () => {
		const piece = line({ lineId: 'p', parentLineId: 'gone', role: 'piece' });
		const free = line({ lineId: 'f', parentLineId: 'p', role: 'free' });
		const set = line({ lineId: 's', role: 'bundle', title: {} as never });
		const inSet = line({ lineId: 'q', parentLineId: 's', role: 'piece' });
		data.set(detail({ lines: [piece, free, set, inSet] }));
		const { page } = render();
		const rows = page.packRows();
		expect(rows.find((row) => row.line.lineId === 'f')?.from).toEqual({
			key: 'ord_pack_from_free_piece',
			params: { n: 0, set: '' },
		});
		expect(rows.find((row) => row.line.lineId === 'q')?.from.params).toEqual({ set: '', n: 1 });
	});
});

describe('the order page: actions', () => {
	it('records a refund made in PayPal on a PayPal order, and lists wallet and PayPal refunds (wallet brief W11, W12)', async () => {
		const paypal = { id: 'p1', method: 'gateway', state: 'received', gateway: { id: 'paypal' } };
		data.set(detail({}, { payments: [paypal], staff: { adm_1: 'Meera Sen' } }));
		moneyRows.set({
			walletEntries: [
				{ id: 'w1', kind: 'refund', amountINR: 9_964 },
				{ id: 'w2', kind: 'spent', amountINR: -500 },
				{ id: 'w3', kind: 'refund', amountINR: -1 },
			],
			paypalRefunds: [{ id: 'ppr_1' }],
		});
		const { page, notifier, modals } = render({ popups: [{ id: 'ppr_1' }] });
		expect(page.paypalPaid()).toBe(true);
		expect(page.walletRefunds().map((e) => e.id)).toEqual(['w1']);
		expect(page.paypalRefunds()).toEqual([{ id: 'ppr_1' }]);
		expect([page.staffName('adm_1'), page.staffName('adm_9'), page.staffName(null)]).toEqual(['Meera', '—', '—']);
		await page.recordPaypalRefund();
		expect(modals.open).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ size: 'lg' }));
		expect(notifier.showSuccess).toHaveBeenCalledWith('ppr_recorded');
		const closed = render({ popups: [new Error('closed')] });
		await closed.page.recordPaypalRefund();
		expect(closed.notifier.showSuccess).not.toHaveBeenCalled();
		// A rupee order, and before anything is read: no PayPal button, no rows.
		data.set(detail({}, { payments: [{ ...paypal, gateway: { id: 'ccavenue' } }] }));
		moneyRows.set(undefined);
		expect([page.paypalPaid(), page.walletRefunds(), page.paypalRefunds()]).toEqual([false, [], []]);
		data.set(undefined);
		expect(page.paypalPaid()).toBe(false);
		await page.recordPaypalRefund();
		expect(modals.open).toHaveBeenCalledTimes(1);
	});

	it('says disputes at the top, owes what lost ones leave, and opens each dispute step (wallet brief W13–W18)', async () => {
		data.set(detail({ buyer: { name: 'Kavya Sharma' } }));
		const draft = {
			id: 'd1',
			status: 'draft',
			kind: 'dispute',
			walletHeldINR: 0,
			heldINR: null,
			openedOn: '2026-11-30',
			recoveries: [],
		};
		const open = { ...draft, id: 'd2', status: 'open', walletHeldINR: 4_680, heldINR: 10_291 };
		const openNoFigures = { ...draft, id: 'd7', status: 'open', heldINR: null };
		const lost = {
			...draft,
			id: 'd3',
			status: 'lost',
			version: 5,
			close: { receivableINR: 5_500 },
			recoveries: [{ amountINR: 2_200 }],
			writeOff: { amountINR: 3_300, approvedAt: '2027-01-07T05:00:00.000Z' },
		};
		const owing = { ...lost, id: 'd4', writeOff: null };
		const won = { ...draft, id: 'd5', status: 'won' };
		const noClose = { ...lost, id: 'd6', close: null, recoveries: [], writeOff: null };
		moneyRows.set({
			walletEntries: [],
			paypalRefunds: [],
			disputes: { disputes: [draft, open, lost, owing, won, noClose, openNoFigures], canApproveWriteOff: true },
		});
		const { page, notifier, gateway, modals } = render({ popups: [{ id: 'd1' }] });
		expect(page.canApproveWriteOff()).toBe(true);
		expect(page.disputeAlerts().map((a) => [a.id, a.open, a.text.split('(')[0]])).toEqual([
			['d1', false, 'dsp_alert_draft'],
			['d2', true, 'dsp_alert_open_wallet'],
			['d7', true, 'dsp_alert_open'],
		]);
		expect(page.owedAfterDispute()).toBe(3_300);
		await page.recordDispute();
		await page.onDisputeAction({ kind: 'close', dispute: open as never });
		expect(modals.open).toHaveBeenCalledTimes(2);
		expect(notifier.showSuccess).toHaveBeenLastCalledWith('dsp_saved');
		await page.onDisputeAction({ kind: 'approve', dispute: owing as never });
		expect(gateway.approveDisputeWriteOff).toHaveBeenCalledWith('d4', { version: 5, on: '2026-12-18' });
		expect(notifier.showSuccess).toHaveBeenLastCalledWith('dsp_approved');
		gateway.approveDisputeWriteOff.mockReturnValueOnce(throwError(() => ({ status: 0 })));
		await page.onDisputeAction({ kind: 'approve', dispute: owing as never });
		expect(notifier.showError).toHaveBeenCalledWith('ord_action_failed');
		expect(page.busy()).toBeNull();
		const closed = render({ popups: [new Error('closed')] });
		await closed.page.onDisputeAction({ kind: 'recovery', dispute: lost as never });
		expect(closed.notifier.showSuccess).not.toHaveBeenCalled();
		// No order read yet: nothing opens; no buyer name and no disputes: nothing said.
		data.set(undefined);
		moneyRows.set(undefined);
		await page.recordDispute();
		expect(modals.open).toHaveBeenCalledTimes(2);
		expect([page.disputes(), page.canApproveWriteOff(), page.disputeAlerts(), page.owedAfterDispute()]).toEqual([
			[],
			false,
			[],
			0,
		]);
	});

	it('says why a parcel can’t be set back to on the way, inside the reason pop-up', async () => {
		data.set(detail());
		const { page, gateway } = render();
		h.reason = 'The courier scanned the wrong parcel';
		const parcel = { id: 'shp_1', number: 'P1', status: 'delivered', history: [] };
		const refusedWith = async (code: string) => {
			const parcelBackOnWay = vi.fn(() => throwError(() => ({ error: { issues: [{ code, message: '' }] } })));
			Object.assign(gateway, { parcelBackOnWay });
			return page.parcelBackOnWay(parcel as never).then(
				() => 'went',
				(error: Error) => error.message,
			);
		};
		// The page behind reads the order again, so it doesn’t ask for a reload.
		expect(await refusedWith('stale_revision')).toBe('ships_from_changed');
		expect(await refusedWith('parcel_has_return')).toBe(ORDER_REFUSALS.en['ord_problem_parcel_has_return']);
	});

	it('says a dispute holds the order, and lets it go on with a reason (audit A-46)', async () => {
		const draft = {
			id: 'd1',
			status: 'draft',
			kind: 'chargeback',
			caseId: 'CB-1',
			walletHeldINR: 0,
			recoveries: [],
		};
		const lost = { ...draft, id: 'd2', status: 'lost', close: { receivableINR: 0 }, writeOff: null };
		const holds = ['d1', 'd2'].map((disputeId) => ({
			disputeId,
			caseId: 'CB-1',
			state: disputeId === 'd1' ? ('open' as const) : ('lost' as const),
			since: '2026-12-24T05:00:00.000Z',
		}));
		moneyRows.set({
			walletEntries: [],
			paypalRefunds: [],
			disputes: { disputes: [draft, lost], canApproveWriteOff: false },
		});
		data.set(detail({ disputeHolds: holds }, { disputeHold: 'disputeOpen' }));
		const { page, notifier, gateway } = render();
		expect(page.heldByDisputes()).toEqual(['d1', 'd2']);
		expect(page.disputeAlerts().map((alert) => [alert.id, alert.open, alert.text])).toEqual([
			['d1', false, 'dsp_alert_draft(|) dsp_alert_held'],
			['d2', true, 'dsp_alert_lost'],
		]);
		h.reason = 'The buyer is closing the case';
		await page.onDisputeAction({ kind: 'letGo', dispute: draft as never });
		expect(gateway.letDisputeHoldGo).toHaveBeenCalledWith('d1', { reason: 'The buyer is closing the case' });
		expect(notifier.showSuccess).toHaveBeenLastCalledWith('dsp_let_go_done');
		// The button opens at the length the API takes, and not before.
		expect(h.asked?.least).toBe(DisputeHoldReleaseWrite.shape.reason.minLength);
		// Pressed again by someone else meanwhile: said in the page's language, inside the reason pop-up.
		gateway.letDisputeHoldGo.mockReturnValueOnce(
			throwError(() => ({ status: 409, error: { issues: [{ code: 'payment_dispute_no_hold', message: '' }] } })),
		);
		await expect(page.onDisputeAction({ kind: 'letGo', dispute: draft as never })).rejects.toThrow(
			ORDER_REFUSALS.en['ret_problem_payment_dispute_no_hold'],
		);
		gateway.letDisputeHoldGo.mockReturnValueOnce(throwError(() => ({ status: 0 })));
		await expect(page.onDisputeAction({ kind: 'letGo', dispute: draft as never })).rejects.toThrow(
			'ord_action_failed',
		);
		// Every piece has left: the server names no hold, so nothing of it is said and a lost case has no alert.
		data.set(detail({ disputeHolds: holds }));
		expect([page.heldByDisputes(), page.disputeAlerts().map((alert) => alert.text)]).toEqual([
			[],
			['dsp_alert_draft(|)'],
		]);
		h.reason = 'Called the buyer';
	});

	it('discards a draft dispute with a reason, naming the other number of the same chargeback', async () => {
		const draft = { id: 'd1', status: 'draft', kind: 'dispute', caseId: 'PP-D-1', amount: 60, version: 2 };
		data.set(detail());
		const { page, notifier, gateway } = render();
		h.reason = 'PayPal closed the case';
		const discard = (over: Record<string, unknown> = {}) =>
			page.onDisputeAction({ kind: 'discard', dispute: { ...draft, ...over } as never });
		await discard();
		expect(gateway.discardDispute).toHaveBeenCalledWith('d1', { version: 2, reason: 'PayPal closed the case' });
		expect(notifier.showSuccess).toHaveBeenLastCalledWith('dsp_discarded');
		expect(h.asked?.body).toBe('dsp_discard_text');
		expect(h.asked?.least ?? MIN_REASON).toBe(PaymentDisputeDiscardWrite.shape.reason.minLength);
		const otherCases = [
			{ caseId: '8AB-REV', amount: 60 },
			{ caseId: 'PP-D-2', amount: 40 },
		];
		await discard({ otherCases });
		expect([h.asked?.body, h.asked?.params?.['others']]).toEqual(['dsp_discard_text_others', '8AB-REV']);
		// A draft for less than PayPal named, as lost cases left no more: its other number is known by what PayPal named.
		await discard({ amount: 25, reportedAmount: 60, otherCases });
		expect(h.asked?.params?.['others']).toBe('8AB-REV');
		// Confirmed by someone else meanwhile: said in the page's language, inside the reason pop-up.
		const code = 'payment_dispute_discard_not_draft';
		gateway.discardDispute.mockReturnValueOnce(
			throwError(() => ({ status: 409, error: { issues: [{ code, message: '' }] } })),
		);
		await expect(discard()).rejects.toThrow(ORDER_REFUSALS.en[`ret_problem_${code}`]);
		// Closed without a word: nothing is sent, and the page reads the order again.
		const sent = gateway.discardDispute.mock.calls.length;
		h.reason = null;
		await discard();
		expect(gateway.discardDispute).toHaveBeenCalledTimes(sent);
		expect(h.invalidate).toHaveBeenCalled();
		h.reason = 'Called the buyer';
	});

	it('words each dispute stage in History (W15, W17)', () => {
		data.set(detail());
		const { page } = render();
		const line = (to: string, detail: Record<string, unknown>) =>
			page.historyLine({
				at: '2026-11-30T05:00:00.000Z',
				by: null,
				kind: 'dispute',
				to,
				detail,
				messages: [],
			} as never);
		expect([
			line('open', { heldINR: 10_291, caseId: 'PP-D-1' }).lead,
			line('open', { heldINR: 10_291, caseId: 'PP-D-1' }).text,
		]).toEqual(['ord_hist_dispute_open', 'ord_hist_dispute_held(₹10,291|PP-D-1)']);
		expect(line('draft', { caseId: 'PP-D-1' }).text).toBe('ord_hist_dispute_case(PP-D-1)');
		const gone = line('discarded', { caseId: 'PP-D-1' });
		expect([gone.lead, gone.text]).toEqual(['ord_hist_dispute_discarded', 'ord_hist_dispute_case(PP-D-1)']);
		expect(line('won', { backINR: 10_228 }).text).toBe('ord_hist_dispute_back(₹10,228)');
		expect(line('lost', { owedINR: 5_500, walletINR: 4_680 }).text).toBe(
			'ord_hist_dispute_owed(₹5,500) · ord_hist_dispute_wallet(₹4,680)',
		);
		expect(line('lost', { owedINR: 0, walletINR: 0 }).text).toBe('');
		expect(line('recovery', { amountINR: 2_200 }).text).toBe('₹2,200');
		expect(line('open', {}).text).toBe('ord_hist_dispute_held(₹0|)');
		expect(line(null as never, {}).lead).toBeNull();
	});

	it('reads what left-out pieces were worth and what is on the invoice from the server (picture 3, OA-06)', () => {
		data.set(detail({ balance: { leftOutINR: 2_100, invoicedINR: 4_200 } } as never));
		const { page } = render();
		expect([page.leftOutINR(), page.invoicedINR()]).toEqual([2_100, 4_200]);
		// Before the first invoice there is no "On the invoice" figure, and most orders leave nothing out.
		data.set(detail());
		expect([page.leftOutINR(), page.invoicedINR()]).toEqual([0, null]);
	});

	it('after the invoice, the way chosen for the money left opens at once (pictures 2 to 4)', async () => {
		data.set(detail());
		// Refund the way they paid, the wallet or a bank transfer: "Give back" opens on that way.
		for (const [choice, way] of [
			['refund_own', 'own'],
			['wallet', 'wallet'],
			['bank_transfer', 'bank_transfer'],
		] as const) {
			const { page, notifier, instance } = render({ popups: [choice, true] });
			await page.openInvoice({ id: 'sn_1' } as never);
			expect(instance.start).toHaveBeenLastCalledWith(expect.anything(), way);
			expect(notifier.showSuccess).toHaveBeenLastCalledWith('gb_done');
		}
		// The invoice pop-up closed: nothing is made, nothing more opens.
		const shut = render({ popups: [new Error('closed')] });
		await shut.page.openInvoice({ id: 'sn_1' } as never);
		expect([shut.notifier.showSuccess.mock.calls.length, shut.modals.open.mock.calls.length]).toEqual([0, 1]);
		// Closed without giving it back: the invoice is still made, the money stays held.
		const kept = render({ popups: ['wallet', new Error('closed')] });
		await kept.page.openInvoice({ id: 'sn_1' } as never);
		expect(kept.notifier.showSuccess).toHaveBeenLastCalledWith('mi_made');
		// A different item: Create order for the same buyer, with the held money (picture 4).
		const other = render({ popups: ['different_item'] });
		const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
		await other.page.openInvoice({ id: 'sn_1' } as never);
		expect(navigate).toHaveBeenCalledWith(['/order/create'], { queryParams: { heldFrom: 'ord_1' } });
		// The Held card gave money back: the page reads the order again.
		await other.page.moneyChanged(true);
		expect(other.notifier.showSuccess).toHaveBeenLastCalledWith('gb_done');
		// The order went away meanwhile: nothing more opens.
		const gone = render({ popups: ['wallet'] });
		gone.instance.start.mockImplementationOnce(async () => void data.set(undefined));
		await gone.page.openInvoice({ id: 'sn_1' } as never);
		expect(gone.modals.open).toHaveBeenCalledTimes(1);
	});

	it('Record payment shows its From abroad tab only while export is on (decision 7)', async () => {
		data.set({ ...detail(), exportOn: true });
		const on = render({ popups: [null] });
		await on.page.recordPayment();
		expect(on.instance.start).toHaveBeenLastCalledWith(expect.anything(), true);
		data.set(detail());
		const off = render({ popups: [null] });
		await off.page.recordPayment();
		expect(off.instance.start).toHaveBeenLastCalledWith(expect.anything(), false);
	});

	it('after Cancel and refund says in amber what was refused, even when the popup is closed by its × (B7-RF3)', async () => {
		data.set(detail());
		const answer = [
			{
				id: 'rf_17',
				number: 'RF/26-27/000017',
				paymentId: 'pay_gc',
				how: 'gift_card',
				status: 'refunded',
				refusal: null,
				amountINR: 1_750,
				markupINR: 0,
				receiptNumber: 'RC/26-27/000081',
			},
			{
				id: 'rf_18',
				number: 'RF/26-27/000018',
				paymentId: 'pay_on',
				how: 'gateway',
				status: 'failed',
				refusal: 'Invalid reference number',
				amountINR: 3_250,
				markupINR: 0,
				receiptNumber: 'RC/26-27/000082',
			},
		];
		const toast = [
			'rf_res_went_gift_card(₹1,750) rf_toast_refused_line(₹3,250|Invalid reference number)',
			{
				title: 'rf_toast_refused_one(1)',
				fix: { label: 'rf_res_open(RF/26-27/000018)', link: '/accounts/refund-vouchers/rf_18' },
			},
		];
		const closed = render({ popups: [answer] });
		await closed.page.updateStatus();
		expect(closed.notifier.showWarning).toHaveBeenCalledWith(...toast);
		expect(closed.notifier.showSuccess).not.toHaveBeenCalled();
		expect(h.invalidate).toHaveBeenCalled();
		const crossed = render({ popups: [new Error('dismissed')] });
		crossed.instance.answer.mockReturnValue(answer);
		await crossed.page.updateStatus();
		expect(crossed.notifier.showWarning).toHaveBeenCalledWith(...toast);
		// Every refund went through: "Status updated", as before.
		const through = render({ popups: [[answer[0]]] });
		await through.page.updateStatus();
		expect(through.notifier.showSuccess).toHaveBeenCalledWith('ord_status_saved');
		expect(through.notifier.showWarning).not.toHaveBeenCalled();
	});

	it('status, comment, payment, request and invoice address popups: closed changes nothing, an answer refreshes', async () => {
		data.set(detail());
		const closed = render({ popups: [new Error('closed')] });
		await closed.page.updateStatus();
		await closed.page.openInvoice({ id: 'sn_1' } as never);
		await closed.page.recordPayment();
		await closed.page.requestPayment();
		await closed.page.addInvoiceAddress();
		expect(closed.notifier.showSuccess).not.toHaveBeenCalled();
		const { page, notifier, gateway, modals } = render({ popups: ['hold', true] });
		// Order to Invoice brief, picture 2: "Make the tax invoice" opens its pop-up with the order and the note.
		await page.openInvoice({ id: 'sn_1' } as never);
		expect(notifier.showSuccess).toHaveBeenLastCalledWith('mi_made');
		await page.updateStatus();
		await page.recordPayment();
		// Wallet brief V3.3: Record payment opens at the large size.
		expect(modals.open).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ size: 'lg' }));
		await page.requestPayment(request());
		await page.addInvoiceAddress();
		h.reason = null;
		await page.addComment();
		h.reason = 'Called';
		await page.addComment();
		expect(gateway.comment).toHaveBeenCalledWith('ord_1', { comment: 'Called', revision: 4 });
		expect(notifier.showSuccess.mock.calls.map(([key]) => key)).toEqual([
			'mi_made',
			'ord_status_saved',
			'ord_payment_saved',
			'ord_request_sent_toast',
			'ord_invoice_address_saved',
			'ord_comment_saved',
		]);
	});

	it('ship on or after: saved as it is picked or cleared, and back to the order’s own day when refused', async () => {
		const set = {
			kind: 'shipOnOrAfter',
			at: '2026-05-08T05:00:00.000Z',
			by: 'adm_1',
			to: '2026-05-12',
			messages: [],
		};
		const planned = detail(
			{
				shipOnOrAfter: '2026-05-12',
				history: [set, { kind: 'comment', at: '2026-05-08T05:01:00.000Z', messages: [] }],
			},
			{ shipAfter: { day: '2026-05-12', ahead: true }, staff: { adm_1: 'Moulik Patra' } },
		);
		const { page, gateway, notifier } = render({ permissions: ['order.edit'] });
		expect([page.shipDay(), page.shipAfterNote(), page.mayPlan()]).toEqual(['', null, true]);
		data.set(planned);
		expect([page.shipDay(), page.shipAfterNote()]).toEqual(['2026-05-12', { name: 'Moulik', date: '8 May 2026' }]);
		await page.shipOnOrAfter(planned.order, '2026-05-20');
		await page.shipOnOrAfter(planned.order, '');
		expect(gateway.setShipOnOrAfter.mock.calls).toEqual([
			['ord_1', { day: '2026-05-20', revision: 4 }],
			['ord_1', { day: null, revision: 4 }],
		]);
		expect(notifier.showSuccess.mock.calls).toEqual([['ord_ship_after_saved'], ['ord_ship_after_cleared']]);
		// Refused: the box goes back to the day the order has, whether it has one or not.
		gateway.setShipOnOrAfter.mockReturnValue(throwError(() => new Error('refused')));
		for (const [order, day] of [
			[planned.order, '2026-05-12'],
			[detail().order, ''],
		] as const) {
			page.shipDay.set('2026-05-20');
			await page.shipOnOrAfter(order, '2026-05-20');
			expect([page.shipDay(), page.busy()]).toEqual([day, null]);
		}
		expect(notifier.showError).toHaveBeenCalledTimes(2);
		// The day has come, or the row that says who set it isn't there: no note.
		data.set(detail({ history: [set] }, { shipAfter: { day: '2026-05-12', ahead: false } }));
		expect(page.shipAfterNote()).toBeNull();
		data.set(detail({}, { shipAfter: { day: '2026-05-12', ahead: true } }));
		expect(page.shipAfterNote()).toBeNull();
		expect(render().page.mayPlan()).toBe(false);
	});

	it('the history says the day to ship on or after, and that it was cleared', () => {
		data.set(detail());
		const { page } = render();
		const line = (to: string | null) =>
			page.historyLine({ kind: 'shipOnOrAfter', at: '2026-05-08T05:00:00.000Z', to, messages: [] } as never);
		expect(line('2026-05-12')).toMatchObject({ lead: 'ord_ship_after', text: '12 May 2026' });
		expect(line(null)).toMatchObject({ lead: 'ord_ship_after', text: 'ord_hist_ship_after_cleared' });
	});

	it('opens the rupee order "Switch to ₹" made, whether or not its payment request was sent', async () => {
		data.set(detail({ currency: 'GBP' }));
		for (const [answer, words] of [
			[{ id: 'req_2' }, 'ord_request_sent_toast'],
			[new Error('closed'), 'ord_rupees_made_toast'],
		] as const) {
			const { page, notifier, instance } = render({ popups: [answer] });
			const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
			instance.remade.mockReturnValue({ from: 'ST-1', order: { id: 'ord_2' } });
			await page.requestPayment();
			expect(navigate).toHaveBeenCalledWith(['/order/details', 'ord_2']);
			expect(notifier.showSuccess.mock.calls).toEqual([[words]]);
		}
	});

	it('ticks a piece, prints the pack list and a receipt, marks packed, and says why one failed', async () => {
		vi.useFakeTimers();
		data.set(detail());
		const { page, gateway, notifier } = render();
		const open = vi.spyOn(window, 'open').mockReturnValue(null);
		await page.tick(line({ lineId: null as never }), true);
		expect(gateway.packTick).not.toHaveBeenCalled();
		await page.tick(line(), true);
		expect(gateway.packTick).toHaveBeenCalledWith('ord_1', { lineId: 'l1', ticked: true, revision: 4 });
		await page.printPackList();
		await page.printReceipt('pay_1');
		// Wallet brief v5: a payment back's receipt opens the same way.
		await page.onDisputeAction({ kind: 'printReceipt', dispute: { id: 'pdp_1' } as never, index: 1 });
		await page.onDisputeAction({ kind: 'printReceipt', dispute: { id: 'pdp_2' } as never });
		expect(gateway.disputeReceiptPdf.mock.calls).toEqual([
			['pdp_1', 1],
			['pdp_2', 0],
		]);
		expect(open).toHaveBeenCalledTimes(4);
		vi.advanceTimersByTime(60_000);
		expect(urls['revokeObjectURL']).toHaveBeenCalledTimes(4);
		await page.markPacked();
		expect(notifier.showSuccess).toHaveBeenCalledWith('ord_status_saved');
		gateway.changeStatus.mockReturnValueOnce(
			throwError(() => ({
				error: { issues: [{ code: 'x', message: 'invoice_problem:hsn_missing:ST-1' }] },
			})) as never,
		);
		await page.markPacked();
		expect(notifier.showError).toHaveBeenCalledWith(
			'ST-1 has no HSN code. Add it in Products before its tax invoice is made.',
		);
		gateway.changeStatus.mockReturnValueOnce(
			throwError(() => ({ error: { issues: [{ code: 'x', message: 'Not now' }] } })) as never,
		);
		await page.markPacked();
		expect(notifier.showError).toHaveBeenLastCalledWith('Not now');
		expect(page.busy()).toBeNull();
	});

	it('removes a held line after asking, with or without a reason, and keeps it on a no', async () => {
		data.set(detail({ balance: { goodsINR: 3000, shippingINR: 100, couponINR: 0, paidINR: 500 } }));
		const { page, gateway } = render();
		await page.removeLine(line({ lineId: null as never }));
		h.comment = null;
		await page.removeLine(line({ quantity: 2 }));
		expect(gateway.removeOpenLine).not.toHaveBeenCalled();
		h.comment = { comment: '' };
		await page.removeLine(line());
		expect(gateway.removeOpenLine).toHaveBeenLastCalledWith('ord_1', { lineId: 'l1', reason: null, revision: 4 });
		h.comment = { comment: 'Wrong size' };
		data.set(detail());
		await page.removeLine(line({ quantity: 3 }));
		expect(gateway.removeOpenLine).toHaveBeenLastCalledWith('ord_1', {
			lineId: 'l1',
			reason: 'Wrong size',
			revision: 4,
		});
	});

	it('closes an open order and goes on to the request only when money is due and the order reloads', async () => {
		data.set(detail({ lines: [line({ held: true })] }));
		const closed = render({ popups: [new Error('closed')] });
		await closed.page.closeOrder();
		expect(h.refetch).not.toHaveBeenCalled();
		const later = render({ popups: [{ then: 'recordLater', dueINR: 900 }] });
		await later.page.closeOrder();
		expect(h.refetch).not.toHaveBeenCalled();
		const none = render({ popups: [{ then: 'requestOnline', dueINR: 0 }] });
		await none.page.closeOrder();
		expect(h.refetch).not.toHaveBeenCalled();
		h.refetch.mockResolvedValueOnce({ data: undefined });
		const gone = render({ popups: [{ then: 'requestOnline', dueINR: 900 }] });
		await gone.page.closeOrder();
		expect(gone.modals.open).toHaveBeenCalledTimes(1);
		h.refetch.mockResolvedValueOnce({ data: detail() });
		const { page, modals, instance } = render({ popups: [{ then: 'requestOnline', dueINR: 900 }, null] });
		await page.closeOrder();
		expect(modals.open).toHaveBeenCalledTimes(2);
		expect(instance.start).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'ord_1' }), null, 1);
	});

	it('marks a payment received after asking for the reference and the day it came, and not on a no', async () => {
		data.set(detail());
		const { page, gateway, notifier } = render();
		h.reason = null;
		await page.markReceived({ id: 'pay_1', amountINR: 900 } as never);
		expect(gateway.markReceived).not.toHaveBeenCalled();
		h.reason = 'UTR123';
		h.day = '2026-12-16';
		await page.markReceived({ id: 'pay_1', amountINR: 900 } as never);
		expect(gateway.markReceived).toHaveBeenCalledWith(
			'ord_1',
			'pay_1',
			expect.objectContaining({ reference: 'UTR123', receivedOn: '2026-12-16' }),
		);
		// The limits are this order's: never before it, never after today.
		expect(h.dayAsked).toMatchObject({ field: 'payment.receivedOn', record: 'ord_1' });
		expect(notifier.showSuccess).toHaveBeenCalledWith('ord_payment_saved');
	});

	it('checks a request: paid with or without a reference, recorded without detail, or not paid', async () => {
		data.set(detail());
		const { page, gateway, notifier } = render();
		gateway.checkRequest.mockReturnValueOnce(
			of({ recorded: true, payment: { amountINR: 900, reference: null } }) as never,
		);
		await page.checkRequest(request());
		// No email went with it, so the toast does not say that the customer was emailed.
		expect(notifier.showSuccess).toHaveBeenLastCalledWith('ord_request_paid_toast');
		const placed = (went: string) =>
			detail({
				history: [
					{ kind: 'payment', to: null, messages: [] },
					{
						kind: 'status',
						to: 'placed',
						messages: [{ channel: 'email', template: 'order_confirmed', went }],
					},
				],
			});
		const paid = async (went: string) => {
			data.set(placed(went));
			gateway.checkRequest.mockReturnValueOnce(
				of({ recorded: true, payment: { amountINR: 900, reference: null } }) as never,
			);
			await page.checkRequest(request());
		};
		await paid('sent');
		expect(notifier.showSuccess).toHaveBeenLastCalledWith(
			'ord_request_paid_detail_toast(₹900|ord_req_gateway_ccavenue|—)',
		);
		await paid('waiting');
		expect(notifier.showSuccess).toHaveBeenLastCalledWith('ord_request_paid_toast · email: cofr_state_waiting');
		await paid('failed');
		expect(notifier.showWarning).toHaveBeenLastCalledWith('ord_request_paid_toast · email: ord_request_failed');
		gateway.checkRequest.mockReturnValueOnce(of({ recorded: true, payment: null }) as never);
		await page.checkRequest(request());
		expect(notifier.showSuccess).toHaveBeenLastCalledWith('ord_request_paid_toast');
		await page.checkRequest(request());
		expect(notifier.showSuccess).toHaveBeenLastCalledWith('ord_request_not_paid');
	});

	it('sends a message and says what happened to it', async () => {
		data.set(detail());
		const { page, notifier } = render({
			popups: [new Error('closed'), { status: 'delivered' }, { status: 'queued' }, { status: 'blocked' }],
		});
		await page.sendMessage(request(), 'sms');
		expect(notifier.showSuccess).not.toHaveBeenCalled();
		await page.sendMessage(request(), 'sms');
		expect(notifier.showSuccess).toHaveBeenLastCalledWith('ord_send_result_sent');
		await page.sendMessage(request(), 'email');
		expect(notifier.showSuccess).toHaveBeenLastCalledWith('ord_send_result_queued');
		await page.sendMessage(request(), 'email');
		expect(notifier.showError).toHaveBeenLastCalledWith('ord_send_result_not_sent(ord_send_why_blocked)');
	});

	it('cancels a request, copies a link, and says when copying failed', async () => {
		data.set(detail());
		const { page, gateway, notifier } = render();
		await page.cancelRequest(request());
		expect(gateway.cancelRequest).toHaveBeenCalledWith('ord_1', 'req_1');
		await page.copy(null);
		const writeText = vi.fn(async () => undefined);
		Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
		await page.copy('https://pay.test/x');
		expect(notifier.showSuccess).toHaveBeenLastCalledWith('ord_link_copied');
		writeText.mockRejectedValueOnce(new Error('denied'));
		await page.copy('https://pay.test/x');
		expect(notifier.showError).toHaveBeenCalledWith('ord_copy_failed');
	});

	it('raises an e-invoice at once, or opens the by-hand popup naming the right tax invoice', async () => {
		data.set(detail());
		const { page, gateway, instance, notifier } = render({ popups: [true, new Error('closed'), true] });
		await page.eDocument('eInvoice');
		expect(notifier.showSuccess).toHaveBeenLastCalledWith('ord_edoc_saved');
		// The server names the invoice the details are recorded against; the page picks none itself.
		for (const [invoice, number] of [
			[{ id: 'inv_1', number: 'TI/1' }, 'TI/1'],
			[null, null],
			[{ id: 'inv_2', number: 'TI/2' }, 'TI/2'],
		] as const) {
			gateway.raiseEWayBill.mockReturnValueOnce(of({ outcome: 'notConnected', invoice }));
			await page.eDocument('eWayBill');
			expect(instance.start).toHaveBeenLastCalledWith(expect.anything(), 'eWayBill', number, null);
		}
		expect(notifier.showSuccess).toHaveBeenLastCalledWith('ord_edoc_saved');
	});

	it('hands the by-hand popup the reason a connection there is was not used (AE7)', async () => {
		data.set(detail());
		const { page, gateway, instance } = render({ popups: [new Error('closed'), new Error('closed')] });
		const box = Object.assign(instance, { why: { set: vi.fn() } });
		await page.eDocument('eWayBill');
		expect(box.why.set).not.toHaveBeenCalled();
		gateway.raiseEWayBill.mockReturnValueOnce(of({ outcome: 'notConnected', why: 'part_b_needed', invoice: null }));
		await page.eDocument('eWayBill');
		expect(box.start).toHaveBeenLastCalledWith(expect.anything(), 'eWayBill', null, null);
		expect(box.why.set.mock.calls).toEqual([['part_b_needed']]);
	});
});

describe('the order page: split shipments (OD11, brief approved 28 Nov)', () => {
	const ship = (id: string, over: Record<string, unknown> = {}) => ({
		id,
		number: `ST-1/${id.toUpperCase()}`,
		status: 'shipped',
		deliveredOn: null,
		...over,
	});
	const split = (status = 'shipped') =>
		detail(
			{
				status,
				lines: [
					line({ lineId: 'a', quantity: 2, title: { en: 'Banarasi' } }),
					line({ lineId: 'b', quantity: 1, title: {}, sku: 'GEO-1' } as never),
					line({ lineId: 'c', quantity: 2, title: { en: 'Tant' } }),
					line({ lineId: 'set', role: 'bundle' }),
					line({ lineId: undefined } as never),
				],
			},
			{
				shipments: [ship('p1'), ship('p2', { status: 'delivered', deliveredOn: '2026-11-22' }), ship('p3')],
				parcels: {
					leftByLine: { a: 0, b: 0, c: 2 },
					piecesByShipment: {
						p1: [{ lineId: 'a', quantity: 1 }],
						p2: [
							{ lineId: 'a', quantity: 1 },
							{ lineId: 'b', quantity: 1 },
						],
					},
					itemsByShipment: { p1: 1, p2: 2 },
				},
			},
		);

	it('opens the popup to send another parcel, update one or cancel pieces, and refreshes on an answer', async () => {
		data.set(undefined);
		const empty = render({ popups: [true] });
		await empty.page.parcelPopup(null);
		await empty.page.cancelPiecesPopup();
		expect(empty.modals.open).not.toHaveBeenCalled();
		data.set(detail());
		const { page, instance, notifier } = render({ popups: [true] });
		await page.parcelPopup(null);
		expect(instance.startParcel).toHaveBeenCalled();
		const parcel = { id: 'shp_1', number: 'P1', status: null, deliveredOn: null } as never;
		await page.parcelPopup(parcel);
		expect(instance.startUpdateParcel).toHaveBeenCalledWith(expect.anything(), parcel);
		expect(notifier.showSuccess).toHaveBeenCalledWith('ord_status_saved');
		await page.cancelPiecesPopup();
		expect(instance.startCancelPieces).toHaveBeenCalled();
		expect(notifier.showSuccess).toHaveBeenLastCalledWith('ord_pieces_cancelled');
		const closed = render({ popups: [new Error('closed')] });
		await closed.page.parcelPopup(null);
		await closed.page.cancelPiecesPopup();
		expect(closed.notifier.showSuccess).not.toHaveBeenCalled();
	});

	it('reads each parcel’s status, older parcels from their delivery day', () => {
		data.set(detail());
		const { page } = render();
		expect(
			[
				{ status: 'out_for_delivery', deliveredOn: null },
				{ status: null, deliveredOn: '2026-11-27' },
				{ status: null, deliveredOn: null },
			].map((parcel) => page.parcelStatus(parcel as never)),
		).toEqual(['out_for_delivery', 'delivered', 'shipped']);
	});

	it('says where each line’s pieces are, parcel by parcel (A8)', () => {
		data.set(split());
		const { page } = render();
		const [a, b, c, set, loose] = page.detail()?.order.lines ?? [];
		expect(page.lineChips(a as OrderLine)).toEqual([
			{
				pill: 'completed',
				key: 'ord_line_in_parcel_count',
				params: { count: 1, status: 'ord_status_shipped', parcel: 'P1' },
			},
			{
				pill: 'delivered',
				key: 'ord_line_in_parcel_count',
				params: { count: 1, status: 'ord_status_delivered', parcel: 'P2' },
			},
		]);
		expect(page.lineChips(b as OrderLine)).toEqual([
			{
				pill: 'delivered',
				key: 'ord_line_in_parcel',
				params: { count: 1, status: 'ord_status_delivered', parcel: 'P2' },
			},
		]);
		expect(page.lineChips(c as OrderLine)).toEqual([
			{ pill: 'pending', key: 'ord_line_waiting', params: { count: 2 } },
		]);
		expect([page.lineChips(set as OrderLine), page.lineChips(loose as OrderLine)]).toEqual([null, null]);
		const partly = {
			...split().parcels,
			leftByLine: { a: 1 },
			piecesByShipment: { p1: [{ lineId: 'a', quantity: 1 }] },
		};
		data.set(detail(split().order as never, { shipments: [ship('p1')], parcels: partly }));
		expect(page.lineChips(a as OrderLine)?.map((chip) => chip.key)).toEqual([
			'ord_line_in_parcel_count',
			'ord_line_waiting_count',
		]);
		expect(page.lineChips(b as OrderLine)).toEqual([]);
		data.set(detail(split().order as never, { shipments: [], parcels: partly }));
		expect(page.lineChips(a as OrderLine)).toBeNull();
		data.set(detail(split().order as never, { shipments: [ship('p1')] }));
		expect(page.lineChips(a as OrderLine)).toBeNull();
	});

	it('lists each parcel’s pieces and what is still to send (A8)', () => {
		data.set(split());
		const { page } = render();
		expect(page.parcelPieces(ship('p1') as never)).toBe('ord_parcel_items_one(1|1 × Banarasi)');
		expect(page.parcelPieces(ship('p2') as never)).toBe('ord_parcel_items(2|1 × Banarasi, 1 × GEO-1)');
		expect(page.parcelPieces(ship('p9') as never)).toBe('ord_parcel_items(0|)');
		expect(page.waitingPieces()).toBe('2 × Tant');
		expect(page.canCancelWaiting()).toBe(true);
		data.set(detail({}, { parcels: { leftByLine: { zz: 1 } } }));
		expect([page.waitingPieces(), page.canCancelWaiting()]).toEqual(['1 × zz', false]);
		data.set(detail());
		expect([page.waitingPieces(), page.parcelPieces(ship('p1') as never)]).toEqual([null, 'ord_parcel_items(0|)']);
		data.set(split('out_for_delivery'));
		expect(page.canCancelWaiting()).toBe(true);
		data.set(split('delivered'));
		expect(page.canCancelWaiting()).toBe(false);
		data.set(undefined);
		expect([page.canCancelWaiting(), page.waitingPieces()]).toEqual([false, null]);
	});

	it('says where each parcel left from, once they left from more than one place (picture 9)', () => {
		const from = (fromByShipment?: Record<string, string[]>) => {
			data.set(detail({}, { shipments: [ship('p1'), ship('p2')], parcels: { fromByShipment } }));
			const { page } = render();
			return [page.fromColumn(), page.parcelFrom(ship('p1') as never), page.parcelFrom(ship('p2') as never)];
		};
		expect(from()).toEqual([false, null, null]);
		expect(from({ p1: ['Barasat warehouse'], p2: ['Madhyamgram shop'] })).toEqual([
			true,
			'Barasat warehouse',
			'Madhyamgram shop',
		]);
		// A parcel with a piece of each place names both; one whose place isn't known has no name.
		expect(from({ p1: ['Barasat warehouse', 'Madhyamgram shop'] })).toEqual([
			true,
			'Barasat warehouse, Madhyamgram shop',
			null,
		]);
		data.set(detail());
		expect(render().page.fromColumn()).toBe(false);
	});

	it('hands Start a return the received rupee payments and whether a wallet can take them (owner, 7 Dec 2026)', () => {
		const pay = (patch: Record<string, unknown>) => ({
			method: 'upi',
			state: 'received',
			amountINR: 100,
			gateway: null,
			reference: 'UTR1',
			receiptNumber: 'RC/1',
			...patch,
		});
		data.set(
			detail({ buyer: { kind: 'person', customerId: 'cus_1', businessId: null } } as never, {
				payments: [
					pay({}),
					pay({ state: 'failed' }),
					pay({ amountINR: 0 }),
					pay({ method: 'wallet' }),
					pay({ method: 'gateway', gateway: { id: 'paypal', reference: 'CAP-1' } }),
				],
			}),
		);
		const { page } = render();
		expect([page.rupeePaidFrom(), page.walletAskable(), page.giftCardPaid()]).toEqual([
			[{ method: 'upi', gateway: null, reference: 'UTR1' }],
			true,
			false,
		]);
		data.set(detail({ buyer: { kind: 'business', customerId: 'cus_1', businessId: null } } as never));
		expect([page.rupeePaidFrom(), page.walletAskable()]).toEqual([[], false]);
		data.set(undefined);
		expect([page.rupeePaidFrom(), page.walletAskable(), page.giftCardPaid(), page.receivedPayments()]).toEqual([
			[],
			false,
			false,
			[],
		]);
		// Brief "Gift cards" A3: a gift card's share goes back to its cards, never a rupee choice.
		data.set(
			detail({} as never, {
				payments: [
					pay({ method: 'giftCard', reference: 'BCX4' }),
					pay({ method: 'giftCard', state: 'failed' }),
				],
			}),
		);
		expect([page.rupeePaidFrom(), page.giftCardPaid()]).toEqual([[], true]);
		// Start a return's table takes the received payments only.
		expect(page.receivedPayments().map((p) => p.method)).toEqual(['giftCard']);
		data.set(detail({} as never, { payments: [pay({ method: 'giftCard', amountINR: 0 })] }));
		expect(page.giftCardPaid()).toBe(false);
	});

	it('words a parcel in the history: left, moved on, corrected, split charge, from the courier', () => {
		data.set(detail());
		const { page } = render();
		const entry = (detail: Record<string, unknown>) =>
			page.historyLine({ at: 'x', by: null, byName: null, messages: [], kind: 'shipment', detail } as never);
		expect(entry({ parcel: 'P2', courier: 'DTDC', tracking: 'D1', items: 3 })).toMatchObject({
			lead: 'P2',
			text: 'ord_status_shipped · DTDC D1 · ord_hist_parcel_items(3)',
		});
		expect(entry({ parcel: 'P1', items: 1 }).text).toBe('ord_status_shipped · ord_hist_parcel_items_one(1)');
		expect(entry({ parcel: 'P1', extraDeliveryINR: 150 }).text).toBe(
			'ord_status_shipped · ord_hist_parcel_extra(₹150)',
		);
		expect(entry({ parcel: 'P1', to: 'delivered', source: 'courier' }).text).toBe(
			'ord_status_delivered · ord_hist_parcel_by_courier',
		);
		expect(entry({ parcel: 'P1', to: null, corrected: true, courier: 'Delhivery', tracking: 'DL9' }).text).toBe(
			'ord_hist_parcel_corrected · Delhivery DL9',
		);
		const shippedRow = (detail: Record<string, unknown>) =>
			page.historyLine({
				at: 'x',
				by: null,
				byName: null,
				messages: [],
				kind: 'status',
				to: 'shipped',
				detail,
			} as never).text;
		expect(shippedRow({ parcel: 'ST-1/P1', courier: 'DTDC', tracking: 'D1', items: 2 })).toBe(
			'ST-1/P1 · DTDC D1 · ord_hist_parcel_items(2)',
		);
		expect(shippedRow({ parcel: 'ST-1/P1', items: 1 })).toBe('ST-1/P1 · ord_hist_parcel_items_one(1)');
		expect(shippedRow({ parcel: 'ST-1/P1' })).toBe('ST-1/P1');
		expect(entry({ parcel: 'P1', to: 'delivered', corrected: true }).text).toBe(
			'ord_status_delivered · ord_hist_parcel_corrected',
		);
	});

	it('words an e-way bill’s vehicle change, extension and cancel (EW7), and reads the order again after one', async () => {
		data.set(detail({}));
		const { page } = render();
		const line = (detail: Record<string, unknown>) =>
			page.historyLine({ at: 'x', by: null, byName: null, messages: [], kind: 'eDocument', detail } as never);
		expect(
			line({
				kind: 'eWayBill',
				action: 'partB',
				number: '331001234567',
				vehicle: 'WB02AK4410',
				place: 'Kharagpur',
				reason: 'breakdown',
				byHand: true,
			}),
		).toMatchObject({
			lead: 'ord_hist_ewb_partB',
			text: '331001234567 · WB02AK4410 · ord_hist_ewb_at(Kharagpur) · ewb_partb_reason_breakdown · ord_hist_ewb_by_hand',
		});
		expect(
			line({
				kind: 'eWayBill',
				action: 'extend',
				number: '331001234567',
				validUntil: '2026-12-05T18:29:00.000Z',
				reason: 'accident',
				byHand: false,
			}).text,
		).toMatch(/^331001234567 · ord_hist_ewb_until\(.+\) · ewb_extend_reason_accident$/);
		expect(
			line({
				kind: 'eWayBill',
				action: 'extend',
				number: '331001234567',
				validUntil: null,
				remainingKm: 205,
				reason: 'other',
			}).text,
		).toContain('ord_hist_ewb_km_left(205)');
		expect(
			line({ kind: 'eWayBill', action: 'cancel', number: '331001234567', reason: 'dataEntryMistake' }).text,
		).toBe('331001234567 · ewb_cancel_reason_dataEntryMistake');
		const client = (page as unknown as { queryClient: { invalidateQueries: (q: unknown) => Promise<void> } })
			.queryClient;
		const invalidate = vi.spyOn(client, 'invalidateQueries').mockResolvedValue();
		await page.ewbChanged();
		expect(invalidate).toHaveBeenCalledTimes(1);
	});
});

describe('an e-invoice or e-way bill the portal refused', () => {
	const invoice = { id: 'inv_1', number: 'TI/26-27/000041' };

	it('says why in the portal’s own words, and still opens the by-hand pop-up with the reason in it', async () => {
		data.set(detail());
		const { page, gateway, instance, notifier } = render({ popups: [new Error('closed')] });
		const why = 'edoc_problem_refused(2150: Duplicate IRN)';
		gateway.raiseEInvoice.mockReturnValueOnce(
			of({ outcome: 'refused', message: '2150: Duplicate IRN', invoice }) as never,
		);
		await page.eDocument('eInvoice');
		expect(notifier.showError.mock.calls).toEqual([[why]]);
		expect(instance.start).toHaveBeenLastCalledWith(expect.anything(), 'eInvoice', 'TI/26-27/000041', why);
		expect(notifier.showSuccess).not.toHaveBeenCalled();
		// An order whose tax invoice could not be named (OS-11: the server says which, the page picks none).
		gateway.raiseEWayBill.mockReturnValueOnce(of({ outcome: 'refused', message: '312: Bad PIN' }) as never);
		await page.eDocument('eWayBill');
		expect(instance.start).toHaveBeenLastCalledWith(
			expect.anything(),
			'eWayBill',
			null,
			'ewb_problem_refused(312: Bad PIN)',
		);
		expect(page.busy()).toBeNull();
	});

	it('names in words what our own check found before anything was sent', async () => {
		data.set(detail());
		const { page, gateway, notifier } = render({ popups: [new Error('closed')] });
		gateway.raiseEInvoice.mockReturnValueOnce(
			of({ outcome: 'refused', message: 'einvoice_buyer_needs_gstin, doc_date_too_old', invoice }) as never,
		);
		await page.eDocument('eInvoice');
		expect(notifier.showError).toHaveBeenCalledWith(
			'edoc_not_sent(edoc_check_einvoice_buyer_needs_gstin edoc_check_doc_date_too_old)',
		);
	});
});

describe('a payment that bounced', () => {
	it('asks from the day it was received, else the day in India it was recorded, and reads the order again', async () => {
		const { page, instance, gateway, notifier } = render({ popups: [true, true, new Error('closed')] });
		const payment = (over: Record<string, unknown> = {}) =>
			({
				id: 'pay_1',
				amountINR: 500,
				receivedOn: null,
				recordedAt: '2027-03-31T20:00:00.000Z',
				...over,
			}) as never;
		await page.paymentBounced(payment());
		expect(instance.start).not.toHaveBeenCalled();
		data.set(detail());
		// Recorded at 01:30 on 1 April in India, still 31 March in UTC.
		await page.paymentBounced(payment());
		const asked = (instance.start.mock.lastCall as unknown[])[0] as { act: (write: unknown) => Promise<unknown> };
		expect(asked).toMatchObject({ what: '₹500', receivedOn: '2027-04-01', chargeLedgers: [] });
		await asked.act({ returnedOn: '2027-04-03' });
		expect(gateway.paymentBounced).toHaveBeenCalledWith('ord_1', 'pay_1', { returnedOn: '2027-04-03' });
		expect(notifier.showSuccess).toHaveBeenCalledWith('bounced_done');
		await page.paymentBounced(payment({ receivedOn: '2027-03-30' }));
		expect((instance.start.mock.lastCall as unknown[])[0]).toMatchObject({ receivedOn: '2027-03-30' });
	});
});
