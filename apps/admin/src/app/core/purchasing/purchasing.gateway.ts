import { HttpClient, HttpContext, HttpParams } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';

import { injectQuery } from '@tanstack/angular-query-experimental';
import { firstValueFrom, Observable } from 'rxjs';

import { runtimeConfig } from '@core/config/runtime-config';
import { NO_PAGE_COVER } from '@core/interceptors/loader.interceptor';
import { QUIET_ERRORS } from '@core/interceptors/request-flags';

import type {
	DraftProductFromLine,
	GstHsnRates,
	GstRates,
	LabelSheetRequest,
	PurchaseCountMet,
	PurchaseEntry,
	PurchaseEntryRead,
	PurchaseEntryListQuery,
	PurchaseEntryListResponse,
	PurchaseEntryWrite,
	PurchaseGoodsCheck,
	PurchaseImportRequest,
	PurchaseImportResult,
	PurchaseItemOption,
	PurchaseOrder,
	PurchaseOrderListQuery,
	PurchaseOrderListResponse,
	PurchaseOrderSend,
	PurchaseOrderWrite,
	PurchasePlace,
	PurchasePost,
	PurchaseReceiveDraft,
	PurchaseReturn,
	PurchaseReturnListQuery,
	PurchaseReturnListResponse,
	PurchaseReturnSend,
	PurchaseReturnSettle,
	PurchaseReturnUndoChecks,
	PurchaseReturnUndoWrite,
	PurchaseReturnWrite,
	PurchaseReturnWriteOffChecks,
	PurchaseReturnWriteOffWrite,
	PurchaseTwoPlaces,
	PurchaseTwoPlacesQuery,
	PurchaseWarning,
	ReturnableLine,
	ReturnCreditNoteQuery,
	ReturnCreditNoteUse,
	Supplier,
	SupplierGstinCheck,
	SupplierListQuery,
	SupplierListResponse,
	SupplierPayment,
	SupplierPaymentWrite,
	SupplierPayByLaw,
	SupplierSummary,
	SupplierWrite,
	PurchaseDifference,
	PurchaseDifferenceQuery,
} from '@saha-textile/contracts';

/**
 * Writes explain their refusals in place (beside the GSTIN, on the line, in the popup), so the
 * global error toast stays out of them; each screen shows its own message.
 */
export const QUIET = { context: new HttpContext().set(QUIET_ERRORS, true) };

/** Query keys: a save refreshes every screen that shows the thing it changed. */
export const PURCHASING_KEYS = {
	suppliers: ['suppliers'] as const,
	entries: ['purchase-entries'] as const,
	orders: ['purchase-orders'] as const,
	returns: ['purchase-returns'] as const,
	stock: ['stock'] as const,
	/** §1: the locations purchase forms offer. */
	places: ['purchase-places'] as const,
};

/** One audit sentence on a document's Activity tab. */
export interface ActivityRow {
	id: string;
	at: string;
	actorName: string;
	action: string;
	text: string;
}

/** What posting will change (p09), worked out by the API from the entry as it stands. */
export interface PostPreview {
	numberPreview: string;
	intoStock: string;
	skus: number;
	damaged: string;
	missing: string;
	hasDamaged: boolean;
	hasMissing: boolean;
	costIntoStockINR: number | null;
	itcClaimable: boolean;
	dueOn: string;
	paymentTermsDays: number;
	warnings: PurchaseWarning[];
	totalINR: number;
	/** The posted stock counts that met these goods: what each had of them already, and what it didn't see. */
	counts: PurchaseCountMet[];
}

export interface DraftProductDefaults {
	categoryId: string;
	hsnCode: string | null;
	returnable: boolean;
	skuPrefix: string | null;
	skuNext: string | null;
}

/** Query-string parameters from a typed filter, dropping empty values. */
export function queryParams(values: object): HttpParams {
	let params = new HttpParams();
	for (const [key, value] of Object.entries(values)) {
		if (value === undefined || value === null || value === '') continue;
		params = params.set(key, String(value));
	}
	return params;
}

/** The shared admin table's paging and search, as the purchasing lists take them. */
export function tablePage(table: Record<string, unknown>): { page: number; pageSize: number; q?: string } {
	const search = typeof table['search'] === 'string' ? table['search'].trim() : '';
	return {
		page: Number(table['page']) || 1,
		pageSize: Math.min(Number(table['paginate']) || 30, 100),
		...(search ? { q: search } : {}),
	};
}

