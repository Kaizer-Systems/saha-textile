import { Inject, Injectable } from '@nestjs/common';
import {
	type ExpenseBillRepository,
	type LedgerRepository,
	type PartyOpeningRepository,
	type PurchaseEntryRepository,
	type SelfInvoiceRepository,
	type PayablePaper,
	supplierOwedINR,
	payablePapers,
} from '@saha-textile/core-domain';

import {
	EXPENSE_BILL_REPOSITORY,
	LEDGER_REPOSITORY,
	PARTY_OPENING_REPOSITORY,
	PURCHASE_ENTRY_REPOSITORY,
	SELF_INVOICE_REPOSITORY,
} from '../infra/tokens';

/** What one supplier is owed: every paper of theirs that stands, their account's set-offs, and the two added up. */
export interface OwedToSupplier {
	papers: PayablePaper[];
	/** Set-offs recorded on their account before set-offs settled bills (a minus); nought for every other supplier. */
	accountINR: number;
	owedINR: number;
}

export interface OwedToSuppliers {
	papers: PayablePaper[];
	bySupplier: Map<string, number>;
}

/**
 * What suppliers are owed, one sum for every screen that says it: the suppliers list and page, the business list and
 * page, the tiles of Purchase entries, the unpaid bills report and a set-off. It is the balance of the supplier's
 * ledger: posted purchase entries, posted expense bills, issued self-invoices and the bills still unpaid when the books
 * started, each less what settled it (core `payablePapers`), with the set-offs that only the business's account holds.
 */
@Injectable()
export class SupplierDues {
	constructor(
		@Inject(PURCHASE_ENTRY_REPOSITORY)
		private readonly entries: Pick<PurchaseEntryRepository, 'openPayables' | 'forSupplier'>,
		@Inject(EXPENSE_BILL_REPOSITORY) private readonly expenseBills: Pick<ExpenseBillRepository, 'list'>,
		@Inject(SELF_INVOICE_REPOSITORY)
		private readonly selfInvoices: Pick<SelfInvoiceRepository, 'openPayables' | 'forSupplier'>,
		@Inject(LEDGER_REPOSITORY) private readonly accounts: Pick<LedgerRepository, 'balance' | 'balances'>,
		@Inject(PARTY_OPENING_REPOSITORY)
		private readonly openingBills: Pick<PartyOpeningRepository, 'forBusiness' | 'standingPayables'>,
	) {}

	/** One supplier's papers and what they are owed. One read after the other, so it may join a transaction. */
	async of(supplierId: string): Promise<OwedToSupplier> {
		const entries = await this.entries.forSupplier(supplierId);
		const expenseBills = await this.expenseBills.list({ supplierId, status: 'posted' });
		const selfInvoices = await this.selfInvoices.forSupplier(supplierId);
		const openings = await this.openingBills.forBusiness(supplierId);
		const papers = payablePapers({ entries, expenseBills, selfInvoices, openings });
		const accountINR = await this.accounts.balance(supplierId, 'payable');
		return { papers, accountINR, owedINR: supplierOwedINR(papers, accountINR) };
	}

	/**
	 * Every supplier's papers with something left on them, either way, and what each supplier is owed, by their id.
	 * `reach`: only the papers at the locations a person works for, and those with no location (V-19); an account's
	 * set-offs have no location and belong to the whole company, so they count only when it is null.
	 */
	async open(reach: readonly string[] | null = null): Promise<OwedToSuppliers> {
		const [entries, expenseBills, selfInvoices, accounts, openings] = await Promise.all([
			this.entries.openPayables(),
			this.expenseBills.list({ status: 'posted' }),
			this.selfInvoices.openPayables(),
			reach ? new Map<string, number>() : this.accounts.balances('payable'),
			this.openingBills.standingPayables(),
		]);
		const papers = payablePapers({ entries, expenseBills, selfInvoices, openings }).filter(
			(paper) => paper.leftINR !== 0 && (!reach || !paper.locationId || reach.includes(paper.locationId)),
		);
		const theirs = new Map<string, PayablePaper[]>([...accounts.keys()].map((id) => [id, []]));
		for (const paper of papers) theirs.set(paper.supplierId, [...(theirs.get(paper.supplierId) ?? []), paper]);
		return {
			papers,
			bySupplier: new Map([...theirs].map(([id, list]) => [id, supplierOwedINR(list, accounts.get(id))])),
		};
	}
}
