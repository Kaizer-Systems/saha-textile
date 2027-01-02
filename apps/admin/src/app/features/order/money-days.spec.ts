// The calendar's own words are marked for $localize, which the app loads in main.ts.
import '@angular/localize/init';
import { ApplicationRef, CUSTOM_ELEMENTS_SCHEMA, signal, type Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { TranslocoService, TranslocoTestingModule } from '@jsverse/transloco';
import { NgbActiveModal, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { firstValueFrom, map, of, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { PaymentMethodsGateway } from '@core/accounts/payment-methods.gateway';
import { RefundVouchersGateway } from '@core/accounts/refund-vouchers.gateway';
import { ReturnsGateway } from '@core/accounts/returns.gateway';
import { TdsGateway } from '@core/accounts/tds.gateway';
import { BusinessesGateway } from '@core/business/businesses.gateway';
import { DateRulesGateway } from '@core/date-rules/date-rules.gateway';
import { EDocsGateway } from '@core/edocs/edocs.gateway';
import { setDateLanguage } from '@core/i18n/date-language';
import { LocationsGateway } from '@core/locations/locations.gateway';
import { OrderDraftStore } from '@core/orders/order-draft.store';
import { OrdersGateway } from '@core/orders/orders.gateway';
import { AuthStore } from '@core/state/auth.store';
import { TransfersGateway } from '@core/transfers/transfers.gateway';
import { NotificationService } from '@data-access/services/notification.service';
import { RefundUndoPopup } from '@features/accounts/refund-undo-popup';
import { BusinessReceiptPopup } from '@features/business/business-receipt-popup';
import { ReasonPopup } from '@features/purchasing/shared/reason-popup';
import { ClaimPaidPopup } from '@features/transfers/claim-paid-popup';
import { RequestPopup } from '@features/transfers/request-popup';
import { RequestReviewPopup } from '@features/transfers/request-review-popup';
import { EWayBillActionsView } from '@shared/ui/ewb-actions/ewb-actions';
import { PostalAddressForm } from '@shared/ui/postal-address-form/postal-address-form';

import { OrderCheckout } from './checkout/order-checkout';
import { OrderDisputePopup } from './details/order-dispute-popup';
import { OrderEDocPopup } from './details/order-edoc-popup';
import { OrderPaymentPopup } from './details/order-payment-popup';
import { OrderPaypalRefundPopup } from './details/order-paypal-refund-popup';
import { OrderStatusPopup } from './details/order-status-popup';
import bn from '../../../../public/assets/i18n/bn.json';
import en from '../../../../public/assets/i18n/en.json';

import type { DateBoundsQuery, DateBoundsView, DateFieldId } from '@saha-textile/contracts';

/**
 * The day in every form of an order, a customer or a transfer that asks for one (money, a parcel's own days, the
 * government's papers), drawn as the page draws it (date rules, Q7; ruling 30): picked from the calendar; the page's HTML
 * changed by hand; a computer whose clock is a day ahead; a tab left open over midnight in India; and the API's refusal,
 * said in words. It is 10 November 2026 in India.
 */
const [TODAY, NEXT, YEAR_ON, PICKED] = ['2026-11-10', '2026-11-11', '2027-11-09', '2026-11-06'];
/** 11:50 at night in India on the 10th. */
const LATE = new Date('2026-11-10T18:20:00.000Z');

/** What the API's clock says; the computer's is the fake timers'. */
let today = TODAY;
let asked: DateBoundsQuery[] = [];
const limits = (query: DateBoundsQuery): DateBoundsView =>
	({
		field: query.field,
		meaning: 'event',
		grain: 'day',
		// An e-way bill may end after today.
		...(query.field === 'eWayBill.validUntil'
			? { first: null, last: null }
			: {
					first: { on: '2026-11-04', why: 'before_event', event: 'order' },
					last: { on: today, why: 'after_today' },
				}),
		shut: [],
		posts: [],
		asOf: today === TODAY ? LATE.toISOString() : '2026-11-10T18:40:00.000Z',
		today,
		horizonMonths: 12,
		staffBackDays: 7,
		opensOn: today,
	}) as DateBoundsView;

const order = { id: 'ord_1', orderNumber: 'ST-2611-000001', revision: 4, currency: 'INR', totalINR: 1_000 };
const paypal = { id: 'pay_1', method: 'gateway', state: 'received', currency: 'GBP', amount: 10, amountINR: 1_000 };
const detail = {
	order: { ...order, status: 'delivered' },
	payments: [{ ...paypal, gateway: { id: 'paypal', reference: '3XK40215RT6625843' } }],
};
const dispute = (over: object) => ({
	id: 'pdp_1',
	version: 2,
	currency: 'GBP',
	amount: 10,
	heldINR: 1_000,
	walletHeldINR: 0,
	paymentId: 'pay_1',
	kind: 'dispute',
	caseId: 'PP-D-1',
	openedOn: '2026-11-05',
	recoveries: [],
	...over,
});
const home = {
	id: 'addr_home',
	isDefault: true,
	fullName: 'Priya Sharma',
	line1: '10 Sample Street',
	city: 'Kolkata',
	state: 'West Bengal',
	postalCode: '700016',
	country: 'IN',
	countryCode: 'IN',
	mobile: { countryCallingCode: '91', number: '9830012345' },
};
const priced = {
	currency: 'INR',
	lines: [{ lineId: 'l1', title: 'Silk saree', lineTotal: 1_000, problem: null }],
	coupons: [],
	couponRefusals: [],
	shipping: { chargeINR: 0, charge: 0, zone: 'domestic', trace: [], pieces: [], ruleSets: [], cannotShip: [] },
	totals: { goodsINR: 1_000, couponINR: 0, shippingINR: 0, totalINR: 1_000, total: 1_000 },
	gateway: 'ccavenue',
	warnings: [],
	invoiceAddress: { source: 'billing', needed: false },
	credit: null,
	methodsOff: [],
	linkValidDays: 7,
};

/** Every save of these forms, with what was sent; `refused` is what the API answers instead. */
let sent: Record<string, unknown>[] = [];
let refused: unknown = null;
const save = (...args: unknown[]) => {
	sent.push(args.at(-1) as Record<string, unknown>);
	return refused ? throwError(() => refused) : of({ order });
};

function draw<T>(component: Type<T>, language: 'en' | 'bn') {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			component,
			TranslocoTestingModule.forRoot({
				langs: { en, bn },
				translocoConfig: { availableLangs: ['en', 'bn'], defaultLang: language },
				preloadLangs: true,
			}),
		],
		providers: [
			provideRouter([]),
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: NgbActiveModal, useValue: { close: vi.fn(), dismiss: vi.fn() } },
			// The e-way bill's pop-ups are templates of its own page, so the real pop-up draws them.
			...((component as unknown) === EWayBillActionsView
				? []
				: [{ provide: NgbModal, useValue: { open: vi.fn() } }]),
			{ provide: NotificationService, useValue: { showSuccess: vi.fn(), showError: vi.fn() } },
			{
				provide: AuthStore,
				useValue: { permissions: signal(['order.create', 'order.payment', 'order.update', 'order.ship']) },
			},
			{
				provide: DateRulesGateway,
				useValue: {
					bounds: (query: DateBoundsQuery) => {
						asked.push(query);
						return of(limits(query));
					},
				},
			},
			{
				provide: OrdersGateway,
				useValue: {
					paymentPrefill: () => of({ amountINR: 1_000 }),
					recordPayment: save,
					recordPaypalRefund: save,
					recordDispute: save,
					closeDispute: save,
					recoverDispute: save,
					buyerAddresses: () => of([home]),
					checkoutQuote: () => of(priced),
					create: save,
					detail: () => throwError(() => new Error('offline')),
					changeStatus: save,
					moveParcel: save,
					setEInvoice: save,
					setEWayBill: save,
				},
			},
			{ provide: BusinessesGateway, useValue: { openOrders: () => of([]), recordReceipt: save } },
			{ provide: TdsGateway, useValue: { fromUs: () => of([]) } },
			{
				provide: ReturnsGateway,
				useValue: {
					view: () =>
						of({ documents: [{ kind: 'creditNote', id: 'cn_1', number: 'CN/1', amountINR: 1_000 }] }),
					refundUndoChecks: (_id: string, on = TODAY) =>
						of({
							on,
							paid: true,
							offered: ['never_left', 'came_back'],
							entries: ['JV/1'],
							amountINR: 1_000,
						}),
					undoRefund: save,
				},
			},
			{
				provide: LedgerGateway,
				useValue: {
					chart: () =>
						of({
							groups: [{ id: 'g_bank', systemKey: 'bank_accounts', parentId: null }],
							ledgers: [{ id: 'led_hdfc', name: 'HDFC', groupId: 'g_bank', active: true }],
						}),
				},
			},
			{
				provide: LocationsGateway,
				useValue: { chip: () => throwError(() => new Error('down')), list: () => of([]) },
			},
			{
				provide: TransfersGateway,
				useValue: {
					claimPaid: save,
					request: save,
					requestEach: async (writes: Record<string, unknown>[]) => {
						sent.push(...writes);
						return writes.map((write) => ({
							write,
							sent: refused ? null : { id: 'tr_1' },
							problem: refused ? 'cash_failed' : null,
							error: refused,
						}));
					},
				},
			},
			{ provide: EDocsGateway, useValue: { eWayBillActions: () => of(ewayBill), updatePartB: savedBill } },
			{ provide: RefundVouchersGateway, useValue: {} },
			// No methods set up: the fixed lists stay.
			{ provide: PaymentMethodsGateway, useValue: { choices: () => of({ methods: [] }) } },
		],
	});
	TestBed.overrideComponent(OrderCheckout, {
		remove: { imports: [PostalAddressForm] },
		add: { schemas: [CUSTOM_ELEMENTS_SCHEMA] },
	});
	if ((component as unknown) === OrderCheckout) {
		const draft = TestBed.inject(OrderDraftStore);
		draft.clear();
		draft.setBuyer({ kind: 'person', customer: { id: 'cus_1', name: 'Priya Sharma' } } as never);
		draft.add({ productId: 'p1', variationId: null, quantity: 1, soldBy: 'piece' });
	}
	const fixture = TestBed.createComponent(component);
	document.body.append(fixture.nativeElement);
	return fixture;
}

