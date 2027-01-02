import { Inject, Injectable } from '@nestjs/common';
import type { FileImportKind } from '@saha-textile/contracts';
import {
	type AdjustmentRequestRepository,
	type AdminOrderRepository,
	type BankRepository,
	type CashMoveRepository,
	type CashRepository,
	type CreditNoteRepository,
	type DebitNoteRepository,
	type EDocRepository,
	type EmployeeRepository,
	type ExpenseBillRepository,
	type FileImportRepository,
	type FixedAssetRepository,
	type GeneralLedgerRepository,
	type GovCorrectionRepository,
	type LocationRepository,
	type OrderReturnRepository,
	type PaperBookRepository,
	type PaymentDisputeRepository,
	type PaymentVoucherRepository,
	placesOf,
	type PurchaseEntryRepository,
	type PurchaseOrderRepository,
	type PurchaseReturnRepository,
	type RefundVoucherRepository,
	type SelfInvoiceRepository,
	type SettlementRepository,
	type StockCountRepository,
	type StockOutNoteRepository,
	type TaxInvoiceRepository,
	type TransferRepository,
} from '@saha-textile/core-domain';

import { codedRefusal } from '../common/coded-refusal';
import {
	ADJUSTMENT_REQUEST_REPOSITORY,
	ADMIN_ORDER_REPOSITORY,
	BANK_REPOSITORY,
	CASH_MOVE_REPOSITORY,
	CASH_REPOSITORY,
	CREDIT_NOTE_REPOSITORY,
	DEBIT_NOTE_REPOSITORY,
	EDOC_REPOSITORY,
	EMPLOYEE_REPOSITORY,
	EXPENSE_BILL_REPOSITORY,
	FILE_IMPORT_REPOSITORY,
	FIXED_ASSET_REPOSITORY,
	GENERAL_LEDGER_REPOSITORY,
	GOV_CORRECTION_REPOSITORY,
	LOCATION_REPOSITORY,
	ORDER_RETURN_REPOSITORY,
	PAPER_BOOK_REPOSITORY,
	PAYMENT_DISPUTE_REPOSITORY,
	PAYMENT_VOUCHER_REPOSITORY,
	PURCHASE_ENTRY_REPOSITORY,
	PURCHASE_ORDER_REPOSITORY,
	PURCHASE_RETURN_REPOSITORY,
	REFUND_VOUCHER_REPOSITORY,
	SELF_INVOICE_REPOSITORY,
	SETTLEMENT_REPOSITORY,
	STOCK_COUNT_REPOSITORY,
	STOCK_OUT_NOTE_REPOSITORY,
	TAX_INVOICE_REPOSITORY,
	TRANSFER_REPOSITORY,
} from '../infra/tokens';
import { missingBody } from '../purchasing/purchasing-refusals';
import type { PlaceKind } from './place.decorator';

/** A record's locations: one for most, several for a split order or a transfer, none for a record not placed yet. */
export type PlacesOfRecord = readonly (string | null)[];

export interface PlaceResolver {
	/**
	 * The record's own locations from its id; `undefined` when there is no such record. `params` are the route's
	 * other path values, for a record that sits under another (a stock-out note under its order).
	 */
	locate(id: string, params: Record<string, unknown>): Promise<PlacesOfRecord | undefined>;
	/** The not-found body, the same for a record that does not exist and one outside the person's reach. */
	missing(): { readonly issues: readonly object[] };
}

/** A not-found body carrying the kind's own code, as the kind's routes already answer a missing record. */
const coded = (code: string) => () => ({ ...codedRefusal(code, code, 'id'), message: code });

/** One location, or none yet. */
const one = (locationId: string | null | undefined): PlacesOfRecord => [locationId ?? null];

/** What a file of each kind is brought in for. */
const IMPORT_PLACE = { parcels: 'expenseBill' } as const satisfies Record<FileImportKind, PlaceKind>;

