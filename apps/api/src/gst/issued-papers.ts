import { Inject, Injectable } from '@nestjs/common';
import {
	NumberedDocumentType,
	type CreditNote,
	type GstRegistration,
	type IssuedNumber,
	type TaxInvoice,
	type TaxRuleEntry,
} from '@saha-textile/contracts';
import {
	COMPANY_NUMBER_SCOPE,
	DOCUMENTS_ISSUED_SET,
	assetNumberCancelled,
	creditNoteCancelledOutright,
	istDay,
	type CreditNoteRepository,
	type FixedAssetRepository,
	type IssuedPaper,
	type NumberAllocatorPort,
	type PaymentVoucherRepository,
	type PurchaseReturnRepository,
	type RefundVoucherRepository,
	type SelfInvoiceRepository,
	type TaxInvoiceRepository,
	type TransferRepository,
} from '@saha-textile/core-domain';

import { AccountsTemplatesService } from '../accounts-templates/accounts-templates.service';
import {
	CREDIT_NOTE_REPOSITORY,
	FIXED_ASSET_REPOSITORY,
	NUMBER_ALLOCATOR,
	PAYMENT_VOUCHER_REPOSITORY,
	PURCHASE_RETURN_REPOSITORY,
	REFUND_VOUCHER_REPOSITORY,
	SELF_INVOICE_REPOSITORY,
	TAX_INVOICE_REPOSITORY,
	TRANSFER_REPOSITORY,
} from '../infra/tokens';
import { GstLocations } from './gst-locations';

/**
 * What the paper a register line names says of itself today: whether it was cancelled, and the GST registration kept
 * on it (undefined when its record keeps none, or the paper is gone).
 */
interface PaperFacts {
	cancelled: boolean;
	gstRegistrationId?: string | null;
}

/** The invoices and credit notes of the period GSTR-1 has already read, so table 13 does not read them again. */
export interface PapersAlreadyRead {
	invoices: readonly Pick<TaxInvoice, 'id' | 'status' | 'gstRegistrationId'>[];
	creditNotes: readonly Pick<CreditNote, 'id' | 'status' | 'debitNoteId' | 'gstRegistrationId'>[];
}

/**
 * GSTR-1 table 13's source (numbering review, 23 Dec 2026, N5): one GST registration's lines of the register of
 * issued numbers dated in a period, each with whether its paper was cancelled since. The register is the one place
 * every number is written with its counter, so a number refused or never issued has no line, and a series kept in
 * several stores (a delivery challan on a parcel, a transfer or a purchase return) is read in one place.
 *
 * Which series are read is rule data: the document types RS-GSTR1-DOCS gives a row. A registration's own lines are
 * the ones counted under it. A GST paper counted for the company (a voucher numbered before vouchers were counted by
 * registration) belongs to the registration its own record keeps, else to the home registration, which is the one the
 * numbering rule itself falls back to (`DocumentNumbersService.registrationAt`).
 */
@Injectable()
export class IssuedPapers {
	constructor(
		@Inject(NUMBER_ALLOCATOR) private readonly register: Pick<NumberAllocatorPort, 'issuedBetween'>,
		@Inject(AccountsTemplatesService) private readonly templates: Pick<AccountsTemplatesService, 'ruleSetEntries'>,
		@Inject(GstLocations) private readonly places: Pick<GstLocations, 'home'>,
		@Inject(TAX_INVOICE_REPOSITORY) private readonly invoices: Pick<TaxInvoiceRepository, 'get'>,
		@Inject(CREDIT_NOTE_REPOSITORY) private readonly creditNotes: Pick<CreditNoteRepository, 'get'>,
		@Inject(SELF_INVOICE_REPOSITORY) private readonly selfInvoices: Pick<SelfInvoiceRepository, 'get'>,
		@Inject(PAYMENT_VOUCHER_REPOSITORY) private readonly paymentVouchers: Pick<PaymentVoucherRepository, 'get'>,
		@Inject(REFUND_VOUCHER_REPOSITORY) private readonly refundVouchers: Pick<RefundVoucherRepository, 'get'>,
		@Inject(TRANSFER_REPOSITORY) private readonly transfers: Pick<TransferRepository, 'get'>,
		@Inject(PURCHASE_RETURN_REPOSITORY)
		private readonly purchaseReturns: Pick<PurchaseReturnRepository, 'findById'>,
		/** An asset's sale whose invoice the app numbers; a number staff typed is in no register (`AssetSales`). */
		@Inject(FIXED_ASSET_REPOSITORY)
		private readonly assets: Pick<FixedAssetRepository, 'get'> | null = null,
	) {}

