/**
 * Customer and supplier outstanding with ageing (accounts brief U5) and the audit report's categories (U8). Pure.
 */
import type {
	BusinessSetOffShare,
	DateLateKind,
	ExpenseBill,
	PartyOpening,
	PaymentVoucher,
	PurchaseEntry,
	PurchaseReturn,
	SelfInvoice,
	SupplierPayment,
} from '@saha-textile/contracts';

import { isKeyedLate, type LateLevels } from '../date-rules/keyed-late';
import { voucherSettledINR } from '../ledger/expense-bills';
import { openingDueOn } from '../ledger/party-openings';
import { istDay } from '../purchasing/fiscal-year';
import { isOpeningBillOwed, type PayablePaper } from '../purchasing/supplier-account';
import { daysBetween } from '../days/days';

export interface AgeingBuckets {
	notDue: number;
	days1to30: number;
	days31to60: number;
	days61to90: number;
	over90: number;
	total: number;
}

/** What a party owes, by how long past its due day each amount is on `asAt` (paise). */
export function ageingBuckets(rows: readonly { dueOn: string; duePaise: number }[], asAt: string): AgeingBuckets {
	const out: AgeingBuckets = { notDue: 0, days1to30: 0, days31to60: 0, days61to90: 0, over90: 0, total: 0 };
	for (const row of rows) {
		if (row.duePaise <= 0) continue;
		const late = daysBetween(row.dueOn, asAt);
		const bucket: keyof AgeingBuckets =
			late <= 0
				? 'notDue'
				: late <= 30
					? 'days1to30'
					: late <= 60
						? 'days31to60'
						: late <= 90
							? 'days61to90'
							: 'over90';
		out[bucket] += row.duePaise;
		out.total += row.duePaise;
	}
	return out;
}

/**
 * V-12 (audit, 12 Dec 2026): what an account still owes, the oldest due first. Every amount owed (an order on account,
 * an opening balance, a refund paid out) is a due on its own day; everything taken off it (receipts, the TDS the
 * customer deducted, credit notes kept on the account, set-offs) settles the oldest dues first. So the dues add up to
 * the account's balance, and an account in credit owes nothing.
 */
export function accountDues(
	rows: readonly { dueOn: string; amountPaise: number }[],
): { dueOn: string; duePaise: number }[] {
	return rowsStillDue(rows).map(({ row, duePaise }) => ({ dueOn: row.dueOn, duePaise }));
}

/** `accountDues` with the row each due came from. */
export function rowsStillDue<T extends { dueOn: string; amountPaise: number }>(
	rows: readonly T[],
): { row: T; duePaise: number }[] {
	let credit = rows.reduce((sum, row) => sum + Math.max(0, -row.amountPaise), 0);
	const dues: { row: T; duePaise: number }[] = [];
	const debits = rows.filter((row) => row.amountPaise > 0).sort((a, b) => a.dueOn.localeCompare(b.dueOn));
	for (const row of debits) {
		const settled = Math.min(credit, row.amountPaise);
		credit -= settled;
		if (row.amountPaise > settled) dues.push({ row, duePaise: row.amountPaise - settled });
	}
	return dues;
}

/**
 * V-12: what a supplier's bill still owed at the end of `asAt`: the bill less its payments made by then (with the
 * TDS kept back) and not reversed by then, less its debit notes sent by then, less nothing for refunds and claims
 * written off by then (they put the credit back). Paise.
 */
export function billOwedAsAt(
	bill: { totalPaise: number },
	payments: readonly { paidOn: string; amountPaise: number; reversedOn: string | null }[],
	debitNotes: readonly {
		sentOn: string | null;
		totalPaise: number;
		givenBack: readonly { on: string; amountPaise: number }[];
	}[],
	asAt: string,
): number {
	const paid = payments
		.filter((p) => p.paidOn <= asAt && !(p.reversedOn && p.reversedOn <= asAt))
		.reduce((sum, p) => sum + p.amountPaise, 0);
	const credited = debitNotes
		.filter((d) => d.sentOn && d.sentOn <= asAt)
		.reduce(
			(sum, d) =>
				sum + d.totalPaise - d.givenBack.filter((g) => g.on <= asAt).reduce((s, g) => s + g.amountPaise, 0),
			0,
		);
	return bill.totalPaise - paid - credited;
}

