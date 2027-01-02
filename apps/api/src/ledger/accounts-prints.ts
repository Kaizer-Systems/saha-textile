import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { AccountsListTab, DocumentKind } from '@saha-textile/contracts';
import type {
	AdjustmentRequestRepository,
	AdminOrderRepository,
	CreditNoteRepository,
	DebitNoteRepository,
	OrderPaymentRepository,
	PaymentVoucherRepository,
	RefundVoucherRepository,
	SelfInvoiceRepository,
} from '@saha-textile/core-domain';

import { creditNoteData, debitNoteData } from '../documents/credit-note-print';
import { notePaymentLine } from '../documents/payment-line';
import type { DocumentData } from '../documents/document-data';
import { DocumentFormatsService, issuedMoment } from '../documents/document-formats.service';
import { orderReceiptData } from '../documents/record-prints';
import { refundVoucherData } from '../documents/refund-voucher-print';
import { paymentVoucherData, selfInvoiceData } from '../documents/self-invoice-print';
import {
	ADJUSTMENT_REQUEST_REPOSITORY,
	ADMIN_ORDER_REPOSITORY,
	CREDIT_NOTE_REPOSITORY,
	DEBIT_NOTE_REPOSITORY,
	ORDER_PAYMENT_REPOSITORY,
	PAYMENT_VOUCHER_REPOSITORY,
	REFUND_VOUCHER_REPOSITORY,
	SELF_INVOICE_REPOSITORY,
} from '../infra/tokens';
import { stockAdjustmentData } from '../purchasing/stock-adjustment-pages';
import { accountsRefusal } from './accounts-refusal';
import { LedgerService } from './ledger.service';
import { TdsService } from './tds.service';

type Seller = DocumentData['seller'];

/**
 * The document each tab prints; journal and contra vouchers have no print of their own. Each page prints on its own
 * document's format: on the debit notes tab an extra charge is a supplementary invoice (Order to Invoice brief,
 * picture 24), and on both notes tabs a commercial one a commercial note (date rules, QG), on that format.
 */
const KINDS: Partial<Record<AccountsListTab, DocumentKind>> = {
	receipts: 'receipt',
	paymentVouchers: 'paymentVoucher',
	creditNotes: 'creditNote',
	debitNotes: 'debitNote',
	refundVouchers: 'refundVoucher',
	selfInvoices: 'selfInvoice',
	stockAdjustments: 'stockAdjustment',
};

/**
 * The picks bar's Print (accounts brief A1): the picked documents of one tab in one PDF, each from a new page, in the
 * order picked, on the tab's document format. A pick with no print (a draft, a request still waiting, a receipt made
 * by hand) is left out; when nothing is left the request is refused.
 */
@Injectable()
export class AccountsPrints {
	constructor(
		@Inject(DocumentFormatsService)
		private readonly formats: Pick<
			DocumentFormatsService,
			'seller' | 'sellerOf' | 'renderEachActive' | 'issuedReceipt' | 'homeCountry'
		>,
		@Inject(ORDER_PAYMENT_REPOSITORY)
		private readonly payments: Pick<OrderPaymentRepository, 'findById' | 'listByOrder'>,
		@Inject(ADMIN_ORDER_REPOSITORY) private readonly orders: Pick<AdminOrderRepository, 'findById'>,
		@Inject(PAYMENT_VOUCHER_REPOSITORY) private readonly paymentVouchers: Pick<PaymentVoucherRepository, 'get'>,
		@Inject(CREDIT_NOTE_REPOSITORY) private readonly creditNotes: Pick<CreditNoteRepository, 'get'>,
		@Inject(DEBIT_NOTE_REPOSITORY) private readonly debitNotes: Pick<DebitNoteRepository, 'get'>,
		@Inject(REFUND_VOUCHER_REPOSITORY) private readonly refunds: Pick<RefundVoucherRepository, 'get'>,
		@Inject(SELF_INVOICE_REPOSITORY) private readonly selfInvoices: Pick<SelfInvoiceRepository, 'get'>,
		@Inject(ADJUSTMENT_REQUEST_REPOSITORY)
		private readonly adjustments: Pick<AdjustmentRequestRepository, 'findById'>,
		@Inject(TdsService) private readonly tds: Pick<TdsService, 'ofVoucher'>,
		@Inject(LedgerService) private readonly ledger: Pick<LedgerService, 'ledgerName'>,
	) {}

