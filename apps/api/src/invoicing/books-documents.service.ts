import { randomUUID } from 'node:crypto';

import { BadRequestException, ConflictException, Inject, Injectable, Optional } from '@nestjs/common';
import { DebitNote, ExtraChargeDebitNoteWrite } from '@saha-textile/contracts';
import {
	extraChargeLine,
	invoicePosting,
	istDay,
	noteTotals,
	type AuditLogRepository,
	type DebitNoteRepository,
	type TaxInvoiceRepository,
	type TransactionContext,
	type TransactionManagerPort,
} from '@saha-textile/core-domain';

import {
	AUDIT_LOG_REPOSITORY,
	DEBIT_NOTE_REPOSITORY,
	TAX_INVOICE_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { type PaidNow, paidAheadOf } from '../documents/payment-line';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { BooksPostingService } from '../ledger/books-posting';
import { LedgerService } from '../ledger/ledger.service';
import { DocumentNumbersService } from '../orders-setup/document-numbers.service';

/** The one line of an extra delivery charge, as printed. */
const EXTRA_DELIVERY_TITLE = 'Extra delivery charge';

/**
 * Documents the books issue for other flows. An extra charge on an earlier invoice (orders Q1 case B, 30 Nov): a split
 * order's extra delivery, when the parcel sent separately has no new pieces to invoice, is billed by a debit note
 * against the invoice that carried those pieces (s.34(3); a supplementary invoice in law).
 */
@Injectable()
export class BooksDocumentsService {
	constructor(
		@Inject(TAX_INVOICE_REPOSITORY) private readonly invoices: Pick<TaxInvoiceRepository, 'get'>,
		@Inject(DEBIT_NOTE_REPOSITORY) private readonly debits: Pick<DebitNoteRepository, 'insert' | 'listForOrder'>,
		@Inject(DocumentNumbersService) private readonly numbers: Pick<DocumentNumbersService, 'issue'>,
		@Inject(LedgerService) private readonly ledger: Pick<LedgerService, 'post'>,
		@Inject(BooksPostingService) private readonly books: Pick<BooksPostingService, 'advanceHeldINR'>,
		@Inject(TRANSACTION_MANAGER) private readonly tx: TransactionManagerPort,
		@Optional()
		@Inject(AUDIT_LOG_REPOSITORY)
		private readonly audit: Pick<AuditLogRepository, 'append'> | null = null,
	) {}

	/**
	 * The debit note for an extra charge on an earlier invoice: one delivery line, GST included, at the rate given (none
	 * on a bill of supply). It takes the order's advance first, as an invoice does, then the customer's debt. Asked again
	 * for the same parcel, it returns the note already made. Runs in the caller's transaction when one is given.
	 */
	async extraChargeDebitNote(
		input: ExtraChargeDebitNoteWrite,
		actorId: string | null,
		context?: TransactionContext,
		now = new Date(),
		/** How the order has been paid, read only when a note is made. */
		paid?: PaidNow,
	): Promise<DebitNote> {
		const write = ExtraChargeDebitNoteWrite.parse(input);
		const run = async (ctx: TransactionContext): Promise<DebitNote> => {
			const made = (await this.debits.listForOrder(write.orderId)).find(
				(note) => note.kind === 'extra_charge' && note.shipmentId === write.shipmentId,
			);
			if (made) return made;
			const invoice = await this.invoices.get(write.invoiceId);
			if (!invoice || invoice.orderId !== write.orderId)
				throw new BadRequestException(accountsRefusal('debit_note_invoice_unknown'));
			if (invoice.status === 'cancelled')
				throw new ConflictException(accountsRefusal('debit_note_invoice_cancelled'));
			const date = istDay(now);
			const line = extraChargeLine({
				amountINR: write.amountINR,
				ratePercent: invoice.billOfSupply ? 0 : write.ratePercent,
				interState: invoice.interState,
				title: EXTRA_DELIVERY_TITLE,
			});
			const totals = noteTotals([line]);
			const id = `dn_${randomUUID()}`;
			const number = await this.numbers.issue(
				'debitNote',
				{
					date: now,
					gstRegistrationId: invoice.gstRegistrationId,
					holder: { kind: 'debitNote', id },
					by: actorId,
				},
				ctx,
			);
			const advanceINR = await this.books.advanceHeldINR(write.orderId);
			const voucher = await this.ledger.post(
				{
					date,
					narration: `Debit note ${number} · extra charge on ${invoice.number}`,
					lines: invoicePosting({
						totals: { ...totals, shippingINR: 0 },
						advanceINR,
						costINR: 0,
					}).map((row) => ({ ledger: { role: row.role }, locationId: invoice.locationId, ...row })),
					source: { type: 'debitNote', id, number },
					idempotencyKey: `debitNote:${id}`,
				},
				ctx,
				actorId,
			);
			const note = DebitNote.parse({
				id,
				kind: 'extra_charge',
				number,
				date,
				gstRegistrationId: invoice.gstRegistrationId,
				gstin: invoice.gstin,
				locationId: invoice.locationId,
				orderId: invoice.orderId,
				orderNumber: invoice.orderNumber,
				invoiceId: invoice.id,
				invoiceNumber: invoice.number,
				// Picture 24's "For tax invoice TI/… of 22 Dec 2026": kept as issued on purpose (an invoice's date never changes).
				invoiceDate: invoice.date,
				creditNoteId: null,
				creditNoteNumber: null,
				shipmentId: write.shipmentId,
				buyer: invoice.buyer,
				// Copied value, kept as issued on purpose: the parcel's address as the invoice keeps it.
				...(invoice.shippedTo ? { shippedTo: invoice.shippedTo } : {}),
				placeOfSupply: invoice.placeOfSupply,
				interState: invoice.interState,
				reason: write.reason,
				lines: [line],
				...totals,
				voucherId: voucher.id,
				// Copied values, kept as issued on purpose: the money the order held for it now, and the payments it came from.
				...(paid ? { paidAhead: paidAheadOf(await paid(), advanceINR, totals.totalINR) } : {}),
				createdAt: now.toISOString(),
				createdBy: actorId,
			});
			await this.debits.insert(note, ctx);
			await this.audit?.append(
				{
					id: `aud_${randomUUID()}`,
					actorUserId: actorId,
					targetUserId: null,
					audience: 'admin',
					action: 'debitNote.extraCharge',
					entityType: 'debitNote',
					entityId: id,
					severity: 'info',
					// The books' edit log is kept 8 years (owner, 2026-11-23).
					retentionTier: 'books',
					diffs: [],
					metadata: {
						number,
						invoiceNumber: invoice.number,
						amountINR: totals.totalINR,
						reason: write.reason,
					},
					requestId: null,
					ipHash: null,
					userAgentHash: null,
					createdAt: now.toISOString(),
				},
				ctx,
			);
			return note;
		};
		return context ? run(context) : this.tx.withTransaction(run);
	}
}