/** One form with its date: how it is opened and filled but for the day, saved, and where the day is sent. */
interface MoneyForm {
	what: string;
	box: string;
	field: DateFieldId;
	/** Which record's limits are asked for. */
	about: Partial<DateBoundsQuery>;
	component: Type<unknown>;
	open: (page: never) => unknown;
	day: (body: never) => string;
	/** The tab for money from abroad has a Save of its own. */
	abroad?: true;
	/** Left empty it is saved as today by the API's own clock, or as no day at all. */
	mayBeEmpty?: true;
	/** Its calendar starts on no day: the day is asked only of a person who has one to give. */
	startsEmpty?: true;
	/** Where a form is saved, judged, filled or refused by other names than the rest. */
	save?: (page: never) => unknown;
	ready?: (page: never) => boolean;
	fill?: (page: never, day: string) => void;
	says?: (page: never) => Said | null | undefined;
}
/** A refusal as a word's key with its values, or as the sentence itself. */
type Said = string | { key: string; params: Record<string, string> };
const paid = ({ payment }: { payment: { payment: { receivedOn: string } } }) => payment.payment.receivedOn;
const disputeForm = (page: OrderDisputePopup, mode: 'close' | 'recovery', over: object) =>
	page.start(mode, detail as never, dispute(over) as never);