/** The day a posting entered the books and, once it was undone (voided, cancelled), the day its reversal is dated. */
interface BooksSpan {
	on: string;
	undoneOn: string | null;
}

/** Whether a posting stood in the books at the end of `asAt`: dated by then and not undone by then. */
const standsAsAt = (span: BooksSpan, asAt: string): boolean =>
	span.on <= asAt && !(span.undoneOn !== null && span.undoneOn <= asAt);

const toPaise = (inr: number) => Math.round(inr * 100);
const dayOf = (moment: string | null): string | null => (moment ? istDay(moment) : null);

/** A paper's set-offs against what the same business owes us, each from its day until the day it was undone. */
const setOffSpans = (rows: readonly BusinessSetOffShare[] | undefined): (BooksSpan & { amountPaise: number })[] =>
	(rows ?? []).map((row) => ({
		on: row.date,
		undoneOn: row.undone?.on ?? null,
		amountPaise: toPaise(row.amountINR),
	}));

/** What a supplier's books held on one document: the documents and settlements `supplierRowsAsAt` reads. */
export interface SupplierBooks {
	/** Purchase entries (posted or void; drafts are left out). */
	entries: readonly PurchaseEntry[];
	payments: readonly SupplierPayment[];
	returns: readonly PurchaseReturn[];
	expenseBills: readonly ExpenseBill[];
	selfInvoices: readonly SelfInvoice[];
	/** The bills still unpaid when the books started. */
	openings: readonly PartyOpening[];
	/** The supplier's payment vouchers (those of expense bills, self-invoices and opening bills are read here). */
	vouchers: readonly PaymentVoucher[];
	/** The business account's payable rows up to the day (set-offs and their reversals). */
	accountRows: readonly { at: string; amountINR: number }[];
}

/** One signed row of what a supplier was owed on a day, and the paper it is of; a row of the account has none. */
export interface SupplierRowAsAt {
	dueOn: string;
	amountPaise: number;
	paper?: Pick<PayablePaper, 'kind' | 'id' | 'number' | 'billNumber' | 'acceptedOn' | 'totalINR'>;
}

/**
 * V-12 (audit, 12 Dec 2026; review P5): what a supplier was owed at the end of `asAt`, as signed rows for
 * `accountDues` (owed is positive), so the creditors schedule holds every document the Suppliers ledger
 * (`creditors_control`) carried that day, each by the day its posting is dated:
 * - a purchase entry from the day its goods were received (its voucher's day) until the day it was voided, less its
 *   payments (with TDS) and debit notes as `billOwedAsAt` reads them;
 * - an expense bill from its bill day until the day it was cancelled, less its payment vouchers (with TDS, at the
 *   bill's own rate for a bill from abroad), its supplier credit notes and what was set against an advance;
 * - a self-invoice from its issue day until the day it was cancelled, its taxable value only (the reverse-charge tax
 *   is ours to pay), less its payment vouchers with TDS; one an expense bill from abroad made is that bill's own
 *   posting and is counted with the bill;
 * - a bill still unpaid when the books started, from the day before they start, for what was unpaid then, less its
 *   payment vouchers and set-offs;
 * - the business account's set-offs recorded before set-offs settled bills, and their reversals (a later one is on
 *   the bills it settled, from its day until the day it was undone).
 * Money paid before a bill (an advance) sits in Advances to suppliers until it is set against a bill, so it is not
 * taken off here. A bill paid beyond what it owed and an unallocated set-off settle the oldest dues first.
 */
