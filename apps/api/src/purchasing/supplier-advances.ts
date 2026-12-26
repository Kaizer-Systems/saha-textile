import { Inject, Injectable } from '@nestjs/common';
import type { ExpenseBill, PartyOpening, PaymentVoucher, PurchaseEntry } from '@saha-textile/contracts';
import {
	type ExpenseBillRepository,
	type PartyOpeningRepository,
	type PaymentVoucherRepository,
	type PurchaseEntryRepository,
	supplierAdvanceHeld,
} from '@saha-textile/core-domain';

import {
	EXPENSE_BILL_REPOSITORY,
	PARTY_OPENING_REPOSITORY,
	PAYMENT_VOUCHER_REPOSITORY,
	PURCHASE_ENTRY_REPOSITORY,
} from '../infra/tokens';

/** What a supplier was paid ahead and what used it, with what is still held. */
export interface PaidAhead {
	vouchers: PaymentVoucher[];
	expenseBills: ExpenseBill[];
	entries: PurchaseEntry[];
	openings: PartyOpening[];
	heldINR: number;
}

/**
 * The money a supplier holds of ours, one sum for the supplier page, a bill set against it, a set-off's limit and the
 * cancel of an advance (core `supplierAdvanceHeld`).
 */
@Injectable()
export class SupplierAdvances {
	constructor(
		@Inject(PAYMENT_VOUCHER_REPOSITORY) private readonly vouchers: Pick<PaymentVoucherRepository, 'forSupplier'>,
		@Inject(EXPENSE_BILL_REPOSITORY) private readonly expenseBills: Pick<ExpenseBillRepository, 'list'>,
		@Inject(PURCHASE_ENTRY_REPOSITORY) private readonly entries: Pick<PurchaseEntryRepository, 'forSupplier'>,
		@Inject(PARTY_OPENING_REPOSITORY) private readonly openings: Pick<PartyOpeningRepository, 'forBusiness'>,
	) {}

	/** One read after the other, so it may join a transaction. */
	async of(supplierId: string): Promise<PaidAhead> {
		const books = {
			vouchers: await this.vouchers.forSupplier(supplierId),
			expenseBills: await this.expenseBills.list({ supplierId, status: 'posted' }),
			entries: await this.entries.forSupplier(supplierId),
			openings: await this.openings.forBusiness(supplierId),
		};
		return { ...books, heldINR: supplierAdvanceHeld(books) };
	}
}