/** An order that can be shipped or marked delivered; `exportShipment` when its goods go abroad. */
const parcel = {
	id: 'shp_1',
	number: 'ST-2611-000001/P1',
	status: 'shipped',
	courierName: 'DTDC',
	trackingNumber: 'D1',
};
const steps = (over: object = {}) => ({
	order: { ...order, status: 'packed', lines: [] },
	payments: [],
	shipments: [parcel],
	allowedNext: ['shipped', 'delivered'].map((to) => ({ to, allowed: true, reason: null, needs: [], tells: [] })),
	...over,
});
const shipped = (page: OrderStatusPopup, over: object) => {
	page.start(steps(over) as never);
	page.to.set('shipped');
	page.courierName.set('DTDC');
	page.trackingNumber.set('D2');
	page.billNumber.set('5512309');
	page.portCode.set('INCCU4');
};
/** A move between two stores, with pieces the carrier lost; and the stock a request starts from. */
const transfer = { id: 'tr_1', version: 3, carrierClaim: { openINR: 4_000 } };
const stock = {
	here: 'loc_k',
	reach: ['loc_k'],
	locations: ['loc_k', 'loc_b'].map((id) => ({ id, name: id })),
	items: [
		{ variantId: 'v_1', sku: 'KAN', title: 'Kanchipuram', soldBy: 'piece', byLocation: { loc_b: { free: 2 } } },
	],
};
const asked1 = { variantId: 'v_1', title: 'Kanchipuram', sku: 'KAN', soldBy: 'piece', free: 2, quantity: 1 };
/** A transfer's e-way bill whose vehicle may be changed. */
const ewayBill = {
	document: { id: 'edoc_1', gstin: '19AAPFS4821K1ZM', status: 'active', ewbNumber: '14102345678901' },
	connected: false,
	partB: { open: true, why: null },
	extend: { open: false, why: 'tooEarly', from: null, until: null },
	cancel: { open: false, why: 'past24Hours', until: null },
};
/** The day a set-off is undone on, as the business's page holds it. */
const undoneOn = signal('');
/** A save of the e-way bill answers with the bill itself. */
const savedBill = (...args: unknown[]) => save(...args).pipe(map(() => ewayBill));
/** India's day of the moment the e-document pop-up sends. */
const dayIn = (moment: string) => new Date(Date.parse(moment) + 330 * 60_000).toISOString().slice(0, 10);
const FORMS: MoneyForm[] = [
	{
		what: 'Record payment',
		box: 'pay_on',
		field: 'payment.receivedOn',
		about: { record: 'ord_1' },
		component: OrderPaymentPopup,
		open: async (page: OrderPaymentPopup) => {
			await page.start(order as never);
			page.reference.set('UTR 1');
		},
		day: ({ receivedOn }: { receivedOn: string }) => receivedOn,
	},
	{
		what: 'Record payment, money from abroad',
		abroad: true,
		box: 'pay_fira_date',
		field: 'payment.receivedOn',
		about: { record: 'ord_1' },
		component: OrderPaymentPopup,
		open: async (page: OrderPaymentPopup) => {
			await page.start(order as never, true);
			page.tab.set('abroad');
			page.amountSent.set('12');
			page.bankRate.set('84.5');
			page.firaNumber.set('FIRA1');
			page.bankReference.set('SWIFT 1');
		},
		// The one day stands for both.
		day: ({ receivedOn, abroad }: { receivedOn: string; abroad: { firaDate: string } }) =>
			receivedOn === abroad.firaDate ? receivedOn : 'two days',
	},
	...(['upi', 'card', 'bankTransfer'] as const).map((method): MoneyForm => ({
		what: `Create order, paid by ${method}`,
		box: 'pay_on_ck',
		field: 'payment.receivedOn',
		about: {},
		component: OrderCheckout,
		open: (page: OrderCheckout) => {
			page.method.set(method);
			page.reference.set('UTR 1');
			// Taken before the day it was paid: money never comes in before its order.
			page.orderedOn.set('2026-11-04');
		},
		day: paid,
	})),
	{
		what: 'Create order, the day the order was taken',
		box: 'ordered_on',
		field: 'order.orderedOn',
		about: {},
		component: OrderCheckout,
		open: (page: OrderCheckout) => page.method.set('paymentLink'),
		day: ({ orderedOn }: { orderedOn: string }) => orderedOn,
		mayBeEmpty: true,
	},
	{
		what: 'A receipt on a business’s account',
		box: 'receipt_on',
		field: 'businessReceipt.receivedOn',
		about: { record: 'biz_1' },
		component: BusinessReceiptPopup,
		open: async (page: BusinessReceiptPopup) => {
			await page.start({ id: 'biz_1', legalName: 'Ganguly Stores' } as never);
			page.setAmount('500');
			page.reference.set('UTR 1');
		},
		day: ({ receivedOn }: { receivedOn: string }) => receivedOn,
	},
	{
		what: 'A refund made in PayPal',
		box: 'ppr_date',
		field: 'paypalRefund.date',
		about: { record: 'ord_1' },
		component: OrderPaypalRefundPopup,
		open: async (page: OrderPaypalRefundPopup) => {
			await page.start(detail as never);
			page.transactionId.set('7MD19352WX8841305');
			page.amount.set('10');
			page.rupeesDebited.set('1000');
			page.reason.set('Colour mismatch');
		},
		day: ({ date }: { date: string }) => date,
	},
	{
		what: 'A dispute recorded',
		box: 'dpp_opened',
		field: 'dispute.openedOn',
		about: { record: 'ord_1' },
		component: OrderDisputePopup,
		open: async (page: OrderDisputePopup) => {
			await page.start('record', detail as never, null);
			page.caseId.set('PP-D-1');
			page.amount.set('10');
			page.held.set('1000');
		},
		day: ({ openedOn }: { openedOn: string }) => openedOn,
	},
	{
		what: 'A dispute closed',
		box: 'dpp_on',
		field: 'dispute.closedOn',
		about: { record: 'pdp_1' },
		component: OrderDisputePopup,
		open: async (page: OrderDisputePopup) => {
			await disputeForm(page, 'close', { status: 'open' });
			page.back.set('1000');
		},
		day: ({ on }: { on: string }) => on,
	},
	{
		what: 'Money paid back after a lost dispute',
		box: 'dpp_received',
		field: 'dispute.paidBackOn',
		about: { record: 'pdp_1' },
		component: OrderDisputePopup,
		open: async (page: OrderDisputePopup) => {
			await disputeForm(page, 'recovery', { status: 'lost', close: { receivableINR: 1_000, on: '2026-11-06' } });
			page.bankLedgerId.set('led_hdfc');
			page.reference.set('600412');
		},
		day: ({ on }: { on: string }) => on,
	},
	{
		what: 'A refund the buyer sent back',
		box: 'cn_undo_on',
		field: 'refundUndo.cameBackOn',
		about: { record: 'cn_1' },
		component: RefundUndoPopup,
		open: async (page: RefundUndoPopup) => {
			const note = {
				id: 'cn_1',
				number: 'CN/1',
				date: '2026-11-05',
				buyer: { name: 'Priya Sharma' },
				lines: [],
				cgstINR: 0,
				sgstINR: 0,
				igstINR: 0,
				refund: { paidAt: '2026-11-04T06:00:00.000Z', method: 'upi', reference: 'UTR 1' },
			};
			await page.start(note as never, 'HDFC', [{ id: 'led_hdfc', name: 'HDFC' }] as never, 'led_hdfc');
			await page.pick('came_back');
			page.reason.set('The account was closed');
		},
		day: ({ on }: { on: string }) => on,
	},
	{
		what: 'A parcel that leaves',
		box: 'ship_on',
		field: 'order.shippedOn',
		about: { record: 'ord_1' },
		component: OrderStatusPopup,
		open: (page: OrderStatusPopup) => shipped(page, {}),
		day: ({ shipped }: { shipped: { shippedOn: string } }) => shipped.shippedOn,
	},
	{
		what: 'The shipping bill of a parcel going abroad',
		box: 'ship_bill_date',
		field: 'shippingBill.date',
		about: { record: 'ord_1' },
		component: OrderStatusPopup,
		open: (page: OrderStatusPopup) => shipped(page, { exportShipment: true }),
		day: ({ shipped }: { shipped: { export: { shippingBillDate: string } } }) => shipped.export.shippingBillDate,
	},
	{
		what: 'An order delivered',
		box: 'delivered_on',
		field: 'order.deliveredOn',
		about: { record: 'ord_1' },
		component: OrderStatusPopup,
		open: (page: OrderStatusPopup) => {
			page.start(steps() as never);
			page.to.set('delivered');
		},
		day: ({ delivered }: { delivered: { deliveredOn: string } }) => delivered.deliveredOn,
	},
	{
		what: 'One parcel delivered',
		box: 'delivered_on',
		field: 'order.deliveredOn',
		about: { record: 'ord_1', row: 'shp_1' },
		component: OrderStatusPopup,
		open: (page: OrderStatusPopup) => {
			page.startUpdateParcel(steps() as never, parcel as never);
			page.parcelTo.set('delivered');
		},
		day: ({ deliveredOn }: { deliveredOn: string }) => deliveredOn,
	},
	{
		what: 'The acknowledgement of an e-invoice',
		box: 'edoc_ack_date',
		field: 'eInvoice.ackDate',
		about: { record: 'ord_1' },
		component: OrderEDocPopup,
		open: (page: OrderEDocPopup) => {
			page.start(order as never, 'eInvoice');
			page.irn.set('a'.repeat(64));
			page.ackNo.set('112');
		},
		day: ({ ackDate }: { ackDate: string }) => dayIn(ackDate),
	},
	{
		what: 'The day an e-way bill was made',
		box: 'edoc_generated',
		field: 'eWayBill.generatedOn',
		about: { record: 'ord_1' },
		component: OrderEDocPopup,
		open: (page: OrderEDocPopup) => {
			page.start(order as never, 'eWayBill');
			page.ewbNumber.set('1234 5678 9012');
			page.validUntil.set('2026-12-01');
		},
		day: ({ generatedOn }: { generatedOn: string }) => dayIn(generatedOn),
	},
	{
		what: 'A set-off undone',
		box: 'reason_popup_day',
		field: 'setOff.undoneOn',
		about: { record: 'biz_1', row: 'jv_1' },
		component: ReasonPopup,
		open: (page: ReasonPopup) => {
			undoneOn.set('');
			page.start({
				title: 'biz_reverse_setoff',
				label: 'biz_reason',
				confirm: 'biz_reverse_setoff',
				day: {
					label: 'biz_setoff_undo_day',
					field: 'setOff.undoneOn',
					record: 'biz_1',
					row: 'jv_1',
					value: undoneOn,
				},
				act: (reason) => firstValueFrom(save({ reason, on: undoneOn() })),
			});
			page.reason.set('The wrong business');
		},
		day: ({ on }: { on: string }) => on,
		ready: (page: ReasonPopup) => page.canConfirm(),
		fill: (_page: ReasonPopup, day) => undoneOn.set(day),
	},
	{
		what: 'Money from a carrier for lost pieces',
		box: 'tr_claim_on',
		field: 'transfer.claimReceivedOn',
		about: { record: 'tr_1' },
		component: ClaimPaidPopup,
		open: async (page: ClaimPaidPopup) => {
			await page.start(transfer as never);
			page.ledgerId.set('led_hdfc');
			page.reference.set('NEFT 1');
		},
		day: ({ receivedOn }: { receivedOn: string }) => receivedOn,
	},
	{
		what: 'Stock asked of one store, needed by',
		box: 'tr_needed_by',
		field: 'transfer.neededBy',
		about: {},
		component: RequestPopup,
		open: (page: RequestPopup) => page.start({ view: stock, item: stock.items[0] } as never),
		day: ({ neededBy }: { neededBy: string }) => neededBy,
		mayBeEmpty: true,
		startsEmpty: true,
		save: (page: RequestPopup) => page.send(),
		fill: (page: RequestPopup, day) => page.neededBy.set(day),
	},
	{
		what: 'Stock asked of several stores, needed by',
		box: 'tr_review_needed_by',
		field: 'transfer.neededBy',
		about: {},
		component: RequestReviewPopup,
		open: (page: RequestReviewPopup) =>
			page.open({
				toId: 'loc_k',
				toName: 'Kolkata',
				stores: [{ id: 'loc_b', name: 'Barasat', store: true, lines: [asked1] }],
			} as never),
		day: ({ neededBy }: { neededBy: string }) => neededBy,
		mayBeEmpty: true,
		startsEmpty: true,
		save: (page: RequestReviewPopup) => page.send(),
		ready: (page: RequestReviewPopup) => page.dateOk(),
		fill: (page: RequestReviewPopup, day) => page.neededBy.set(day),
		says: (page: RequestReviewPopup) => page.problemOf('loc_b'),
	},
	{
		what: 'The transport paper of an e-way bill',
		box: 'ewb_doc_date',
		field: 'eWayBill.transportDocDate',
		about: { record: 'edoc_1' },
		component: EWayBillActionsView,
		open: (page: EWayBillActionsView) => {
			(document.querySelector('#ewb_part_b') as HTMLButtonElement).click();
			page.set('mode', 'rail');
		},
		day: ({ transportDocDate }: { transportDocDate: string }) => transportDocDate,
		mayBeEmpty: true,
		startsEmpty: true,
		save: (page: EWayBillActionsView) => page.submit('partB', 'edoc_1'),
		ready: (page: EWayBillActionsView) => !page.dayRefused(),
		fill: (page: EWayBillActionsView, day) => page.set('transportDocDate', day),
	},
];