/** Suppliers, purchase entries, purchase orders and purchase returns (purchases and stock brief). */
@Injectable({ providedIn: 'root' })
export class PurchasingGateway {
	private readonly http = inject(HttpClient);
	private readonly api = (path: string) => `${runtimeConfig.apiUrl}/admin/${path}`;

	/** Brief 26 B12: posted bill lines whose HSN or GST rate differs from our product, for the CA. */
	differences(query: PurchaseDifferenceQuery): Observable<PurchaseDifference[]> {
		return this.http.get<PurchaseDifference[]>(this.api('purchases/entries/differences'), { params: { ...query } });
	}
	private readonly id = (value: string) => encodeURIComponent(value);

	/** §1 (7 Dec 2026): Deliver to, Received at and Sent from: the reader's locations that hold stock. */
	places(): Observable<PurchasePlace[]> {
		return this.http.get<PurchasePlace[]>(this.api('purchases/places'));
	}

	/* suppliers (s01–s03) */
	suppliers(query: Partial<SupplierListQuery>): Observable<SupplierListResponse> {
		return this.http.get<SupplierListResponse>(this.api('suppliers'), { params: queryParams(query) });
	}
	/** The GST rates in force on a day (RS-GST), for a bill line's rate. */
	gstRates(on: string): Observable<GstRates> {
		return this.http.get<GstRates>(this.api('accounts/gst/rates'), { params: { on } });
	}
	/** RS-HSN-RATES' entries in force on a bill's date: a line's default rate and our product's rate (B12). */
	hsnRates(on: string): Observable<GstHsnRates> {
		return this.http.get<GstHsnRates>(this.api('accounts/gst/hsn-rates'), { params: { on } });
	}

	supplier(id: string): Observable<Supplier> {
		return this.http.get<Supplier>(this.api(`suppliers/${this.id(id)}`));
	}
	supplierSummary(id: string): Observable<SupplierSummary> {
		return this.http.get<SupplierSummary>(this.api(`suppliers/${this.id(id)}/summary`));
	}
	/** The last day the law gives to pay each unpaid bill of a micro or small supplier; beside a bill, so quiet. */
	payByLaw(id: string): Observable<SupplierPayByLaw> {
		return this.http.get<SupplierPayByLaw>(this.api(`suppliers/${this.id(id)}/pay-by-law`), QUIET);
	}
	states(): Observable<Array<{ code: string; name: string }>> {
		return this.http.get<Array<{ code: string; name: string }>>(this.api('suppliers/states'));
	}
	checkGstin(gstin: string, excludeId: string | null): Observable<SupplierGstinCheck> {
		return this.http.get<SupplierGstinCheck>(this.api('suppliers/gstin-check'), {
			params: queryParams({ gstin, excludeId }),
			...QUIET,
		});
	}
	saveSupplier(id: string | null, body: SupplierWrite): Observable<Supplier> {
		return id
			? this.http.put<Supplier>(this.api(`suppliers/${this.id(id)}`), body, QUIET)
			: this.http.post<Supplier>(this.api('suppliers'), body, QUIET);
	}
	supplierActivity(id: string): Observable<ActivityRow[]> {
		return this.http.get<ActivityRow[]>(this.api(`suppliers/${this.id(id)}/activity`));
	}
	deleteSupplier(id: string): Observable<void> {
		return this.http.delete<void>(this.api(`suppliers/${this.id(id)}`), QUIET);
	}

	/* items for lines (p03–p05, p13) */
	searchItems(q: string, supplierId: string | null, forOrders = false): Observable<PurchaseItemOption[]> {
		return this.http.get<PurchaseItemOption[]>(
			this.api(forOrders ? 'purchase-orders/items/search' : 'purchases/items/search'),
			{
				params: queryParams({ q, supplierId, limit: 8 }),
			},
		);
	}
	variantGrid(productId: string, supplierId: string | null): Observable<PurchaseItemOption[]> {
		return this.http.get<PurchaseItemOption[]>(
			this.api(`purchases/items/products/${this.id(productId)}/variants`),
			{
				params: queryParams({ supplierId }),
			},
		);
	}
	itemsByVariant(variantIds: readonly string[], supplierId: string | null): Observable<PurchaseItemOption[]> {
		return this.http.get<PurchaseItemOption[]>(this.api('purchases/items/by-variants'), {
			params: queryParams({ ids: variantIds.join(','), supplierId }),
		});
	}
	importRows(body: PurchaseImportRequest): Observable<PurchaseImportResult> {
		return this.http.post<PurchaseImportResult>(this.api('purchases/items/import'), body, QUIET);
	}
	draftProductDefaults(categoryId: string): Observable<DraftProductDefaults> {
		return this.http.get<DraftProductDefaults>(this.api('purchases/items/draft-product-defaults'), {
			params: queryParams({ categoryId }),
		});
	}
	createDraftProduct(body: DraftProductFromLine): Observable<PurchaseItemOption> {
		return this.http.post<PurchaseItemOption>(this.api('purchases/items/draft-product'), body, QUIET);
	}