	/**
	 * The paper behind a register line, by the kind of record that holds the number. A receipt voucher, a refund
	 * voucher, a debit note and a parcel's delivery challan have no cancelled state: once issued they stand, and what
	 * undoes them is another paper with its own number.
	 */
	private async factsOf(
		holder: NonNullable<IssuedNumber['holder']>,
		number: string,
		known: PapersAlreadyRead,
	): Promise<PaperFacts> {
		const standing: PaperFacts = { cancelled: false };
		switch (holder.kind) {
			case 'taxInvoice': {
				const invoice =
					known.invoices.find((row) => row.id === holder.id) ?? (await this.invoices.get(holder.id));
				return invoice
					? { cancelled: invoice.status === 'cancelled', gstRegistrationId: invoice.gstRegistrationId }
					: standing;
			}
			case 'creditNote': {
				const note =
					known.creditNotes.find((row) => row.id === holder.id) ?? (await this.creditNotes.get(holder.id));
				return note
					? { cancelled: creditNoteCancelledOutright(note), gstRegistrationId: note.gstRegistrationId }
					: standing;
			}
			case 'selfInvoice': {
				const invoice = await this.selfInvoices.get(holder.id);
				return invoice
					? { cancelled: invoice.status === 'cancelled', gstRegistrationId: invoice.gstRegistrationId }
					: standing;
			}
			case 'paymentVoucher': {
				const voucher = await this.paymentVouchers.get(holder.id);
				return voucher
					? { cancelled: voucher.status === 'cancelled', gstRegistrationId: voucher.gstRegistrationId }
					: standing;
			}
			case 'refundVoucher': {
				const voucher = await this.refundVouchers.get(holder.id);
				return voucher ? { cancelled: false, gstRegistrationId: voucher.gstRegistrationId } : standing;
			}
			// A transfer holds its delivery challan and, between two GST registrations, the sender's tax invoice.
			case 'transfer':
				return { cancelled: (await this.transfers.get(holder.id))?.status === 'cancelled' };
			case 'purchaseReturn':
				return { cancelled: (await this.purchaseReturns.findById(holder.id))?.status === 'cancelled' };
			case 'fixedAsset': {
				const asset = await this.assets?.get(holder.id);
				return asset ? { cancelled: assetNumberCancelled(asset, number) } : standing;
			}
			default:
				return standing;
		}
	}

	/**
	 * The registration's issued papers dated from `from` to `to`, and the rows table 13 lists them in. `months` are the
	 * return's: with them, a paper entered late is in the return it is reported in (`IssuedNumber.reportedIn`).
	 */
	async between(
		registration: Pick<GstRegistration, 'id'>,
		from: string,
		to: string,
		known: PapersAlreadyRead,
		months?: readonly string[],
	): Promise<{ issued: IssuedPaper[]; documentRows: TaxRuleEntry[] }> {
		const documentRows = await this.templates.ruleSetEntries(DOCUMENTS_ISSUED_SET);
		const numbered = new Set<string>(NumberedDocumentType.options);
		const series = [...new Set(documentRows.map((row) => row.code))].filter((code): code is NumberedDocumentType =>
			numbered.has(code),
		);
		const lines = await this.register.issuedBetween({
			series,
			scopes: [registration.id, COMPANY_NUMBER_SCOPE],
			from,
			to,
			...(months ? { months } : {}),
		});
		const homeId = lines.some((line) => line.scope === COMPANY_NUMBER_SCOPE)
			? ((await this.places.home())?.id ?? null)
			: null;
		const issued: IssuedPaper[] = [];
		// One paper after another: a period's vouchers, challans and transfers are few, and invoices and credit notes
		// are already read.
		for (const line of lines) {
			const facts = line.holder ? await this.factsOf(line.holder, line.number, known) : { cancelled: false };
			if (line.scope === COMPANY_NUMBER_SCOPE && (facts.gstRegistrationId ?? homeId) !== registration.id)
				continue;
			issued.push({
				series: line.series,
				year: line.year,
				count: line.count,
				number: line.number,
				day: line.day ?? istDay(line.issuedAt),
				cancelled: facts.cancelled,
			});
		}
		return { issued, documentRows };
	}
}