const NOT_YET = 'nothing was sent';

async function openForm(form: MoneyForm, language: 'en' | 'bn' = 'en') {
	const fixture = draw(form.component, language);
	const page = fixture.componentInstance as {
		save?: () => Promise<void>;
		place?: () => Promise<void>;
		confirm?: () => Promise<void>;
		canSave?: () => boolean;
		canSaveAbroad?: () => boolean;
		canPlace?: () => boolean;
		ready?: () => boolean;
		error?: () => Said | null;
		problem?: () => Said | null;
	};
	const turn = async () => {
		for (let i = 0; i < 6; i++) {
			await vi.advanceTimersByTimeAsync(1);
			fixture.detectChanges();
			TestBed.inject(ApplicationRef).tick();
		}
	};
	// A pop-up is given its order before it is drawn, as the page does; these two are drawn at once.
	if (form.component === OrderCheckout) await turn();
	if (form.component === EWayBillActionsView) {
		fixture.componentRef.setInput('transferId', 'tr_1');
		await turn();
	}
	await form.open(page as never);
	await turn();
	const box = () => document.querySelector(`#${form.box}`) as HTMLInputElement;
	const click = (target: Element | null | undefined) => {
		(target as HTMLElement).click();
		fixture.detectChanges();
		TestBed.inject(ApplicationRef).tick();
	};
	return {
		page,
		box,
		turn,
		ready: () =>
			form.ready
				? form.ready(page as never)
				: (form.abroad ? page.canSaveAbroad : (page.canSave ?? page.canPlace ?? page.ready))?.call(page),
		/** What the form says about a refusal, in the language of the screen. */
		says: () => {
			const said = form.says ? form.says(page as never) : (page.error ?? page.problem)?.call(page);
			if (!said || typeof said === 'string') return said ?? '';
			return TestBed.inject(TranslocoService).translate(said.key, said.params);
		},
		/** Saves by the form's own function; the day that went out. */
		send: async () => {
			await (form.save ? form.save(page as never) : (page.save ?? page.place ?? page.confirm)?.call(page));
			await turn();
			const body = sent.at(-1);
			return body ? form.day(body as never) : NOT_YET;
		},
		/** The calendar's day by its name, as a screen reader finds it. */
		day: async (name: string) => {
			click(box());
			// A box that starts empty asks its limits only now.
			await turn();
			return [...document.querySelectorAll<HTMLElement>('.ngb-dp-day')]
				.find((cell) => cell.getAttribute('aria-label')?.startsWith(name))
				?.querySelector('.custom-day');
		},
		click,
	};
}