	/* purchase entries (p01–p12) */
	entries(query: Partial<PurchaseEntryListQuery>): Observable<PurchaseEntryListResponse> {
		return this.http.get<PurchaseEntryListResponse>(this.api('purchases/entries'), { params: queryParams(query) });
	}
	/** The entry with where a late one was booked (A-21). */
	entry(id: string): Observable<PurchaseEntryRead> {
		return this.http.get<PurchaseEntryRead>(this.api(`purchases/entries/${this.id(id)}`));
	}
	saveEntry(id: string | null, body: PurchaseEntryWrite): Observable<PurchaseEntry> {
		return id
			? this.http.put<PurchaseEntry>(this.api(`purchases/entries/${this.id(id)}`), body, QUIET)
			: this.http.post<PurchaseEntry>(this.api('purchases/entries'), body, QUIET);
	}
	deleteEntry(id: string): Observable<void> {
		return this.http.delete<void>(this.api(`purchases/entries/${this.id(id)}`), QUIET);
	}
	checkGoods(id: string, body: PurchaseGoodsCheck): Observable<PurchaseEntry> {
		return this.http.post<PurchaseEntry>(this.api(`purchases/entries/${this.id(id)}/goods-check`), body, QUIET);
	}
	/** Where a bill of these days would go; null for a day that may not be entered. */
	twoPlaces(query: PurchaseTwoPlacesQuery): Observable<PurchaseTwoPlaces | null> {
		return this.http.get<PurchaseTwoPlaces | null>(this.api('purchases/entries/two-places'), {
			params: queryParams(query),
			// Asked at every pick: it neither covers the form nor says that it failed.
			context: new HttpContext().set(QUIET_ERRORS, true).set(NO_PAGE_COVER, true),
		});
	}
	/** `counted`: the answer for goods that came on the day of a stock count; null before it is asked. */
	postPreview(id: string, counted: boolean | null = null): Observable<PostPreview> {
		return this.http.get<PostPreview>(this.api(`purchases/entries/${this.id(id)}/post-preview`), {
			...QUIET,
			params: counted === null ? {} : { counted },
		});
	}
	post(id: string, body: PurchasePost): Observable<PurchaseEntry> {
		return this.http.post<PurchaseEntry>(this.api(`purchases/entries/${this.id(id)}/post`), body, QUIET);
	}
	voidEntry(id: string, reason: string): Observable<PurchaseEntry> {
		return this.http.post<PurchaseEntry>(this.api(`purchases/entries/${this.id(id)}/void`), { reason }, QUIET);
	}
	payments(id: string): Observable<SupplierPayment[]> {
		return this.http.get<SupplierPayment[]>(this.api(`purchases/entries/${this.id(id)}/payments`));
	}
	recordPayment(id: string, body: SupplierPaymentWrite): Observable<PurchaseEntry> {
		return this.http.post<PurchaseEntry>(this.api(`purchases/entries/${this.id(id)}/payments`), body, QUIET);
	}
	reversePayment(id: string, paymentId: string, reason: string): Observable<PurchaseEntry> {
		return this.http.post<PurchaseEntry>(
			this.api(`purchases/entries/${this.id(id)}/payments/${this.id(paymentId)}/reverse`),
			{ reason },
			QUIET,
		);
	}
	/** The goods receipt for a purchase entry (p01 "Print goods receipt"). */
	entryReceiptPdf(id: string): Observable<Blob> {
		return this.http.get(this.api(`purchases/entries/${this.id(id)}/receipt-pdf`), {
			responseType: 'blob',
			...QUIET,
		});
	}
	entryActivity(id: string): Observable<ActivityRow[]> {
		return this.http.get<ActivityRow[]>(this.api(`purchases/entries/${this.id(id)}/activity`));
	}

