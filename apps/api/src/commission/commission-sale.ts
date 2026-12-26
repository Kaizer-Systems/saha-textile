import { randomUUID } from 'node:crypto';

import {
	CommissionSale,
	type CommissionEntry,
	type CommissionPaidBy,
	type CreditNote,
	type Employee,
	type Order,
	type TaxInvoice,
	type TaxInvoiceLine,
} from '@saha-textile/contracts';
import { documentQuantity, documentUnitPrice, roundMoney, type CommissionOutcome } from '@saha-textile/core-domain';

/**
 * A counter bill as the commission rules read it (Salesman and commission brief, pictures c1, c2). Pure: the sale is
 * built from the bill's own tax invoice (each line's taxable value, quantity and title) and the order's lines (product,
 * categories, MRP, sale event, return window), with the bill's and the salesman's facts of the sale day. A return works
 * the same bill out again with the pieces that are left, so the two never disagree.
 */

/** A line as the bill's tax invoice holds it; Try it builds the same from a priced cart. */
export type SoldLine = Pick<
	TaxInvoiceLine,
	'lineId' | 'title' | 'quantity' | 'unit' | 'unitPriceINR' | 'taxableINR' | 'totalINR'
>;

/** The bill's and the salesman's facts the rules read beside the lines, as they were on the sale day. */
export type CommissionSaleFacts = NonNullable<CommissionEntry['saleFacts']>;

/** The salesman's facts on a bill. */
export function salesmanFacts(
	employee: Pick<Employee, 'designation' | 'department' | 'joinedOn'>,
): Pick<CommissionSaleFacts, 'designation' | 'department' | 'joinedOn'> {
	return { designation: employee.designation, department: employee.department, joinedOn: employee.joinedOn };
}

/**
 * Pieces that came back or were cancelled, by line, from the credit notes in force on a bill: every returned line's
 * quantity (never the delivery share line), and the pieces a price-adjustment note cancelled before they left (NA-30).
 */
export function piecesGone(notes: readonly CreditNote[]): Map<string, number> {
	const gone = new Map<string, number>();
	for (const note of notes) {
		if (note.status !== 'issued' || note.debitNoteId) continue;
		for (const line of note.lines) {
			if (line.delivery) continue;
			const pieces = note.kind === 'price_adjustment' ? (line.piecesCancelled ?? 0) : line.quantity;
			if (pieces > 0) gone.set(line.lineId, (gone.get(line.lineId) ?? 0) + pieces);
		}
	}
	return gone;
}

/**
 * The sale the engine works out: the invoice's lines with what is left of each (`gone` pieces taken off, the taxable
 * value in proportion), joined with the order's lines. A line with nothing left is left out.
 */
export function commissionSaleOf(input: {
	invoice: { date: string; locationId: string; lines: readonly SoldLine[] };
	order: Pick<Order, 'lines'>;
	employeeId: string;
	facts: CommissionSaleFacts;
	gone?: ReadonlyMap<string, number>;
}): CommissionSale {
	const sold = new Map(input.order.lines.flatMap((line) => (line.lineId ? [[line.lineId, line] as const] : [])));
	const lines = input.invoice.lines.flatMap((line) => {
		const left = line.quantity - (input.gone?.get(line.lineId) ?? 0);
		const from = sold.get(line.lineId);
		if (left <= 0 || !from) return [];
		return [
			{
				lineId: line.lineId,
				productId: from.productId,
				title: line.title,
				categoryIds: from.categoryIds,
				mainCategoryId: from.mainCategoryId ?? null,
				soldBy: line.unit === 'MTR' ? ('metre' as const) : ('piece' as const),
				// The invoice keeps fabric in tenths of a metre; the rules read metres, and prices per metre: the price as
				// the invoice prints it, and the MRP as the order's line keeps it, per piece or per metre.
				quantity: documentQuantity({ quantity: left, unit: line.unit }),
				taxableINR:
					left === line.quantity ? line.taxableINR : roundMoney((line.taxableINR * left) / line.quantity),
				sellingPriceINR: documentUnitPrice(line),
				mrpINR: from.pricing?.mrpUnitINR ?? null,
				onSaleEvent: !!from.pricing?.saleEventId,
				saleEventId: from.pricing?.saleEventId ?? null,
				giftCard: false,
				returnWindowDays: from.returnWindowDays ?? null,
			},
		];
	});
	return CommissionSale.parse({
		saleDate: input.invoice.date,
		locationId: input.invoice.locationId,
		paidBy: input.facts.paidBy,
		buyerHasGstin: input.facts.buyerHasGstin,
		lines,
		salesman: {
			employeeId: input.employeeId,
			designation: input.facts.designation,
			department: input.facts.department,
			joinedOn: input.facts.joinedOn,
		},
		salesmanSalesThisMonthINR: input.facts.salesmanSalesThisMonthINR,
		returnWindowDays: input.facts.returnWindowDays,
	});
}