beforeEach(() => {
	vi.useFakeTimers({ now: LATE });
	today = TODAY;
	asked = [];
	sent = [];
	refused = null;
});
afterEach(() => {
	TestBed.resetTestingModule();
	document.body.replaceChildren();
	sessionStorage.clear();
	setDateLanguage('en');
	vi.useRealTimers();
});

describe.each(FORMS)('$what', (form) => {
	it('sends the day picked in the calendar, within the limits of its own record', async () => {
		const { box, day, click, ready, send } = await openForm(form);
		expect(box().value).toBe(form.startsEmpty ? '' : 'Tue, 10 Nov 2026');
		click(await day('Fri, 6 Nov 2026'));
		expect(asked).toContainEqual({ field: form.field, ...form.about });
		expect(box().value).toBe('Fri, 6 Nov 2026');
		expect(ready()).toBe(true);
		expect(await send()).toBe(PICKED);
	});

	it('sends no other day when the page’s HTML is changed by hand', async () => {
		const { box, send } = await openForm(form);
		const input = box();
		for (const name of ['readonly', 'max', 'type']) input.removeAttribute(name);
		input.value = YEAR_ON;
		for (const event of ['input', 'change', 'blur']) input.dispatchEvent(new Event(event, { bubbles: true }));
		expect(await send()).toBe(form.startsEmpty ? null : TODAY);
	});

	it('starts on India’s day by the API’s clock when the computer’s is a day ahead', async () => {
		vi.setSystemTime(new Date('2026-11-11T18:20:00.000Z'));
		const { send } = await openForm(form);
		expect(await send()).toBe(form.startsEmpty ? null : TODAY);
	});

	it('left open over midnight, keeps the day it shows and offers the new one', async () => {
		const { box, day, click, turn, ready, send } = await openForm(form);
		today = NEXT;
		await vi.advanceTimersByTimeAsync(20 * 60_000);
		await turn();
		expect(box().value).toBe(form.startsEmpty ? '' : 'Tue, 10 Nov 2026');
		expect(ready()).toBe(true);
		click(await day('Wed, 11 Nov 2026'));
		expect(await send()).toBe(NEXT);
	});

	it('says the API’s refusal in words, in the language of the screen', async () => {
		refused = {
			error: {
				error: {
					code: 'BAD_REQUEST',
					message: 'Validation failed',
					issues: [
						{
							path: 'on',
							code: 'date_after_today',
							message: 'said in English by the API',
							params: {
								field: form.field,
								sent: NEXT,
								boundary: TODAY,
								first: '2026-11-04',
								last: TODAY,
							},
						},
					],
				},
			},
		};
		for (const language of ['en', 'bn'] as const) {
			setDateLanguage(language);
			const { says, send } = await openForm(form, language);
			await send();
			const words = says();
			expect(words).toContain(language === 'en' ? '11 Nov 2026' : '11 নভেঃ 2026');
			expect(words).not.toContain('said in English');
		}
	});
});

