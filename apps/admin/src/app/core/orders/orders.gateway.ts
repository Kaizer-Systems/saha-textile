import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';

import { injectQuery } from '@tanstack/angular-query-experimental';
import { firstValueFrom, forkJoin, Observable } from 'rxjs';

import { runtimeConfig } from '@core/config/runtime-config';
import { queryParams } from '@core/purchasing/purchasing.gateway';
import { PAGE_EXPLAINS_ERRORS } from '@core/shipping/shipping.gateway';

import type {
	AdminCardStock,
	AdminCartPlaces,
	AdminCartView,
	AdminCartWrite,
	AdminCheckoutQuote,
	AdminOrderCreate,
	AdminOrderDetail,
	AdminProductCard,
	AdminProductCardQuery,
	AdminVariantChoices,
	BusinessBuyerOption,
	ChargebackRecoveryWrite,
	ChargebackWriteOffApprove,
	ChargebackWriteOffWrite,
	Currency,
	CustomerBuyerOption,
	CustomerOwedRow,
	DisputeHoldReleaseWrite,
	DisputeLostPreview,
	EInvoiceWrite,
	EWayBillWrite,
	InvoiceAddressWrite,
	ManualPaymentWrite,
	MarkPaymentReceivedWrite,
	MessageOutboxStatus,
	MoneyHeldRow,
	OpenOrderAddLines,
	OpenOrderClose,
	OpenOrderClosePreview,
	OpenOrderRemoveLine,
	Order,
	OrderCommentWrite,
	OrderDisputesView,
	OrderListQuery,
	OrderListResponse,
	OrderWalletEntry,
	PackTickWrite,
	ParcelBackOnWayWrite,
	ParcelStatusWrite,
	ParcelWrite,
	PaymentDispute,
	PaymentDisputeCloseWrite,
	PaymentDisputeConfirmWrite,
	PaymentDisputeDiscardWrite,
	PaymentDisputeOpenWrite,
	PaymentRequest,
	PaymentRequestCheck,
	PaymentRequestMessagePreview,
	PaymentRequestPreview,
	PaymentRequestWrite,
	PaypalRefund,
	PaypalRefundWrite,
	RaiseEDocumentResult,
	SavedAddressRow,
	RupeeOrderWrite,
	ShipOnOrAfterWrite,
	StatusChangeWrite,
	WalletView,
	ReceiptBounced,
	ReceiptUndone,
} from '@saha-textile/contracts';

/** Every order screen reads under this key, so a change refreshes them all. */
export const ORDERS_KEY = ['admin-orders'] as const;