	/* purchase orders (po01–po05) */
	orders(query: Partial<PurchaseOrderListQuery>): Observable<PurchaseOrderListResponse> {
		return this.http.get<PurchaseOrderListResponse>(this.api('purchase-orders'), { params: queryParams(query) });
	}
	order(id: string): Observable<PurchaseOrder> {
		return this.http.get<PurchaseOrder>(this.api(`purchase-orders/${this.id(id)}`));
	}
	saveOrder(id: string | null, body: PurchaseOrderWrite): Observable<PurchaseOrder> {
		return id
			? this.http.put<PurchaseOrder>(this.api(`purchase-orders/${this.id(id)}`), body, QUIET)
			: this.http.post<PurchaseOrder>(this.api('purchase-orders'), body, QUIET);
	}
	deleteOrder(id: string): Observable<void> {
		return this.http.delete<void>(this.api(`purchase-orders/${this.id(id)}`), QUIET);
	}
	copyOrder(id: string): Observable<PurchaseOrder> {
		return this.http.post<PurchaseOrder>(this.api(`purchase-orders/${this.id(id)}/copy`), {}, QUIET);
	}
	sendOrder(id: string, body: PurchaseOrderSend): Observable<PurchaseOrder> {
		return this.http.post<PurchaseOrder>(this.api(`purchase-orders/${this.id(id)}/send`), body, QUIET);
	}
	closeOrder(id: string, reason: string): Observable<PurchaseOrder> {
		return this.http.post<PurchaseOrder>(this.api(`purchase-orders/${this.id(id)}/close`), { reason }, QUIET);
	}
	cancelOrder(id: string, reason: string): Observable<PurchaseOrder> {
		return this.http.post<PurchaseOrder>(this.api(`purchase-orders/${this.id(id)}/cancel`), { reason }, QUIET);
	}
	receiveDraft(id: string): Observable<PurchaseReceiveDraft> {
		return this.http.get<PurchaseReceiveDraft>(this.api(`purchase-orders/${this.id(id)}/receive-draft`));
	}
	orderPdf(id: string): Observable<Blob> {
		return this.http.get(this.api(`purchase-orders/${this.id(id)}/pdf`), { responseType: 'blob' });
	}
	orderActivity(id: string): Observable<ActivityRow[]> {
		return this.http.get<ActivityRow[]>(this.api(`purchase-orders/${this.id(id)}/activity`));
	}