describe('a day that can’t be used', () => {
	it('keeps every form from being sent, and says why under the box', async () => {
		for (const form of FORMS) {
			const { page, box, turn, ready } = await openForm(form);
			const own = (page as unknown as Record<string, { set(day: string): void }>)[
				{
					pay_fira_date: 'firaDate',
					ppr_date: 'date',
					dpp_opened: 'openedOn',
					dpp_on: 'on',
					dpp_received: 'on',
					cn_undo_on: 'cameOn',
					ship_on: 'shippedOn',
					ship_bill_date: 'billDate',
					delivered_on: 'deliveredOn',
					edoc_ack_date: 'ackDate',
					edoc_generated: 'generatedOn',
					ordered_on: 'orderedOn',
				}[form.box] ?? 'receivedOn'
			];
			const fill = (day: string) => (form.fill ? form.fill(page as never, day) : own?.set(day));
			fill(NEXT);
			await turn();
			expect([form.what, ready(), box().classList.contains('is-invalid')]).toEqual([form.what, false, true]);
			fill('');
			await turn();
			expect([form.what, ready()]).toEqual([form.what, !!form.mayBeEmpty]);
		}
	});

	it('is a payment’s before the day of the order it is typed with: the order’s day is the first that works', async () => {
		const form = FORMS.find(
			({ what, component }) => component === OrderCheckout && what.endsWith('paid by upi'),
		) as MoneyForm;
		const { page, box, day, click, turn, ready, send } = await openForm(form);
		const checkout = page as unknown as OrderCheckout;
		checkout.receivedOn.set(PICKED);
		checkout.orderedOn.set('2026-11-09');
		await turn();
		expect([ready(), box().classList.contains('is-invalid')]).toEqual([false, true]);
		expect(await send()).toBe(NOT_YET);
		click(await day('Mon, 9 Nov 2026'));
		expect(ready()).toBe(true);
		expect(await send()).toBe('2026-11-09');
	});
});

describe('an e-way bill’s last day', () => {
	it('is picked from the day the bill was made on, and may lie after today', async () => {
		const form = FORMS.find(({ box }) => box === 'edoc_generated') as MoneyForm;
		const { page, turn, ready, send } = await openForm({ ...form, box: 'edoc_valid' });
		const { validUntil } = page as unknown as OrderEDocPopup;
		validUntil.set(PICKED);
		await turn();
		expect(ready()).toBe(false);
		validUntil.set('2026-11-12');
		await turn();
		expect(await send()).toBe(TODAY);
		// Valid to the last moment of its last day in India.
		expect(sent.at(-1)).toMatchObject({ validUntil: '2026-11-12T18:29:59.999Z' });
	});
});