/** The shared table's date range comes as `2026-11-5`; the API takes `2026-11-05`. */
export function isoDay(value: unknown): string | undefined {
	if (typeof value !== 'string') return undefined;
	const match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(value.trim());
	if (!match) return undefined;
	// Never-run lines removed: the pattern always captures a month and a day.
	const [, year, month, day] = match as unknown as [string, string, string, string];
	return `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
}

/** The table's paging, search and date range, as the orders list takes them. */
export function orderTablePage(table: Record<string, unknown>): Partial<OrderListQuery> {
	const search = typeof table['search'] === 'string' ? table['search'].trim() : '';
	const from = isoDay(table['start_date']);
	const to = isoDay(table['end_date']);
	return {
		page: Number(table['page']) || 1,
		pageSize: Math.min(Number(table['paginate']) || 15, 100),
		...(search ? { q: search } : {}),
		...(from && to ? { from, to } : {}),
	};
}

/** Admin › Orders (orders and checkout brief, approved 2026-11-20): list, order page and its actions. */
@Injectable({ providedIn: 'root' })
export class OrdersGateway {
	private readonly http = inject(HttpClient);
	private readonly api = (path = '') => `${runtimeConfig.apiUrl}/admin/orders${path}`;
	private readonly id = (value: string) => encodeURIComponent(value);

	list(query: Partial<OrderListQuery>): Observable<OrderListResponse> {
		return this.http.get<OrderListResponse>(this.api(), { params: queryParams(query) });
	}

	cart(body: AdminCartWrite): Observable<AdminCartView> {
		return this.http.post<AdminCartView>(this.api('/cart'), body, PAGE_EXPLAINS_ERRORS);
	}

	/** Picture 11: where each line of the cart would go from if the order were placed now; nothing is saved. */
	cartPlaces(body: AdminCartWrite): Observable<AdminCartPlaces> {
		return this.http.post<AdminCartPlaces>(this.api('/cart/places'), body, PAGE_EXPLAINS_ERRORS);
	}

	cards(query: Partial<AdminProductCardQuery>): Observable<{ items: AdminProductCard[]; total: number }> {
		return this.http.get<{ items: AdminProductCard[]; total: number }>(this.api('/cards'), {
			params: queryParams(query),
		});
	}

	/** `at`: a counter's store (part 7, locations brief §8): each variant's stock there. */
	variantChoices(
		productId: string,
		query: { businessId?: string; currency: string; at?: string },
	): Observable<AdminVariantChoices> {
		return this.http.get<AdminVariantChoices>(this.api(`/cards/${this.id(productId)}/variants`), {
			params: queryParams(query),
		});
	}

	/** §8: a card's stock in every location (read-only); `at` is the counter's store, none on an online order. */
	cardStock(productId: string, at: string | null): Observable<AdminCardStock> {
		return this.http.get<AdminCardStock>(this.api(`/cards/${this.id(productId)}/stock`), {
			params: queryParams(at ? { at } : {}),
		});
	}

	/** The enabled currencies (the public list the shop shows): ₹ goes to the INR gateway, the rest to PayPal. */
	currencies(): Observable<Currency[]> {
		return this.http.get<Currency[]>(`${runtimeConfig.apiUrl}/currency`);
	}

	searchCustomers(q: string): Observable<CustomerBuyerOption[]> {
		return this.http.get<CustomerBuyerOption[]>(this.api('/customers'), { params: queryParams({ q, limit: 10 }) });
	}

	searchBusinesses(q: string): Observable<BusinessBuyerOption[]> {
		return this.http.get<BusinessBuyerOption[]>(`${runtimeConfig.apiUrl}/admin/businesses/buyers`, {
			params: queryParams({ q, limit: 10 }),
		});
	}

	buyerAddresses(kind: 'person' | 'business', id: string): Observable<SavedAddressRow[]> {
		return this.http.get<SavedAddressRow[]>(this.api('/buyer-addresses'), { params: queryParams({ kind, id }) });
	}

	checkoutQuote(body: AdminOrderCreate): Observable<AdminCheckoutQuote> {
		return this.http.post<AdminCheckoutQuote>(this.api('/checkout/quote'), body, PAGE_EXPLAINS_ERRORS);
	}

	create(body: AdminOrderCreate): Observable<AdminOrderDetail> {
		return this.http.post<AdminOrderDetail>(this.api(), body, PAGE_EXPLAINS_ERRORS);
	}

	detail(id: string): Observable<AdminOrderDetail> {
		return this.http.get<AdminOrderDetail>(this.api(`/${this.id(id)}`));
	}

	changeStatus(id: string, body: StatusChangeWrite): Observable<Order> {
		return this.http.post<Order>(this.api(`/${this.id(id)}/status`), body, PAGE_EXPLAINS_ERRORS);
	}

	/** "Switch to ₹" (owner, 25 Dec 2026): the unpaid order is cancelled and made again in rupees; answers the new one. */
	switchToRupees(id: string, body: RupeeOrderWrite): Observable<AdminOrderDetail> {
		return this.http.post<AdminOrderDetail>(
			this.api(`/${this.id(id)}/switch-to-rupees`),
			body,
			PAGE_EXPLAINS_ERRORS,
		);
	}

	/** OD11: another parcel for pieces still at the shop. */
	addParcel(id: string, body: ParcelWrite): Observable<Order> {
		return this.http.post<Order>(this.api(`/${this.id(id)}/parcels`), body, PAGE_EXPLAINS_ERRORS);
	}

	/** OD11: one parcel marked out for delivery or delivered. */
	moveParcel(id: string, shipmentId: string, body: ParcelStatusWrite): Observable<Order> {
		return this.http.post<Order>(
			this.api(`/${this.id(id)}/parcels/${this.id(shipmentId)}/status`),
			body,
			PAGE_EXPLAINS_ERRORS,
		);
	}

	/** A parcel marked delivered, come back or lost by mistake goes back to "on the way", with the reason. */
	parcelBackOnWay(id: string, shipmentId: string, body: ParcelBackOnWayWrite): Observable<Order> {
		return this.http.post<Order>(
			this.api(`/${this.id(id)}/parcels/${this.id(shipmentId)}/back-on-way`),
			body,
			PAGE_EXPLAINS_ERRORS,
		);
	}

	comment(id: string, body: OrderCommentWrite): Observable<Order> {
		return this.http.post<Order>(this.api(`/${this.id(id)}/comments`), body, PAGE_EXPLAINS_ERRORS);
	}

	/** The day the customer asked to have it shipped on or after; null clears it. */
	setShipOnOrAfter(id: string, body: ShipOnOrAfterWrite): Observable<Order> {
		return this.http.put<Order>(this.api(`/${this.id(id)}/ship-on-or-after`), body, PAGE_EXPLAINS_ERRORS);
	}

	/** Print pack list (E08 / F-PARCEL): the packing slip on its active format, as a PDF. */
	packingSlip(id: string): Observable<Blob> {
		return this.http.get(this.api(`/${this.id(id)}/packing-slip`), { responseType: 'blob' });
	}

	/** The receipt voucher (RC) of one payment, on its document format. */
	receiptPdf(id: string, paymentId: string): Observable<Blob> {
		return this.http.get(this.api(`/${this.id(id)}/payments/${this.id(paymentId)}/receipt`), {
			responseType: 'blob',
		});
	}

	/** Order to Invoice brief, picture 23: a parcel's delivery challan, on its document format. */
	deliveryChallanPdf(id: string, challanId: string): Observable<Blob> {
		return this.http.get(this.api(`/${this.id(id)}/delivery-challans/${this.id(challanId)}`), {
			responseType: 'blob',
		});
	}

	/** Picture 21: a place's stock-out note (its first print starts it). */
	stockOutNotePdf(id: string, noteId: string): Observable<Blob> {
		return this.http.get(this.api(`/${this.id(id)}/stock-out-notes/${this.id(noteId)}/pdf`), {
			responseType: 'blob',
		});
	}

	/** One Pack list tick (bundle builder brief E08). */
	packTick(id: string, body: PackTickWrite): Observable<Order> {
		return this.http.put<Order>(this.api(`/${this.id(id)}/pack-ticks`), body, PAGE_EXPLAINS_ERRORS);
	}

	setInvoiceAddress(id: string, body: InvoiceAddressWrite): Observable<Order> {
		return this.http.put<Order>(this.api(`/${this.id(id)}/invoice-address`), body, PAGE_EXPLAINS_ERRORS);
	}

	paymentPrefill(id: string): Observable<{ amountINR: number }> {
		return this.http.get<{ amountINR: number }>(this.api(`/${this.id(id)}/payments/prefill`));
	}

	/** Wallet brief W12: the order's wallet entries, each with what its refund voucher kept. */
	walletEntries(id: string): Observable<OrderWalletEntry[]> {
		return this.http.get<OrderWalletEntry[]>(this.api(`/${this.id(id)}/wallet-entries`));
	}

	/**
	 * Wallet brief W8/W19/W21: a customer's or business account's wallet, its balance, what an open dispute holds, and
	 * its entries newest first, a page at a time.
	 */
	wallet(owner: WalletOwnerRef, page = 1, period: WalletPeriod | null = null): Observable<WalletView> {
		const base = owner.kind === 'business' ? 'businesses' : 'customers';
		// W21: a statement for a period reads up to the API's largest page, so its Export holds the period.
		const params: Record<string, string | number> = period
			? { page, pageSize: WALLET_STATEMENT_PAGE_SIZE, from: period.from, to: period.to }
			: { page, pageSize: WALLET_PAGE_SIZE };
		return this.http.get<WalletView>(
			`${runtimeConfig.apiUrl}/admin/${base}/${encodeURIComponent(owner.id)}/wallet`,
			{
				params,
			},
		);
	}

	/** Wallet brief W19: what a customer or business account still owes after lost PayPal disputes. */
	owed(owner: WalletOwnerRef): Observable<CustomerOwedRow[]> {
		const base = owner.kind === 'business' ? 'businesses' : 'customers';
		return this.http.get<CustomerOwedRow[]>(
			`${runtimeConfig.apiUrl}/admin/${base}/${encodeURIComponent(owner.id)}/owed`,
		);
	}

	/**
	 * Order to Invoice round 4 (approved 23 Dec 2026): a customer's or business account's orders holding money for them,
	 * as their page's Held card lists them.
	 */
	moneyHeld(owner: WalletOwnerRef): Observable<MoneyHeldRow[]> {
		const base = owner.kind === 'business' ? 'businesses' : 'customers';
		return this.http.get<MoneyHeldRow[]>(
			`${runtimeConfig.apiUrl}/admin/${base}/${encodeURIComponent(owner.id)}/money-held`,
		);
	}

	/** Wallet brief W11/W12: refunds staff made inside PayPal, recorded for the books. */
	paypalRefunds(id: string): Observable<PaypalRefund[]> {
		return this.http.get<PaypalRefund[]>(this.api(`/${this.id(id)}/paypal-refunds`));
	}

	recordPaypalRefund(id: string, body: PaypalRefundWrite): Observable<PaypalRefund> {
		return this.http.post<PaypalRefund>(this.api(`/${this.id(id)}/paypal-refunds`), body, PAGE_EXPLAINS_ERRORS);
	}

	/* Wallet brief W13–W18: PayPal disputes and chargebacks on the order. */
	private readonly dispute = (id: string, path = '') =>
		`${runtimeConfig.apiUrl}/admin/disputes/${encodeURIComponent(id)}${path}`;

	disputes(id: string): Observable<OrderDisputesView> {
		return this.http.get<OrderDisputesView>(this.api(`/${this.id(id)}/disputes`));
	}

	recordDispute(id: string, body: PaymentDisputeOpenWrite): Observable<PaymentDispute> {
		return this.http.post<PaymentDispute>(this.api(`/${this.id(id)}/disputes`), body, PAGE_EXPLAINS_ERRORS);
	}

	confirmDispute(disputeId: string, body: PaymentDisputeConfirmWrite): Observable<PaymentDispute> {
		return this.http.post<PaymentDispute>(this.dispute(disputeId, '/confirm'), body, PAGE_EXPLAINS_ERRORS);
	}

	/** A draft that is no dispute of ours, discarded with the reason. */
	discardDispute(disputeId: string, body: PaymentDisputeDiscardWrite): Observable<PaymentDispute> {
		return this.http.post<PaymentDispute>(this.dispute(disputeId, '/discard'), body, PAGE_EXPLAINS_ERRORS);
	}

	lostPreview(disputeId: string, creditNoteId: string | null): Observable<DisputeLostPreview> {
		return this.http.get<DisputeLostPreview>(this.dispute(disputeId, '/lost-preview'), {
			params: creditNoteId ? { creditNoteId } : {},
		});
	}

	closeDispute(disputeId: string, body: PaymentDisputeCloseWrite): Observable<PaymentDispute> {
		return this.http.post<PaymentDispute>(this.dispute(disputeId, '/close'), body, PAGE_EXPLAINS_ERRORS);
	}

	recoverDispute(disputeId: string, body: ChargebackRecoveryWrite): Observable<PaymentDispute> {
		return this.http.post<PaymentDispute>(this.dispute(disputeId, '/recoveries'), body, PAGE_EXPLAINS_ERRORS);
	}

	/** Wallet brief v5 (Q21 A): a payment back's receipt voucher, as a PDF. */
	disputeReceiptPdf(disputeId: string, index: number): Observable<Blob> {
		return this.http.get(this.dispute(disputeId, `/recoveries/${index}/receipt`), { responseType: 'blob' });
	}

	/** A-46: the order goes on although this dispute holds it, with the reason. */
	letDisputeHoldGo(disputeId: string, body: DisputeHoldReleaseWrite): Observable<PaymentDispute> {
		return this.http.post<PaymentDispute>(this.dispute(disputeId, '/let-go'), body, PAGE_EXPLAINS_ERRORS);
	}

	writeOffDispute(disputeId: string, body: ChargebackWriteOffWrite): Observable<PaymentDispute> {
		return this.http.post<PaymentDispute>(this.dispute(disputeId, '/write-off'), body, PAGE_EXPLAINS_ERRORS);
	}

	approveDisputeWriteOff(disputeId: string, body: ChargebackWriteOffApprove): Observable<PaymentDispute> {
		return this.http.post<PaymentDispute>(
			this.dispute(disputeId, '/write-off/approve'),
			body,
			PAGE_EXPLAINS_ERRORS,
		);
	}

	recordPayment(id: string, body: ManualPaymentWrite): Observable<Order> {
		return this.http.post<Order>(this.api(`/${this.id(id)}/payments`), body, PAGE_EXPLAINS_ERRORS);
	}

	/** A-31 "Cheque bounced": a payment typed in by hand whose money came and failed. */
	paymentBounced(id: string, paymentId: string, body: ReceiptBounced): Observable<ReceiptUndone> {
		return this.http.post<ReceiptUndone>(
			this.api(`/${this.id(id)}/payments/${this.id(paymentId)}/bounced`),
			body,
			PAGE_EXPLAINS_ERRORS,
		);
	}

	/** A-31 "Receipt entered wrongly": a payment typed in by hand that never happened. */
	paymentEnteredWrongly(id: string, paymentId: string, reason: string): Observable<ReceiptUndone> {
		return this.http.post<ReceiptUndone>(
			this.api(`/${this.id(id)}/payments/${this.id(paymentId)}/entered-wrongly`),
			{ reason },
			PAGE_EXPLAINS_ERRORS,
		);
	}

	markReceived(id: string, paymentId: string, body: MarkPaymentReceivedWrite): Observable<Order> {
		return this.http.post<Order>(
			this.api(`/${this.id(id)}/payments/${this.id(paymentId)}/received`),
			body,
			PAGE_EXPLAINS_ERRORS,
		);
	}

	previewRequest(id: string, query: { amountINR?: number }): Observable<PaymentRequestPreview> {
		return this.http.get<PaymentRequestPreview>(this.api(`/${this.id(id)}/requests/preview`), {
			params: queryParams(query),
		});
	}

	requestPayment(id: string, body: PaymentRequestWrite): Observable<PaymentRequest> {
		return this.http.post<PaymentRequest>(this.api(`/${this.id(id)}/requests`), body, PAGE_EXPLAINS_ERRORS);
	}

	checkRequest(id: string, requestId: string): Observable<PaymentRequestCheck> {
		return this.http.post<PaymentRequestCheck>(
			this.api(`/${this.id(id)}/requests/${this.id(requestId)}/check`),
			{},
			PAGE_EXPLAINS_ERRORS,
		);
	}

	cancelRequest(id: string, requestId: string): Observable<PaymentRequest> {
		return this.http.post<PaymentRequest>(
			this.api(`/${this.id(id)}/requests/${this.id(requestId)}/cancel`),
			{},
			PAGE_EXPLAINS_ERRORS,
		);
	}

	/** Order to Invoice brief, picture 18: "Send a reminder now" for a tax invoice on credit; answers the order again. */
	sendPaymentReminder(id: string, invoiceId: string): Observable<AdminOrderDetail> {
		return this.http.post<AdminOrderDetail>(
			this.api(`/${this.id(id)}/invoices/${this.id(invoiceId)}/reminders`),
			{},
			PAGE_EXPLAINS_ERRORS,
		);
	}

	/** "Send tax invoice": emails the invoice's PDF to the buyer (one message a day for an invoice); answers the order. */
	sendTaxInvoice(id: string, invoiceId: string): Observable<AdminOrderDetail> {
		return this.http.post<AdminOrderDetail>(
			this.api(`/${this.id(id)}/invoices/${this.id(invoiceId)}/send`),
			{},
			PAGE_EXPLAINS_ERRORS,
		);
	}

	/** pr01, pr02: the exact message before Send as SMS / Send as email. */
	requestMessage(id: string, requestId: string, channel: 'sms' | 'email'): Observable<PaymentRequestMessagePreview> {
		return this.http.get<PaymentRequestMessagePreview>(
			this.api(`/${this.id(id)}/requests/${this.id(requestId)}/message`),
			{ ...PAGE_EXPLAINS_ERRORS, params: { channel } },
		);
	}

	sendRequestMessage(
		id: string,
		requestId: string,
		channel: 'sms' | 'email',
	): Observable<{ request: PaymentRequest; status: MessageOutboxStatus }> {
		return this.http.post<{ request: PaymentRequest; status: MessageOutboxStatus }>(
			this.api(`/${this.id(id)}/requests/${this.id(requestId)}/send`),
			{ channel },
			PAGE_EXPLAINS_ERRORS,
		);
	}

	/** oo02 "Add pieces": the cart's lines join the open order and are held from now on. */
	addOpenLines(id: string, body: OpenOrderAddLines): Observable<AdminOrderDetail> {
		return this.http.post<AdminOrderDetail>(this.api(`/${this.id(id)}/open/lines`), body, PAGE_EXPLAINS_ERRORS);
	}

	removeOpenLine(id: string, body: OpenOrderRemoveLine): Observable<AdminOrderDetail> {
		return this.http.post<AdminOrderDetail>(
			this.api(`/${this.id(id)}/open/remove-line`),
			body,
			PAGE_EXPLAINS_ERRORS,
		);
	}

	closePreview(id: string): Observable<OpenOrderClosePreview> {
		return this.http.get<OpenOrderClosePreview>(this.api(`/${this.id(id)}/open/close-preview`));
	}

	closeOpen(id: string, body: OpenOrderClose): Observable<AdminOrderDetail> {
		return this.http.post<AdminOrderDetail>(this.api(`/${this.id(id)}/open/close`), body, PAGE_EXPLAINS_ERRORS);
	}

	raiseEInvoice(id: string): Observable<RaiseEDocumentResult> {
		return this.http.post<RaiseEDocumentResult>(
			this.api(`/${this.id(id)}/e-invoice/raise`),
			{},
			PAGE_EXPLAINS_ERRORS,
		);
	}

	setEInvoice(id: string, body: EInvoiceWrite): Observable<Order> {
		return this.http.put<Order>(this.api(`/${this.id(id)}/e-invoice`), body, PAGE_EXPLAINS_ERRORS);
	}

	raiseEWayBill(id: string): Observable<RaiseEDocumentResult> {
		return this.http.post<RaiseEDocumentResult>(
			this.api(`/${this.id(id)}/e-way-bill/raise`),
			{},
			PAGE_EXPLAINS_ERRORS,
		);
	}

	setEWayBill(id: string, body: EWayBillWrite): Observable<Order> {
		return this.http.put<Order>(this.api(`/${this.id(id)}/e-way-bill`), body, PAGE_EXPLAINS_ERRORS);
	}
}

export function injectAdminOrdersQuery(query: () => Partial<OrderListQuery>) {
	const gateway = inject(OrdersGateway);
	return injectQuery(() => ({
		queryKey: [...ORDERS_KEY, 'list', query()],
		queryFn: () => firstValueFrom(gateway.list(query())),
		placeholderData: (previous: OrderListResponse | undefined) => previous,
	}));
}

export function injectAdminOrderQuery(id: () => string | null) {
	const gateway = inject(OrdersGateway);
	return injectQuery(() => ({
		queryKey: [...ORDERS_KEY, 'detail', id()],
		queryFn: () => firstValueFrom(gateway.detail(id() as string)),
		enabled: !!id(),
	}));
}

/**
 * Wallet brief W12–W17: the order's wallet entries, its PayPal refund records and its disputes, for the Payments card's
 * rows and blocks.
 */
/** Whose wallet a card shows: a person's customer account or a business account. */
export interface WalletOwnerRef {
	kind: 'customer' | 'business';
	id: string;
}

/** Wallet entries on a page of the customer or business wallet card. */
export const WALLET_PAGE_SIZE = 20;
/** W21: a period statement's page, the wallet read's largest. */
export const WALLET_STATEMENT_PAGE_SIZE = 100;

/** W21: a statement's period, in Indian days, both included. */
export interface WalletPeriod {
	from: string;
	to: string;
}

/** Wallet brief W8/W19/W21: the wallet card's read, by owner, page and period; off until the owner is known. */
export function injectWalletQuery(
	owner: () => WalletOwnerRef | null,
	page: () => number,
	period: () => WalletPeriod | null = () => null,
) {
	const gateway = inject(OrdersGateway);
	return injectQuery(() => ({
		queryKey: [...ORDERS_KEY, 'wallet', owner()?.kind, owner()?.id, page(), period()?.from, period()?.to],
		queryFn: () => firstValueFrom(gateway.wallet(owner() as WalletOwnerRef, page(), period())),
		enabled: !!owner()?.id,
	}));
}

/** Wallet brief W19: the "Owed by the customer" card's read; off until the owner is known. */
export function injectOwedQuery(owner: () => WalletOwnerRef | null) {
	const gateway = inject(OrdersGateway);
	return injectQuery(() => ({
		queryKey: [...ORDERS_KEY, 'owed', owner()?.kind, owner()?.id],
		queryFn: () => firstValueFrom(gateway.owed(owner() as WalletOwnerRef)),
		enabled: !!owner()?.id,
	}));
}

/** Round 4: the orders holding money for this customer or business account (their page's Held card). */
export function injectMoneyHeldQuery(owner: () => WalletOwnerRef | null) {
	const gateway = inject(OrdersGateway);
	return injectQuery(() => ({
		queryKey: [...ORDERS_KEY, 'money-held', owner()?.kind, owner()?.id],
		queryFn: () => firstValueFrom(gateway.moneyHeld(owner() as WalletOwnerRef)),
		enabled: !!owner()?.id,
	}));
}

export function injectOrderMoneyQuery(id: () => string | null) {
	const gateway = inject(OrdersGateway);
	return injectQuery(() => ({
		queryKey: [...ORDERS_KEY, 'money', id()],
		queryFn: () =>
			firstValueFrom(
				forkJoin({
					walletEntries: gateway.walletEntries(id() as string),
					paypalRefunds: gateway.paypalRefunds(id() as string),
					disputes: gateway.disputes(id() as string),
				}),
			),
		enabled: !!id(),
	}));
}

/** The create-order cart, priced by the server for the buyer and currency (oc01–oc03). */
export function injectAdminCartQuery(body: () => AdminCartWrite | null) {
	const gateway = inject(OrdersGateway);
	return injectQuery(() => ({
		queryKey: [...ORDERS_KEY, 'cart', body()],
		queryFn: () => firstValueFrom(gateway.cart(body() as AdminCartWrite)),
		enabled: !!body()?.lines.length,
		placeholderData: (previous: AdminCartView | undefined) => previous,
	}));
}

/**
 * Picture 11: the place each cart line would go from, read with the cart (the same body) and again whenever a card's
 * stock is read again. A failed read shows nothing: the places are a note for staff, never a condition of checkout.
 */
export function injectAdminCartPlacesQuery(body: () => AdminCartWrite | null) {
	const gateway = inject(OrdersGateway);
	return injectQuery(() => ({
		queryKey: [...ORDERS_KEY, 'cart', 'places', body()],
		queryFn: () => firstValueFrom(gateway.cartPlaces(body() as AdminCartWrite)),
		enabled: !!body()?.lines.length,
		placeholderData: (previous: AdminCartPlaces | undefined) => previous,
		retry: false,
	}));
}

/** Product cards priced for the buyer; a product the zone doesn't price comes greyed. */
export function injectAdminCardsQuery(query: () => Partial<AdminProductCardQuery>) {
	const gateway = inject(OrdersGateway);
	return injectQuery(() => ({
		queryKey: [...ORDERS_KEY, 'cards', query()],
		queryFn: () => firstValueFrom(gateway.cards(query())),
		placeholderData: (previous: { items: AdminProductCard[]; total: number } | undefined) => previous,
	}));
}

export function injectOrderCurrenciesQuery() {
	const gateway = inject(OrdersGateway);
	return injectQuery(() => ({
		queryKey: [...ORDERS_KEY, 'currencies'],
		queryFn: () => firstValueFrom(gateway.currencies()),
		staleTime: 5 * 60 * 1000,
	}));
}