	async picked(tab: AccountsListTab, ids: readonly string[]): Promise<{ fileName: string; data: Uint8Array }> {
		if (!KINDS[tab]) throw new BadRequestException(accountsRefusal('list_has_no_print'));
		// Locations brief §9b: each document prints its own location's details, even printed together.
		const pages = (await Promise.all(ids.map((id) => this.dataOf(tab, id)))).filter(
			(page): page is DocumentData => page !== null,
		);
		const [first, ...rest] = pages;
		if (!first) throw new NotFoundException(accountsRefusal('nothing_to_print'));
		return {
			fileName: `${tab}-${pages.length}.pdf`,
			data: await this.formats.renderEachActive([first, ...rest]),
		};
	}

	/** §9b: a document's own seller details (its location, registration and the day it was issued). */
	private sellerOf(
		doc: DocumentKind,
		row: {
			id: string;
			number: string | null;
			locationId?: string | null;
			gstRegistrationId?: string | null;
			issuedAt?: string | null;
			createdAt: string;
			date?: string | null;
		},
	): Promise<Seller> {
		return this.formats.sellerOf({
			doc,
			id: row.id,
			locationId: row.locationId ?? null,
			registrationId: row.gstRegistrationId ?? null,
			issuedAt: issuedMoment(row),
			day: row.date ?? null,
		});
	}

	private async dataOf(tab: AccountsListTab, id: string): Promise<DocumentData | null> {
		switch (tab) {
			case 'receipts': {
				const payment = await this.payments.findById(id);
				const order = payment?.receiptNumber ? await this.orders.findById(payment.orderId) : null;
				if (!payment || !order) return null;
				const seller = await this.formats.sellerOf({
					doc: 'receipt',
					id: payment.id,
					locationId: order.shipsFromLocationId ?? null,
					issuedAt: payment.recordedAt,
				});
				return orderReceiptData(
					order,
					payment,
					seller,
					await this.formats.homeCountry(),
					await this.formats.issuedReceipt(payment.receiptNumber, payment.id),
				);
			}
			case 'paymentVouchers': {
				const voucher = await this.paymentVouchers.get(id);
				return voucher
					? paymentVoucherData(
							voucher,
							await this.sellerOf('paymentVoucher', voucher),
							await this.tds.ofVoucher(voucher),
							await this.ledger.ledgerName(voucher.paidFromLedgerId),
						)
					: null;
			}
			case 'creditNotes': {
				const note = await this.creditNotes.get(id);
				return note?.number ? creditNoteData(note, await this.sellerOf('creditNote', note)) : null;
			}
			case 'debitNotes': {
				const note = await this.debitNotes.get(id);
				return note
					? debitNoteData(
							note,
							await this.sellerOf('debitNote', note),
							await notePaymentLine(note, { orders: this.orders, payments: this.payments }),
						)
					: null;
			}
			case 'refundVouchers': {
				const voucher = await this.refunds.get(id);
				return voucher ? refundVoucherData(voucher, await this.sellerOf('refundVoucher', voucher)) : null;
			}
			case 'selfInvoices': {
				const invoice = await this.selfInvoices.get(id);
				return invoice?.number ? selfInvoiceData(invoice, await this.sellerOf('selfInvoice', invoice)) : null;
			}
			default: {
				// Only stock adjustments are left: the tabs without a format were refused above.
				const adjustment = await this.adjustments.findById(id);
				return adjustment?.number && adjustment.kind === 'adjustment'
					? stockAdjustmentData(
							adjustment,
							await this.sellerOf('stockAdjustment', {
								...adjustment,
								number: adjustment.number,
								issuedAt: adjustment.decidedAt,
								createdAt: adjustment.requestedAt,
							}),
						)
					: null;
			}
		}
	}
}
