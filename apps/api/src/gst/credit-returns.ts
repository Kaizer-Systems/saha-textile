import { Inject, Injectable } from '@nestjs/common';
import type { GstBillCredit, TaxRuleEntry } from '@saha-textile/contracts';
import {
	claimedOnBill,
	coveredMonths,
	feeInvoiceOwnTax,
	oldestOpenYearStart,
	schemeOn,
	type CompanyRepository,
	type CreditByReturn,
	type GstReturnDraftRepository,
	type GstReturnRepository,
	type SettlementRepository,
} from '@saha-textile/core-domain';

import {
	COMPANY_REPOSITORY,
	GST_RETURN_DRAFT_REPOSITORY,
	GST_RETURN_REPOSITORY,
	SETTLEMENT_REPOSITORY,
} from '../infra/tokens';

/**
 * What a GSTIN's GSTR-3Bs really did to the credit of its suppliers' documents: each approved or filed return's own list
 * (`GstReturnDraft.credit`), with the months it covers, oldest first. The 2B match, the next return, the 180-day rule and
 * the lost-credit list all start from it, so none of them takes for claimed what is only posted.
 */
@Injectable()
export class CreditReturns {
	constructor(
		@Inject(GST_RETURN_DRAFT_REPOSITORY)
		private readonly drafts: Pick<GstReturnDraftRepository, 'listForRegistration'>,
		@Inject(GST_RETURN_REPOSITORY) private readonly filings: Pick<GstReturnRepository, 'list'>,
		@Inject(COMPANY_REPOSITORY)
		private readonly company: Pick<CompanyRepository, 'getRegistration' | 'listRegistrations'>,
		@Inject(SETTLEMENT_REPOSITORY) private readonly settlements: Pick<SettlementRepository, 'feeInvoices'>,
	) {}

	async of(gstRegistrationId: string): Promise<CreditByReturn[]> {
		const [drafts, filings, registration] = await Promise.all([
			this.drafts.listForRegistration(gstRegistrationId),
			this.filings.list(),
			this.company.getRegistration(gstRegistrationId),
		]);
		const filed = new Set(
			filings
				.filter((f) => f.gstRegistrationId === gstRegistrationId && f.returnType === 'GSTR-3B')
				.map((f) => f.month),
		);
		return drafts
			.filter(
				(d) =>
					d.returnType === 'GSTR-3B' &&
					(d.status === 'approved' || d.status === 'filed' || filed.has(d.month)),
			)
			.sort((a, b) => a.month.localeCompare(b.month))
			.flatMap((d) => {
				const covered = coveredMonths('GSTR-3B', d.month, schemeOn(registration, d.month));
				return d.credit ? [{ months: covered.length ? covered : [d.month], credit: d.credit }] : [];
			});
	}

	/** What stands claimed on one bill, whichever GSTIN's return claimed it. */
	async onBill(billId: string): Promise<GstBillCredit> {
		for (const { id } of await this.company.listRegistrations()) {
			const claimed = claimedOnBill(await this.of(id), billId);
			if (claimed) return { claimedIn: claimed.month, taxINR: claimed.tax / 100 };
		}
		return { claimedIn: null, taxINR: 0 };
	}

	/**
	 * What cancelling an expense bill gives back. The bill a provider's fee invoice made for its charges still to be paid
	 * is claimed on that invoice: cancelled, it gives back what stands there beyond the charges already kept or debited.
	 */
	async onExpenseBill(billId: string): Promise<GstBillCredit> {
		const invoice = (await this.settlements.feeInvoices()).find(({ expenseBillId }) => expenseBillId === billId);
		if (!invoice) return this.onBill(billId);
		const claimed = await this.onBill(invoice.id);
		const own = feeInvoiceOwnTax(invoice);
		const left = Math.round(claimed.taxINR * 100) - own.igst - own.cgst - own.sgst;
		return left > 0 ? { claimedIn: claimed.claimedIn, taxINR: left / 100 } : { claimedIn: null, taxINR: 0 };
	}
}

/**
 * The first day whose bills a month's match reads: as far back as credit may still be claimed (s.16(4)), and further to
 * the oldest bill a return claimed, since one can still be paid or cancelled after that.
 */
export function billsReadFrom(returns: readonly CreditByReturn[], to: string, law: readonly TaxRuleEntry[]): string {
	const claimed = returns.flatMap(({ credit }) =>
		credit.filter(({ why }) => why === 'claimed').map(({ date }) => date),
	);
	return [oldestOpenYearStart(to, law), ...claimed].sort()[0] as string;
}