export function supplierRowsAsAt(books: SupplierBooks, asAt: string): SupplierRowAsAt[] {
	const rows: SupplierRowAsAt[] = [];
	const settled = (settlements: readonly (BooksSpan & { amountPaise: number })[]) =>
		settlements.filter((s) => standsAsAt(s, asAt)).reduce((sum, s) => sum + s.amountPaise, 0);
	const paidBy = (kind: 'expenseBill' | 'selfInvoice' | 'openingBill', id: string) =>
		books.vouchers
			.filter((v) => v.against.kind === kind && v.against.id === id)
			.map((v) => ({
				on: v.date,
				undoneOn: dayOf(v.cancelledAt),
				amountPaise: toPaise(voucherSettledINR(v)),
			}));
	for (const entry of books.entries) {
		if (entry.status !== 'posted' && entry.status !== 'void') continue;
		const undoneOn = entry.status === 'void' ? (dayOf(entry.voidedAt) ?? entry.goodsReceivedOn) : null;
		if (!standsAsAt({ on: entry.goodsReceivedOn, undoneOn }, asAt)) continue;
		rows.push({
			paper: {
				kind: 'purchaseEntry',
				id: entry.id,
				number: entry.number,
				billNumber: entry.billNumber,
				acceptedOn: entry.goodsReceivedOn,
				totalINR: entry.totals.totalINR,
			},
			dueOn: entry.dueOn,
			amountPaise: billOwedAsAt(
				{ totalPaise: toPaise(entry.totals.totalINR) },
				books.payments
					.filter((p) => p.purchaseEntryId === entry.id)
					.map((p) => ({
						paidOn: p.paidOn,
						amountPaise: toPaise(p.amountINR) + toPaise(p.tdsINR),
						reversedOn: dayOf(p.reversedAt),
					}))
					.concat(
						setOffSpans(entry.businessSetOffs).map(({ on, undoneOn, amountPaise }) => ({
							paidOn: on,
							amountPaise,
							reversedOn: undoneOn,
						})),
					),
				books.returns
					// B7-ED5: a cancelled return stands only before the day it was cancelled.
					.filter(
						(r) =>
							r.purchaseEntryId === entry.id &&
							r.status !== 'draft' &&
							(r.status !== 'cancelled' || (r.cancellation?.on ?? asAt) > asAt),
					)
					.map((r) => ({
						sentOn: dayOf(r.sentAt),
						totalPaise: toPaise(r.totalINR),
						givenBack: r.settlements
							.filter((g) => g.how === 'refund' || g.how === 'written_off')
							.map((g) => ({ on: g.date, amountPaise: toPaise(g.amountINR) })),
					})),
				asAt,
			),
		});
	}
	for (const bill of books.expenseBills) {
		if (!bill.number) continue;
		if (!standsAsAt({ on: bill.billDate, undoneOn: dayOf(bill.cancelledAt) }, asAt)) continue;
		rows.push({
			paper: {
				kind: 'expenseBill',
				id: bill.id,
				number: bill.number,
				billNumber: bill.billNumber,
				acceptedOn: bill.billDate,
				totalINR: bill.totalINR,
			},
			dueOn: bill.dueOn ?? bill.billDate,
			amountPaise:
				toPaise(bill.totalINR) -
				settled([
					...paidBy('expenseBill', bill.id),
					...(bill.creditNotes ?? []).map((n) => ({
						on: n.date,
						undoneOn: null,
						amountPaise: toPaise(n.totalINR),
					})),
					...(bill.setOffs ?? []).map((o) => ({
						on: o.date,
						undoneOn: null,
						amountPaise: toPaise(o.amountINR),
					})),
					...setOffSpans(bill.businessSetOffs),
				]),
		});
	}
	for (const invoice of books.selfInvoices) {
		if (!invoice.number || !invoice.date || invoice.expenseBillId) continue;
		if (!standsAsAt({ on: invoice.date, undoneOn: dayOf(invoice.cancelledAt) }, asAt)) continue;
		rows.push({
			paper: {
				kind: 'selfInvoice',
				id: invoice.id,
				number: invoice.number,
				billNumber: invoice.supplierBillNumber ?? '',
				acceptedOn: invoice.date,
				totalINR: invoice.taxableINR,
			},
			dueOn: invoice.date,
			amountPaise:
				toPaise(invoice.taxableINR) -
				settled([...paidBy('selfInvoice', invoice.id), ...setOffSpans(invoice.businessSetOffs)]),
		});
	}
	for (const opening of books.openings) {
		if (!isOpeningBillOwed(opening) || opening.bookedOn > asAt) continue;
		rows.push({
			paper: {
				kind: 'openingBill',
				id: opening.id,
				number: opening.number,
				billNumber: opening.number,
				acceptedOn: opening.date,
				totalINR: opening.amountINR,
			},
			dueOn: openingDueOn(opening),
			amountPaise:
				toPaise(opening.amountINR) -
				settled([...paidBy('openingBill', opening.id), ...setOffSpans(opening.businessSetOffs)]),
		});
	}
	for (const row of books.accountRows)
		if (istDay(row.at) <= asAt) rows.push({ dueOn: istDay(row.at), amountPaise: toPaise(row.amountINR) });
	return rows;
}

