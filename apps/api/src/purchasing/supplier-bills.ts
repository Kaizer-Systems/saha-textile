import { Inject, Injectable } from '@nestjs/common';
import { CompanyProfile, type PurchaseEntry } from '@saha-textile/contracts';
import {
	type CompanyRepository,
	type PurchaseEntryRepository,
	type SameBillByYear,
	normalizeBillNumber,
	sameBillByYear,
} from '@saha-textile/core-domain';

import { COMPANY_REPOSITORY, PURCHASE_ENTRY_REPOSITORY } from '../infra/tokens';

/** The bill being typed: its supplier, number and date, and its own id once it is saved (null before). */
export type BillInHand = Pick<PurchaseEntry, 'supplierId' | 'billNumber' | 'billDate'> & { id: string | null };

/**
 * MC-03 (owner, 12 Dec 2026; CGST rule 46(b)): a supplier's bill number is unique only within a financial year, the
 * year Settings › Company sets ("Financial year starts in"). Of the supplier's entries with the same number however it
 * is typed, one in the bill's own financial year is the same bill again (the entry refuses it); one in another year
 * shares only the number (the entry notes it for whoever posts).
 */
@Injectable()
export class SupplierBills {
	constructor(
		@Inject(PURCHASE_ENTRY_REPOSITORY) private readonly entries: Pick<PurchaseEntryRepository, 'findByBill'>,
		@Inject(COMPANY_REPOSITORY) private readonly company: Pick<CompanyRepository, 'getProfile'>,
	) {}

	async seen(bill: BillInHand): Promise<SameBillByYear<PurchaseEntry>> {
		const bills = await this.entries.findByBill(bill.supplierId, normalizeBillNumber(bill.billNumber), bill.id);
		// Until the company profile is first saved, the contract's default year.
		const profile = (await this.company.getProfile()) ?? CompanyProfile.parse({});
		return sameBillByYear(bills, bill.billDate, profile.financialYearStartMonth);
	}
}
