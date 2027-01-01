import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { BillParcelRepeat, BillParcels, BillParcelsView, ExpenseBill, Supplier } from '@saha-textile/contracts';
import {
	billParcelTotals,
	repeatedRows,
	type BillParcelRowRepository,
	type BillParcelsRepository,
	type ExpenseBillRepository,
	type ParcelCharge,
	type PlainParcelRow,
	type SupplierRepository,
	type TransactionContext,
} from '@saha-textile/core-domain';

import {
	BILL_PARCEL_ROW_REPOSITORY,
	BILL_PARCELS_REPOSITORY,
	EXPENSE_BILL_REPOSITORY,
	SUPPLIER_REPOSITORY,
} from '../infra/tokens';
import { accountsRefusal } from '../ledger/accounts-refusal';

/** So many parcels are asked about in one query, whatever number a bill or a month has. */
export const PARCELS_AT_ONCE = 1_000;

/** Why a bill can't be matched to parcels. */
export type NotLinkable = 'bill_parcels_bill_not_posted' | 'bill_parcels_not_delivery_partner';

/** What is read of delivery partners' bills wherever they are matched, shown or added up. */
@Injectable()
export class CourierBills {
	constructor(
		@Inject(EXPENSE_BILL_REPOSITORY) private readonly bills: Pick<ExpenseBillRepository, 'get'>,
		@Inject(SUPPLIER_REPOSITORY) private readonly suppliers: Pick<SupplierRepository, 'findById'>,
		@Inject(BILL_PARCELS_REPOSITORY) private readonly links: Pick<BillParcelsRepository, 'forBill'>,
		@Inject(BILL_PARCEL_ROW_REPOSITORY)
		private readonly rows: Pick<BillParcelRowRepository, 'charges' | 'plainAfter' | 'sums'>,
	) {}

	async find(id: string, context?: TransactionContext): Promise<{ bill: ExpenseBill; supplier: Supplier | null }> {
		const bill = await this.bills.get(id, context);
		if (!bill) throw new NotFoundException(accountsRefusal('expense_bill_not_found'));
		return { bill, supplier: await this.suppliers.findById(bill.supplierId, context) };
	}

	/** DB3: the bill's supplier delivers our parcels. */
	delivers(supplier: Supplier | null): boolean {
		return supplier?.deliversParcels === true;
	}

	/** Why this bill can't be matched to parcels; null when it can: posted, from a partner that delivers them. */
	whyNot({ bill, supplier }: { bill: ExpenseBill; supplier: Supplier | null }): NotLinkable | null {
		if (bill.status !== 'posted') return 'bill_parcels_bill_not_posted';
		return this.delivers(supplier) ? null : 'bill_parcels_not_delivery_partner';
	}

	/**
	 * What the bills that stand charged for these parcels, the earliest bill first: a cancelled bill charges for nothing,
	 * unless it is the one that is looked at (`own`).
	 */
	async charged(
		shipmentIds: readonly string[],
		own?: string,
		context?: TransactionContext,
	): Promise<(ParcelCharge & { bill: ExpenseBill })[]> {
		const all: (ParcelCharge & { bill: ExpenseBill })[] = [];
		const found = new Map<string, ExpenseBill | null>();
		for (let at = 0; at < shipmentIds.length; at += PARCELS_AT_ONCE)
			for (const charge of await this.rows.charges(shipmentIds.slice(at, at + PARCELS_AT_ONCE), context)) {
				const { expenseBillId: id } = charge;
				if (!found.has(id)) found.set(id, await this.bills.get(id, context));
				const bill = found.get(id);
				if (bill && (bill.status === 'posted' || id === own)) all.push({ ...charge, bill });
			}
		const order = ({ bill }: { bill: ExpenseBill }) => `${bill.billDate} ${bill.id}`;
		return all.sort((one, other) => (order(one) < order(other) ? -1 : Number(order(one) > order(other))));
	}

	/** Audit A-53: those of a bill's rows whose parcel is charged for again, here or on another bill, with no reason given. */
	async repeats(
		rows: readonly Omit<PlainParcelRow, 'place'>[],
		expenseBillId: string,
		context?: TransactionContext,
	): Promise<BillParcelRepeat[]> {
		const parcels = [...new Set(rows.map(({ shipmentId }) => shipmentId))];
		const charges = await this.charged(parcels, expenseBillId, context);
		const billOf = new Map<string | null, ExpenseBill>(charges.map(({ bill }) => [bill.id, bill]));
		return repeatedRows(rows, charges, expenseBillId).map((row) => {
			const other = billOf.get(row.expenseBillId);
			return { ...row, number: other?.number ?? null, billNumber: other?.billNumber ?? null };
		});
	}

	/**
	 * What is read of a bill's link and its rows, in several queries, as it stood at one moment: read again when the link has
	 * changed meanwhile, since the rows of a list that no longer counts go batch by batch.
	 */
	async steady<Read>(expenseBillId: string, read: (link: BillParcels | null) => Promise<Read>): Promise<Read> {
		for (;;) {
			const link = await this.links.forBill(expenseBillId);
			const answer = await read(link);
			const after = await this.links.forBill(expenseBillId);
			if (after?.version === link?.version) return answer;
		}
	}

	/** What all rows of a bill come to against it, however many there are: the charged for again are looked for in stretches. */
	async totals(
		link: BillParcels | null,
		{ taxableINR }: Pick<ExpenseBill, 'taxableINR'>,
		context?: TransactionContext,
	): Promise<BillParcelsView['totals']> {
		if (link?.mode !== 'itemised') return billParcelTotals(null, taxableINR, 0);
		const sums = await this.rows.sums(link, context);
		let repeated = 0;
		let rows: PlainParcelRow[] = [];
		do {
			rows = await this.rows.plainAfter(link, rows.at(-1), PARCELS_AT_ONCE, context);
			repeated += (await this.repeats(rows, link.expenseBillId, context)).length;
		} while (rows.length === PARCELS_AT_ONCE);
		return billParcelTotals(sums, taxableINR, repeated);
	}
}