/** Distinct locations, in order; an empty list for a record with none. */
const distinct = (ids: readonly (string | null | undefined)[]): PlacesOfRecord => [
	...new Set(ids.filter((id): id is string => !!id)),
];

/** The record's locations when it was found, else `undefined`. */
const found = <T>(record: T | null, places: (record: T) => PlacesOfRecord): PlacesOfRecord | undefined =>
	record ? places(record) : undefined;

/**
 * One resolver per record kind (the place guard, Users and Roles round 3): from a record's id to the location or
 * locations it belongs to. This is the ONLY place that knows which field holds a record's location; the guard asks
 * it and applies core's `placeVerdict`. `PlaceKind` is a closed list, so a kind added to it without a resolver here
 * does not compile.
 */
@Injectable()
export class PlaceResolvers {
	private readonly byKind: Readonly<Record<PlaceKind, PlaceResolver>>;

	constructor(
		@Inject(ADMIN_ORDER_REPOSITORY) orders: Pick<AdminOrderRepository, 'findById'>,
		@Inject(STOCK_OUT_NOTE_REPOSITORY) notes: Pick<StockOutNoteRepository, 'get'>,
		@Inject(TAX_INVOICE_REPOSITORY) invoices: Pick<TaxInvoiceRepository, 'get'>,
		@Inject(ORDER_RETURN_REPOSITORY) orderReturns: Pick<OrderReturnRepository, 'get'>,
		@Inject(CREDIT_NOTE_REPOSITORY) creditNotes: Pick<CreditNoteRepository, 'get'>,
		@Inject(DEBIT_NOTE_REPOSITORY) debitNotes: Pick<DebitNoteRepository, 'get'>,
		@Inject(REFUND_VOUCHER_REPOSITORY) refundVouchers: Pick<RefundVoucherRepository, 'get'>,
		@Inject(PAYMENT_DISPUTE_REPOSITORY) disputes: Pick<PaymentDisputeRepository, 'get'>,
		@Inject(EDOC_REPOSITORY) eDocuments: Pick<EDocRepository, 'findById'>,
		@Inject(PURCHASE_ORDER_REPOSITORY) purchaseOrders: Pick<PurchaseOrderRepository, 'findById'>,
		@Inject(PURCHASE_ENTRY_REPOSITORY) entries: Pick<PurchaseEntryRepository, 'findById'>,
		@Inject(PURCHASE_RETURN_REPOSITORY) purchaseReturns: Pick<PurchaseReturnRepository, 'findById'>,
		@Inject(STOCK_COUNT_REPOSITORY) counts: Pick<StockCountRepository, 'findById'>,
		@Inject(ADJUSTMENT_REQUEST_REPOSITORY) adjustments: Pick<AdjustmentRequestRepository, 'findById'>,
		@Inject(TRANSFER_REPOSITORY) transfers: Pick<TransferRepository, 'get'>,
		@Inject(EXPENSE_BILL_REPOSITORY) expenseBills: Pick<ExpenseBillRepository, 'get'>,
		@Inject(PAYMENT_VOUCHER_REPOSITORY) paymentVouchers: Pick<PaymentVoucherRepository, 'get'>,
		@Inject(SELF_INVOICE_REPOSITORY) selfInvoices: Pick<SelfInvoiceRepository, 'get'>,
		@Inject(FIXED_ASSET_REPOSITORY) assets: Pick<FixedAssetRepository, 'get'>,
		@Inject(GOV_CORRECTION_REPOSITORY) corrections: Pick<GovCorrectionRepository, 'get'>,
		@Inject(CASH_REPOSITORY) cash: Pick<CashRepository, 'box' | 'sheet' | 'claim'>,
		@Inject(CASH_MOVE_REPOSITORY) cashMoves: Pick<CashMoveRepository, 'get'>,
		@Inject(BANK_REPOSITORY) banks: Pick<BankRepository, 'get'>,
		@Inject(GENERAL_LEDGER_REPOSITORY) books: Pick<GeneralLedgerRepository, 'getVoucher'>,
		@Inject(EMPLOYEE_REPOSITORY) employees: Pick<EmployeeRepository, 'get'>,
		@Inject(SETTLEMENT_REPOSITORY) settlements: Pick<SettlementRepository, 'get'>,
		@Inject(LOCATION_REPOSITORY) locations: Pick<LocationRepository, 'list'>,
		@Inject(PAPER_BOOK_REPOSITORY) paperBooks: Pick<PaperBookRepository, 'get'>,
		@Inject(FILE_IMPORT_REPOSITORY) fileImports: Pick<FileImportRepository, 'find'>,
	) {
		/** An order belongs to every location it goes from (a split order: each note's and invoice's location). */
		const orderAt = async (id: string) => found(await orders.findById(id), (order) => placesOf(order));
		const invoiceAt = async (id: string) => found(await invoices.get(id), (invoice) => one(invoice.locationId));
		const creditNoteAt = async (id: string) => found(await creditNotes.get(id), (note) => one(note.locationId));
		const debitNoteAt = async (id: string) => found(await debitNotes.get(id), (note) => one(note.locationId));
		const transferAt = async (id: string) =>
			found(await transfers.get(id), (transfer) => distinct([transfer.fromLocationId, transfer.toLocationId]));

		this.byKind = {
			order: { locate: orderAt, missing: () => codedRefusal('order_missing', 'That order does not exist', 'id') },
			stockOutNote: {
				// A note of another order is no note of this one.
				locate: async (id, params) => {
					const note = await notes.get(id);
					const orderId = params['id'];
					return note && (typeof orderId !== 'string' || note.orderId === orderId)
						? one(note.locationId)
						: undefined;
				},
				missing: coded('stock_out_note_not_found'),
			},
			taxInvoice: { locate: invoiceAt, missing: coded('invoice_not_found') },
			orderReturn: {
				// A return is of one tax invoice, so it belongs where that invoice was made; an older return whose
				// invoice is gone falls back to its order's locations. A-73: and to the store its pieces arrived at.
				locate: async (id) => {
					const entry = await orderReturns.get(id);
					if (!entry) return undefined;
					const own = (await invoiceAt(entry.invoiceId)) ?? (await orderAt(entry.orderId)) ?? [];
					return entry.receivedAtLocationId ? [...own, entry.receivedAtLocationId] : own;
				},
				missing: coded('return_not_found'),
			},
			creditNote: { locate: creditNoteAt, missing: coded('credit_note_not_found') },
			debitNote: { locate: debitNoteAt, missing: coded('debit_note_not_found') },
			refundVoucher: {
				locate: async (id) => found(await refundVouchers.get(id), (voucher) => one(voucher.locationId)),
				missing: coded('refund_voucher_not_found'),
			},
			paymentDispute: {
				locate: async (id) => found(await disputes.get(id), (dispute) => one(dispute.locationId)),
				missing: coded('payment_dispute_not_found'),
			},
			eDocument: {
				// An e-invoice or e-way bill belongs where its document does; a transfer's challan to both ends.
				locate: async (id) => {
					const doc = await eDocuments.findById(id);
					if (!doc) return undefined;
					const own =
						doc.documentType === 'taxInvoice'
							? await invoiceAt(doc.documentId)
							: doc.documentType === 'creditNote'
								? await creditNoteAt(doc.documentId)
								: doc.documentType === 'debitNote'
									? await debitNoteAt(doc.documentId)
									: await transferAt(doc.documentId);
					return own ?? (doc.orderId ? await orderAt(doc.orderId) : undefined) ?? [];
				},
				missing: coded('ewb_not_found'),
			},
			purchaseOrder: {
				locate: async (id) =>
					found(await purchaseOrders.findById(id), (order) => one(order.deliverToLocationId)),
				missing: () => missingBody('Purchase order'),
			},
			purchaseEntry: {
				locate: async (id) => found(await entries.findById(id), (entry) => one(entry.locationId)),
				missing: () => missingBody('Purchase entry'),
			},
			purchaseReturn: {
				locate: async (id) => found(await purchaseReturns.findById(id), (doc) => one(doc.locationId)),
				missing: () => missingBody('Purchase return'),
			},
			stockCount: {
				// A count with no location of its own counts EVERY location, so it belongs to all of them.
				locate: async (id) => {
					const count = await counts.findById(id);
					if (!count) return undefined;
					if (count.locationId) return [count.locationId];
					return (await locations.list())
						.filter((location) => location.active)
						.map((location) => location.id);
				},
				missing: () => missingBody('Stock count'),
			},
			adjustmentRequest: {
				locate: async (id) => found(await adjustments.findById(id), (request) => one(request.locationId)),
				missing: () => missingBody('Adjustment'),
			},
			// The sender and the receiver each have their own steps; the service checks which end a step belongs to.
			transfer: { locate: transferAt, missing: coded('transfer_not_found') },
			expenseBill: {
				locate: async (id) => found(await expenseBills.get(id), (bill) => one(bill.locationId)),
				missing: coded('expense_bill_not_found'),
			},
			// A file belongs where the record it is brought in for does.
			fileImport: {
				locate: async (id) => {
					const file = await fileImports.find(id);
					return file ? this.byKind[IMPORT_PLACE[file.kind]].locate(file.placeId, {}) : undefined;
				},
				missing: coded('import_not_found'),
			},
			paymentVoucher: {
				locate: async (id) => found(await paymentVouchers.get(id), (voucher) => one(voucher.locationId)),
				missing: coded('payment_voucher_not_found'),
			},
			selfInvoice: {
				locate: async (id) => found(await selfInvoices.get(id), (invoice) => one(invoice.locationId)),
				missing: coded('self_invoice_not_found'),
			},
			fixedAsset: {
				locate: async (id) => found(await assets.get(id), (asset) => one(asset.locationId)),
				missing: coded('fixed_asset_not_found'),
			},
			govCorrection: {
				locate: async (id) => found(await corrections.get(id), (correction) => one(correction.locationId)),
				missing: coded('gov_correction_not_found'),
			},
			cashBox: {
				locate: async (id) => found(await cash.box(id), (box) => one(box.locationId)),
				missing: coded('cash_box_not_found'),
			},
			cashSheet: {
				locate: async (id) => found(await cash.sheet(id), (sheet) => one(sheet.locationId)),
				missing: coded('cash_sheet_not_found'),
			},
			// Cash on its way belongs to the location that sent it and the one that takes it in.
			cashMove: {
				locate: async (id) =>
					found(await cashMoves.get(id), (move) => distinct([move.locationId, move.toLocationId])),
				missing: coded('cash_move_not_found'),
			},
			cashClaim: {
				locate: async (id) => found(await cash.claim(id), (claim) => one(claim.locationId)),
				missing: coded('expense_claim_not_found'),
			},
			// A bank account belongs to the locations it is used at; one linked to none is the whole company's.
			bankAccount: {
				locate: async (id) =>
					found(await banks.get(id), (account) => distinct([account.locationId, ...account.locationIds])),
				missing: coded('bank_account_not_found'),
			},
			// A voucher belongs to every location one of its lines is booked at.
			voucher: {
				locate: async (id) =>
					found(await books.getVoucher(id), (voucher) =>
						distinct(voucher.lines.map((line) => line.locationId)),
					),
				missing: coded('voucher_not_found'),
			},
			employee: {
				locate: async (id) => found(await employees.get(id), (employee) => one(employee.locationId)),
				missing: coded('employee_not_found'),
			},
			settlement: {
				locate: async (id) => found(await settlements.get(id), (settlement) => one(settlement.locationId)),
				missing: coded('settlement_not_found'),
			},
			paperBook: {
				locate: async (id) => found(await paperBooks.get(id), (book) => one(book.locationId)),
				missing: coded('paper_book_not_found'),
			},
		};
	}

	of(kind: PlaceKind): PlaceResolver {
		return this.byKind[kind];
	}
}