export type AuditCategory = 'edits' | 'backdated' | 'cancelled' | 'unlocks' | 'takeovers' | 'superAdmin';

/** The areas whose changes are the books' (U8 "every change across the books"). */
export const BOOKS_AUDIT_PREFIXES: readonly string[] = [
	'accounts.',
	'accounts_template.',
	'bank.',
	// A set-off between a business's two accounts, its undo and the agreement it is made under.
	'business.setoff',
	'cash.',
	'counter.',
	'creditNote.',
	'debitNote.',
	'document.lock.',
	'edocs.',
	'gst.',
	// The days parcels left and came, where one was keyed later, lies before its invoice, or can't be right.
	'order.courier_day_off',
	'order.delivered_on',
	'order.shipped_',
	'paymentVoucher.',
	'purchase.',
	'refundVoucher.',
	'returns.',
	'selfInvoice.',
	'settlement.',
	'stock.',
	'transfer.',
];

const LOCK_RANK: Readonly<Record<string, number>> = { open: 0, closed_for_staff: 1, locked: 2 };

export interface AuditLike {
	actorUserId: string | null;
	action: string;
	createdAt: string;
	diffs: readonly { field: string; before?: unknown; after?: unknown }[];
	metadata: Readonly<Record<string, unknown>>;
}

/**
 * What one change was, in the report's last column: what it changed, its reason, and for a parcel's day the order's
 * parcel, that day, and the invoices made after it left with their GST.
 */
export function auditDetail({ diffs, metadata }: Pick<AuditLike, 'diffs' | 'metadata'>): string {
	const changed = diffs.map((d) => `${d.field}: ${String(d.before ?? '—')} → ${String(d.after ?? '—')}`).join('; ');
	const { reason, parcel, date, deliveredOn, invoices, taxINR } = metadata;
	return [
		changed,
		...(typeof parcel === 'string' ? [parcel, date ?? deliveredOn] : []),
		...(typeof invoices === 'string' ? [invoices] : []),
		...(typeof taxINR === 'number' ? [`GST ₹${taxINR.toFixed(2)}`] : []),
		...(typeof reason === 'string' ? [reason] : []),
	]
		.filter(Boolean)
		.join(' · ');
}

export function isBooksAudit(entry: Pick<AuditLike, 'action'>): boolean {
	return BOOKS_AUDIT_PREFIXES.some((prefix) => entry.action.startsWith(prefix));
}

/**
 * U8's chips an entry falls under: cancelled (cancel, void, reverse), unlocks (a period lock made looser, or a GST filing
 * taken back), take-overs, edits (update, edit, save), backdated (keyed later than the level of its kind in Settings ›
 * Date rules; a kind with no level: dated before the day it was made, in India), and anything a super admin did.
 */
export function auditCategories(
	entry: AuditLike,
	superAdmins: ReadonlySet<string>,
	levels: Readonly<LateLevels>,
): AuditCategory[] {
	const out: AuditCategory[] = [];
	const action = entry.action;
	if (/cancel|void|reverse/.test(action)) out.push('cancelled');
	if (
		action.includes('unlock') ||
		// A GST filing taken back opens its months again.
		action === 'accounts.gst.filing_taken_back' ||
		(action === 'accounts.period.lock' &&
			entry.diffs.some((d) => (LOCK_RANK[String(d.after)] ?? 0) < (LOCK_RANK[String(d.before)] ?? 0)))
	)
		out.push('unlocks');
	if (action.includes('take_over')) out.push('takeovers');
	if (/\.(update|edit|save)$/.test(action) || action.endsWith('_template.edit')) out.push('edits');
	const { date: dated, backdated, keyedLate, lateKind } = entry.metadata;
	const late = lateKind
		? isKeyedLate({ action, keyedLate: Number(keyedLate), kind: lateKind as DateLateKind }, levels)
		: typeof dated === 'string' && dated < istDay(entry.createdAt);
	if (backdated === true || late) out.push('backdated');
	if (entry.actorUserId && superAdmins.has(entry.actorUserId)) out.push('superAdmin');
	return out;
}