/** What every entry of one bill and salesman carries. */
export interface EntryBase {
	employee: Pick<Employee, 'id' | 'name' | 'code'>;
	locationId: string;
	order: Pick<Order, 'id' | 'orderNumber'>;
	invoice: Pick<TaxInvoice, 'id' | 'number'>;
	saleDate: string;
	ruleSet: { id: string; name: string; version: number } | null;
	facts: CommissionSaleFacts;
	at: string;
	by: string | null;
}

/**
 * The entries a worked-out bill earns: one for each line and step of the rule set, nothing-amounts too (a line the rules
 * leave out, or a bill made with no rule set in force, still counts in the salesman's sales of the month; statements
 * and payroll read only the lines that earn). `keyOf` gives each its once-per key.
 *
 * Copied values, kept as issued on purpose: the salesman's name and code, the bill's numbers, the item, the rule set's
 * name and version, and the sale's facts. A statement keeps the facts of its day, so a renamed employee or rule set
 * never changes a past line, and a return works the bill out again the same way.
 */
export function earnedEntries(
	sale: CommissionSale,
	outcome: Pick<CommissionOutcome, 'lines'> | null,
	base: EntryBase,
	keyOf: (lineId: string, stepId: string) => string,
): CommissionEntry[] {
	const worked = new Map((outcome?.lines ?? []).map((line) => [line.lineId, line] as const));
	return sale.lines.flatMap((line) => {
		const parts = worked.get(line.lineId)?.parts ?? [];
		const rows = parts.length
			? parts.map((part) => ({
					stepId: part.stepId,
					amountINR: part.amountINR,
					trace: part.trace,
					payDate: part.payDate ?? sale.saleDate,
				}))
			: [{ stepId: '', amountINR: 0, trace: null, payDate: sale.saleDate }];
		return rows.map((row): CommissionEntry => ({
			id: `ce_${randomUUID()}`,
			kind: 'earned',
			key: keyOf(line.lineId, row.stepId),
			employeeId: base.employee.id,
			employeeName: base.employee.name,
			employeeCode: base.employee.code,
			locationId: base.locationId,
			orderId: base.order.id,
			orderNumber: base.order.orderNumber,
			invoiceId: base.invoice.id,
			invoiceNumber: base.invoice.number,
			lineId: line.lineId,
			stepId: row.stepId,
			itemTitle: line.title,
			saleDate: base.saleDate,
			taxableINR: line.taxableINR,
			amountINR: row.amountINR,
			earnedINR: row.amountINR,
			ruleSetId: base.ruleSet?.id ?? null,
			ruleSetName: base.ruleSet?.name ?? '',
			ruleSetVersion: base.ruleSet?.version ?? null,
			trace: row.trace,
			saleFacts: base.facts,
			payDate: row.payDate,
			paidMonth: null,
			paidRunId: null,
			cuts: [],
			takesBack: null,
			recovered: [],
			status: 'open',
			writtenOffBy: null,
			createdAt: base.at,
			createdBy: base.by,
			version: 0,
		}));
	});
}

/** A counter payment's method as the rules' "paid by" reads it; each method once. */
export function paidByOf(methods: readonly string[]): CommissionPaidBy[] {
	const known: readonly CommissionPaidBy[] = ['cash', 'upi', 'card', 'wallet', 'giftCard'];
	return known.filter((method) => methods.includes(method));
}

/** Rupees to the paisa as whole paise. */
export const paiseOf = (inr: number): number => Math.round(inr * 100);
