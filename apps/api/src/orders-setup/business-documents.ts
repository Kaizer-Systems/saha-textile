import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
	businessOn,
	type BusinessRepository,
	istDay,
	type LedgerRepository,
	payableSetOffRows,
} from '@saha-textile/core-domain';

import { codedRefusal } from '../common/coded-refusal';
import { DocumentFormatsService } from '../documents/document-formats.service';
import { businessReceiptData, journalData } from '../documents/record-prints';
import { BUSINESS_REPOSITORY, LEDGER_REPOSITORY } from '../infra/tokens';

/** A business account's receipts (RC) and journal vouchers (JV), printed on their document formats (owner, 23 Nov). */
@Injectable()
export class BusinessDocuments {
	constructor(
		@Inject(BUSINESS_REPOSITORY) private readonly businesses: BusinessRepository,
		@Inject(LEDGER_REPOSITORY) private readonly ledger: LedgerRepository,
		@Inject(DocumentFormatsService) private readonly formats: DocumentFormatsService,
	) {}

	async pdf(businessId: string, documentId: string): Promise<{ fileName: string; data: Uint8Array }> {
		const business = await this.businesses.findById(businessId);
		if (!business) throw new NotFoundException(codedRefusal('business_not_found', 'That business does not exist'));
		// The document's own rows, however long the account is: the customer side first, then the supplier side.
		const [rows, setOffs] = await Promise.all([
			this.ledger.forDocument(documentId),
			this.ledger.setOffsOf([businessId]),
		]);
		const ours = rows.filter((row) => row.businessId === businessId);
		const entries = [
			...ours.filter((row) => row.side === 'receivable'),
			...ours.filter((row) => row.side === 'payable'),
			// A set-off entered in the books keeps one row, on the customer account: its other side is read from it.
			...payableSetOffRows(setOffs).filter((row) => row.documentId === documentId),
		];
		// F-15: a receipt's TDS row shares its document; the receipt prints from the money received.
		const first = entries.find((row) => row.kind !== 'tdsDeducted');
		if (!first) throw new NotFoundException(codedRefusal('document_missing', 'No such document', 'documentId'));
		// The business as it was on the paper's day, by what was recorded when the paper was made.
		const known = await this.formats.issuedAt(
			['receipt', 'moneyReceipt', 'journal'],
			first.documentNumber,
			documentId,
		);
		const held = businessOn(business, { day: istDay(first.at), known: known ?? first.at });
		const number = (first.documentNumber ?? documentId).replace(/[^A-Za-z0-9-]+/g, '-');
		if (first.documentType === 'receipt') {
			// Locations brief §9b: a business's receipt or journal records no location: the default stock location's.
			const seller = await this.formats.sellerOf({
				doc: 'receipt',
				id: first.documentId,
				locationId: null,
				issuedAt: first.at,
			});
			const issued = await this.formats.issuedReceipt(first.documentNumber, documentId);
			const data = businessReceiptData(held, first, seller, issued);
			return { fileName: `receipt-${number}.pdf`, data: await this.formats.renderActive('receipt', data) };
		}
		if (first.documentType === 'journal') {
			const seller = await this.formats.sellerOf({
				doc: 'journal',
				id: first.documentId,
				locationId: null,
				issuedAt: first.at,
			});
			const record = setOffs.find((row) => row.id === (first.reversalOf ?? first.id))?.setOff;
			const data = journalData(held, entries, seller, record);
			return { fileName: `journal-${number}.pdf`, data: await this.formats.renderActive('journal', data) };
		}
		throw new ConflictException(
			codedRefusal('document_not_printable', 'This entry prints with its own order or purchase', 'documentId'),
		);
	}
}