	/* purchase returns (r01–r04) */
	returns(query: Partial<PurchaseReturnListQuery>): Observable<PurchaseReturnListResponse> {
		return this.http.get<PurchaseReturnListResponse>(this.api('purchase-returns'), { params: queryParams(query) });
	}
	returnDoc(id: string): Observable<PurchaseReturn> {
		return this.http.get<PurchaseReturn>(this.api(`purchase-returns/${this.id(id)}`));
	}
	returnsForEntry(entryId: string): Observable<PurchaseReturn[]> {
		return this.http.get<PurchaseReturn[]>(this.api(`purchase-returns/for-entry/${this.id(entryId)}`));
	}
	returnable(
		entryId: string,
		kind: PurchaseReturn['kind'],
		holdId: string | null,
		excludeReturnId: string | null,
		/** §1: what can go back from this location (the return's Sent from). */
		locationId: string | null = null,
	): Observable<ReturnableLine[]> {
		return this.http.get<ReturnableLine[]>(this.api('purchase-returns/returnable'), {
			params: queryParams({ entryId, kind, holdId, excludeReturnId, locationId }),
		});
	}
	saveReturn(id: string | null, body: PurchaseReturnWrite): Observable<PurchaseReturn> {
		return id
			? this.http.put<PurchaseReturn>(this.api(`purchase-returns/${this.id(id)}`), body, QUIET)
			: this.http.post<PurchaseReturn>(this.api('purchase-returns'), body, QUIET);
	}
	deleteReturn(id: string): Observable<void> {
		return this.http.delete<void>(this.api(`purchase-returns/${this.id(id)}`), QUIET);
	}
	sendReturn(id: string, body: PurchaseReturnSend): Observable<PurchaseReturn> {
		return this.http.post<PurchaseReturn>(this.api(`purchase-returns/${this.id(id)}/send`), body, QUIET);
	}
	/** What a supplier's credit note already settles, by its number and own date. */
	returnCreditNote(id: string, query: ReturnCreditNoteQuery): Observable<ReturnCreditNoteUse> {
		return this.http.get<ReturnCreditNoteUse>(this.api(`purchase-returns/${this.id(id)}/credit-note`), {
			params: { ...query },
			...QUIET,
		});
	}
	settleReturn(id: string, body: PurchaseReturnSettle): Observable<PurchaseReturn> {
		return this.http.post<PurchaseReturn>(this.api(`purchase-returns/${this.id(id)}/settle`), body, QUIET);
	}
	/** B7-ED5: what cancelling a sent return checks, for the day the books would date it. */
	returnUndoChecks(id: string, on: string): Observable<PurchaseReturnUndoChecks> {
		return this.http.get<PurchaseReturnUndoChecks>(this.api(`purchase-returns/${this.id(id)}/undo`), {
			params: { on },
		});
	}
	/** B7-ED5: cancel a sent return with nothing settled; the pop-up words its own refusals. */
	undoReturn(id: string, body: PurchaseReturnUndoWrite): Observable<PurchaseReturn> {
		return this.http.post<PurchaseReturn>(this.api(`purchase-returns/${this.id(id)}/undo`), body, QUIET);
	}
	/** What writing off a goods check's return, or undoing that, changes today. */
	returnWriteOffChecks(id: string): Observable<PurchaseReturnWriteOffChecks> {
		return this.http.get<PurchaseReturnWriteOffChecks>(
			this.api(`purchase-returns/${this.id(id)}/write-off`),
			QUIET,
		);
	}
	/** "The supplier will not take them back"; the pop-up words its own refusals, as for its undo. */
	writeOffReturn(id: string, body: PurchaseReturnWriteOffWrite): Observable<PurchaseReturn> {
		return this.http.post<PurchaseReturn>(this.api(`purchase-returns/${this.id(id)}/write-off`), body, QUIET);
	}
	undoReturnWriteOff(id: string, body: PurchaseReturnWriteOffWrite): Observable<PurchaseReturn> {
		return this.http.post<PurchaseReturn>(this.api(`purchase-returns/${this.id(id)}/write-off/undo`), body, QUIET);
	}
	/** The debit note or the delivery challan of a sent return (r04). */
	returnPdf(id: string, document: 'debit-note' | 'challan'): Observable<Blob> {
		return this.http.get(this.api(`purchase-returns/${this.id(id)}/${document}-pdf`), {
			responseType: 'blob',
			...QUIET,
		});
	}
	/** A sheet of barcode labels (l01), drawn to the sheet's exact sizes. */
	labelsPdf(body: LabelSheetRequest): Observable<Blob> {
		return this.http.post(this.api('purchases/labels/pdf'), body, { responseType: 'blob', ...QUIET });
	}
	returnActivity(id: string): Observable<ActivityRow[]> {
		return this.http.get<ActivityRow[]>(this.api(`purchase-returns/${this.id(id)}/activity`));
	}
}

export function injectSuppliersQuery(query: () => Partial<SupplierListQuery>) {
	const gateway = inject(PurchasingGateway);
	return injectQuery(() => ({
		queryKey: [...PURCHASING_KEYS.suppliers, 'list', query()],
		queryFn: () => firstValueFrom(gateway.suppliers(query())),
	}));
}

export function injectSupplierSummaryQuery(id: () => string | null) {
	const gateway = inject(PurchasingGateway);
	return injectQuery(() => ({
		queryKey: [...PURCHASING_KEYS.suppliers, 'summary', id()],
		queryFn: () => firstValueFrom(gateway.supplierSummary(id() ?? '')),
		enabled: Boolean(id()),
	}));
}

export function injectEntriesQuery(query: () => Partial<PurchaseEntryListQuery>) {
	const gateway = inject(PurchasingGateway);
	return injectQuery(() => ({
		queryKey: [...PURCHASING_KEYS.entries, 'list', query()],
		queryFn: () => firstValueFrom(gateway.entries(query())),
	}));
}

export function injectOrdersQuery(query: () => Partial<PurchaseOrderListQuery>) {
	const gateway = inject(PurchasingGateway);
	return injectQuery(() => ({
		queryKey: [...PURCHASING_KEYS.orders, 'list', query()],
		queryFn: () => firstValueFrom(gateway.orders(query())),
	}));
}

export function injectReturnsQuery(query: () => Partial<PurchaseReturnListQuery>) {
	const gateway = inject(PurchasingGateway);
	return injectQuery(() => ({
		queryKey: [...PURCHASING_KEYS.returns, 'list', query()],
		queryFn: () => firstValueFrom(gateway.returns(query())),
	}));
}
