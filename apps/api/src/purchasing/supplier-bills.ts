import { Inject, Injectable } from '@nestjs/common';
import type { PurchaseEntry } from '@saha-textile/contracts';
import { type PurchaseEntryRepository, type SameBillByYear, normalizeBillNumber } from '@saha-textile/core-domain';

import { PURCHASE_ENTRY_REPOSITORY } from '../infra/tokens';

/** The bill being typed: its supplier, number and date, and its own id once it is saved (null before). */
export type BillInHand = Pick<PurchaseEntry, 'supplierId' | 'billNumber' | 'billDate'> & { id: string | null };

/**
 * MC-03 (owner, 12 Dec 2026; CGST rule 46(b)): a supplier's invoice number is unique only within a financial year, the
 * GST year (April to March by law). Of the supplier's entries with the same number however it is typed, one in the
 * bill's own year is the same bill again (the entry refuses it); one in another year shares only the number (the entry
 * notes it for whoever posts). The store answers the year, the same one its unique key holds.
 */
@Injectable()
export class SupplierBills {
	constructor(
		@Inject(PURCHASE_ENTRY_REPOSITORY) private readonly entries: Pick<PurchaseEntryRepository, 'findByBill'>,
	) {}

	seen(bill: BillInHand): Promise<SameBillByYear<PurchaseEntry>> {
		return this.entries.findByBill(bill.supplierId, normalizeBillNumber(bill.billNumber), bill.id, bill.billDate);
	}
}
