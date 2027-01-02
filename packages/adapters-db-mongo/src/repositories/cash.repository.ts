import {
	type BusinessSetOffShare,
	CashBox,
	CashSettings,
	CashSheet,
	CashSheetLine,
	ExpenseClaim,
	PettyExpense,
	type BonusPaid,
	type CashOverLimit,
	type ExpenseClaimStatus,
	type PayrollAdvance,
	type PayrollRun,
} from '@saha-textile/contracts';
import {
	cashBuyerOf,
	cashInShare,
	indiaDayStart,
	istDay,
	istDayBounds,
	panOf,
	payeeKey,
	type CashDays,
	type CashMatch,
	type CashPage,
	type CashPaid,
	type CashReceived,
	type CashRepository,
	type TransactionContext,
} from '@saha-textile/core-domain';

import { toOrderBuyer } from '../mappers';
import { EmployeeModel, PayrollAdvanceModel, PayrollRunModel } from '../models/bank.model';
import {
	CashBoxModel,
	CashSettingModel,
	CashSheetLineModel,
	CashSheetModel,
	CashTurnModel,
	type CashTurnDoc,
	ExpenseClaimModel,
	PettyExpenseModel,
} from '../models/cash.model';
import {
	CreditNoteModel,
	JournalLineModel,
	LedgerEntryModel,
	OrderModel,
	PaymentDisputeModel,
	PaymentModel,
	SupplierModel,
} from '../models/index';
import { PurchaseInvoiceModel, SupplierPaymentModel, type AggregateDoc } from '../models/purchasing.model';
import { PartyOpeningModel } from '../models/party-openings.model';
import { PaymentVoucherModel } from '../models/self-invoices.model';
import { sessionFrom } from '../transaction-manager';

const strip = (doc: AggregateDoc): Record<string, unknown> => {
	const { _id, ...rest } = doc;
	void _id;
	return rest;
};
const withId = (doc: AggregateDoc) => ({ ...strip(doc), id: doc._id });
const duplicate = (error: unknown, code: string): never => {
	if ((error as { code?: number }).code === 11000) throw new Error(code, { cause: error });
	throw error;
};
const escapeRegex = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const session = (context?: TransactionContext) => sessionFrom(context) ?? null;
const docOf = <T extends { id: string }>(value: T) => {
	const { id, ...rest } = value;
	return { _id: id, ...rest };
};

const sheetOf = (doc: AggregateDoc): CashSheet => CashSheet.parse(withId(doc));
const lineOf = (doc: AggregateDoc): CashSheetLine => CashSheetLine.parse(withId(doc));
const pettyOf = (doc: AggregateDoc): PettyExpense => PettyExpense.parse(withId(doc));
const claimOf = (doc: AggregateDoc): ExpenseClaim => ExpenseClaim.parse(withId(doc));

/** Counts behind every chip and one page, over the same filter. */
async function paged<C extends string>(
	model: typeof CashSheetModel,
	base: Record<string, unknown>,
	chips: Record<C, Record<string, unknown>>,
	chosen: C,
	paging: { page: number; pageSize: number; sort: Record<string, 1 | -1> },
) {
	const keys = Object.keys(chips) as C[];
	const [docs, total, ...counts] = await Promise.all([
		model
			.find({ ...base, ...chips[chosen] })
			.sort(paging.sort)
			.skip((paging.page - 1) * paging.pageSize)
			.limit(paging.pageSize)
			.lean<AggregateDoc[]>()
			.exec(),
		model.countDocuments({ ...base, ...chips[chosen] }).exec(),
		...keys.map((key) => model.countDocuments({ ...base, ...chips[key] }).exec()),
	]);
	return { docs, total, counts: Object.fromEntries(keys.map((key, at) => [key, counts[at]])) as Record<C, number> };
}

const matchOf = (match: CashMatch | null): Record<string, unknown> =>
	match ? { $or: [{ boxId: { $in: match.boxIds ?? [] } }, { openedBy: { $in: match.people ?? [] } }] } : {};

/** An order read for its buyer alone, and those orders' buyers as the cash limit knows them, by order. */
type OrderBuyerRow = { _id: string; userId?: string | null; buyer?: unknown };
const buyersOf = (orders: readonly OrderBuyerRow[]) =>
	new Map(orders.map((row) => [row._id, cashBuyerOf({ userId: row.userId, buyer: toOrderBuyer(row.buyer) })]));

const DAY_MS = 86_400_000;
/** A day's turns are kept this long after it, well past any payment or receipt still being saved for that day. */
const TURN_KEPT_DAYS = 7;

/** Payments that came in; one taken back as entered wrongly (`void`) or still on its way never did. */
const CAME_IN = { $in: ['received', 'partRefunded', 'refunded'] };
/** Money a buyer handed over in cash: at a counter, or to our own staff on delivery. What a courier took is not here. */
const IN_CASH = {
	$or: [{ method: 'cash' }, { method: 'cashOnDelivery', collector: { $ne: 'courier' } }],
	state: CAME_IN,
};
/** A cash receipt on a business's account; receipts saved before the method was kept begin their note with it. */
const CASH_RECEIPT = { kind: 'receipt', $or: [{ method: 'cash' }, { method: null, note: /^cash( · |$)/ }] };

/** A business's cash receipt as the limit reads it. */
type CashReceiptRow = { businessId: string; documentId: string; documentNumber?: string | null; amountINR: number };

/** Cash (accounts brief O1–O14) in MongoDB. */
export class MongoCashRepository implements CashRepository {
	async takeTurns(turns: readonly string[], day: string | null, context: TransactionContext): Promise<void> {
		const expiresAt = day ? new Date(Date.parse(`${day}T00:00:00Z`) + TURN_KEPT_DAYS * DAY_MS) : null;
		// One after the other and always in the same order, so two transactions never each hold what the other wants. Sent
		// together: a year of months is held no longer than one.
		await CashTurnModel.bulkWrite(
			[...new Set(turns)].sort().map((turn) => ({
				updateOne: {
					filter: { _id: turn },
					update: { $inc: { turns: 1 }, $set: { expiresAt } },
					upsert: true,
				},
			})),
			{ ordered: true, session: sessionFrom(context) },
		);
	}

	async turnsTaken(turn: string, context?: TransactionContext): Promise<number> {
		const row = await CashTurnModel.findById(turn)
			.session(sessionFrom(context) ?? null)
			.lean<CashTurnDoc>()
			.exec();
		return row?.turns ?? 0;
	}

	async ledgerDays(
		ledgerId: string,
		from: string,
		context?: TransactionContext,
	): Promise<{ booked: CashDays; own: CashDays }> {
		const rows = await JournalLineModel.aggregate<{ _id: { date: string; own: string }; paise: number }>([
			{ $match: { ledgerId } },
			{
				$group: {
					_id: { date: '$date', own: { $ifNull: ['$ownDate', '$date'] } },
					paise: { $sum: { $subtract: [{ $ifNull: ['$debitPaise', 0] }, { $ifNull: ['$creditPaise', 0] }] } },
				},
			},
		])
			.session(session(context))
			.exec();
		const daysBy = (day: 'date' | 'own'): CashDays => {
			const days = new Map<string, number>();
			let beforePaise = 0;
			for (const row of rows) {
				const on = row._id[day];
				if (on < from) beforePaise += row.paise;
				else days.set(on, (days.get(on) ?? 0) + row.paise);
			}
			return { beforePaise, days: [...days].map(([date, paise]) => ({ date, paise })) };
		};
		return { booked: daysBy('date'), own: daysBy('own') };
	}

	async cashReceivedOn(day: string, context?: TransactionContext): Promise<CashReceived[]> {
		const taken = [
			...(await this.cashReceived({ receivedOn: day }, context)),
			...(await this.cashPaidBack({ 'recoveries.on': day }, (on) => on === day, context)),
		];
		const from = indiaDayStart(day);
		const receipts = await LedgerEntryModel.find(
			{ ...CASH_RECEIPT, at: { $gte: from.toISOString(), $lt: new Date(from.getTime() + DAY_MS).toISOString() } },
			{ businessId: 1, documentId: 1, amountINR: 1 },
		)
			.session(session(context))
			.lean<CashReceiptRow[]>()
			.exec();
		if (!receipts.length) return taken;
		// Entered wrongly and turned round since: that money never came.
		const wrong = await LedgerEntryModel.find(
			{ documentId: { $in: receipts.map((row) => row.documentId) }, kind: 'receiptReversed' },
			{ documentId: 1 },
		)
			.session(session(context))
			.lean<CashReceiptRow[]>()
			.exec();
		const undone = new Set(wrong.map((row) => row.documentId));
		// One record holds a business that sells to us and one that buys from us.
		const businesses = await SupplierModel.find(
			{ _id: { $in: [...new Set(receipts.map((row) => row.businessId))] } },
			{ gstin: 1, pan: 1 },
		)
			.session(session(context))
			.lean<Array<{ _id: string; gstin?: string | null; pan?: string | null }>>()
			.exec();
		const known = new Map(businesses.map((row) => [row._id, row]));
		return [
			...taken,
			...receipts
				.filter((row) => !undone.has(row.documentId))
				.map((row) => ({
					orderId: null,
					// A receipt lowers what the business owes, so its row is a minus.
					paise: Math.round(-row.amountINR * 100),
					buyer: {
						customerId: null,
						businessId: row.businessId,
						gstin: known.get(row.businessId)?.gstin ?? null,
						pan: known.get(row.businessId)?.pan ?? null,
						mobile: null,
					},
				})),
		];
	}

	async cashReceivedFor(orderIds: readonly string[], context?: TransactionContext): Promise<CashReceived[]> {
		const orderId = { $in: [...orderIds] };
		const taken = [
			...(await this.cashOnOpeningBills(orderIds, context)),
			...(await this.cashReceived({ orderId }, context)),
			...(await this.cashPaidBack({ orderId }, () => true, context)),
		];
		// A receipt on account leaves a share on each order it settles, with the receipt's own number: the shares of
		// those that were in cash count too. A receipt taken back voids its shares, so they are not found here.
		const shares = await PaymentModel.find(
			{ orderId, method: 'onAccount', state: CAME_IN, receiptNumber: { $type: 'string' } },
			{ orderId: 1, amountINR: 1, receiptNumber: 1 },
		)
			.session(session(context))
			.lean<Array<{ orderId: string; amountINR?: number; receiptNumber: string }>>()
			.exec();
		if (!shares.length) return taken;
		const orders = await OrderModel.find(
			{ _id: { $in: [...new Set(shares.map((share) => share.orderId))] } },
			{ buyer: 1, userId: 1 },
		)
			.session(session(context))
			.lean<OrderBuyerRow[]>()
			.exec();
		const buyers = buyersOf(orders);
		const receipts = await LedgerEntryModel.find(
			{
				...CASH_RECEIPT,
				side: 'receivable',
				businessId: { $in: [...buyers.values()].flatMap((buyer) => buyer.businessId ?? []) },
			},
			{ businessId: 1, documentId: 1, documentNumber: 1, amountINR: 1 },
		)
			.session(session(context))
			.lean<CashReceiptRow[]>()
			.exec();
		const cash = new Map(
			receipts.flatMap((row) => (row.documentNumber ? [[row.documentNumber, row] as const] : [])),
		);
		// TDS the business deducted settles its orders beside the cash, and is no cash.
		const deducted = await LedgerEntryModel.find(
			{ documentId: { $in: receipts.map((row) => row.documentId) }, kind: 'tdsDeducted' },
			{ documentId: 1, amountINR: 1 },
		)
			.session(session(context))
			.lean<CashReceiptRow[]>()
			.exec();
		const tds = new Map(deducted.map((row) => [row.documentId, Math.round(-row.amountINR * 100)]));
		return [
			...taken,
			...shares.flatMap((share) => {
				const receipt = cash.get(share.receiptNumber);
				const buyer = buyers.get(share.orderId);
				if (!receipt || !buyer) return [];
				const paise = cashInShare(
					Math.round((share.amountINR ?? 0) * 100),
					Math.round(-receipt.amountINR * 100),
					tds.get(receipt.documentId) ?? 0,
				);
				return [{ orderId: share.orderId, paise, buyer }];
			}),
		];
	}

	/** The cash that receipts put on a customer's opening bills: one of these is one transaction, as an order is. */
	private async cashOnOpeningBills(ids: readonly string[], context?: TransactionContext): Promise<CashReceived[]> {
		const openings = await PartyOpeningModel.find({ _id: { $in: [...ids] } })
			.session(session(context))
			.lean<Array<{ _id: string; businessId: string; businessSetOffs?: BusinessSetOffShare[] }>>()
			.exec();
		return openings.flatMap((opening) =>
			(opening.businessSetOffs ?? [])
				.filter((share) => !share.undone && share.cashINR)
				.map((share) => ({
					orderId: opening._id,
					paise: Math.round((share.cashINR as number) * 100),
					buyer: {
						customerId: null,
						businessId: opening.businessId,
						gstin: null,
						pan: null,
						mobile: null,
					},
				})),
		);
	}

	/** Cash a buyer paid back after a lost card dispute, kept on the dispute's own record. */
	private async cashPaidBack(
		which: Record<string, unknown>,
		counts: (on: string) => boolean,
		context?: TransactionContext,
	): Promise<CashReceived[]> {
		const disputes = await PaymentDisputeModel.find(
			{ ...which, 'recoveries.method': 'cash' },
			{ orderId: 1, recoveries: 1 },
		)
			.session(session(context))
			.lean<
				Array<{
					orderId: string;
					recoveries: Array<{ on: string; method?: string | null; amountINR: number }>;
				}>
			>()
			.exec();
		if (!disputes.length) return [];
		const orders = await OrderModel.find(
			{ _id: { $in: [...new Set(disputes.map((dispute) => dispute.orderId))] } },
			{ buyer: 1, userId: 1 },
		)
			.session(session(context))
			.lean<OrderBuyerRow[]>()
			.exec();
		const buyers = buyersOf(orders);
		return disputes.flatMap((dispute) =>
			dispute.recoveries
				.filter((row) => row.method === 'cash' && counts(row.on))
				.map((row) => ({
					orderId: dispute.orderId,
					paise: Math.round(row.amountINR * 100),
					buyer: buyers.get(dispute.orderId) ?? cashBuyerOf({}),
				})),
		);
	}

	private async cashReceived(which: Record<string, unknown>, context?: TransactionContext): Promise<CashReceived[]> {
		const payments = await PaymentModel.find({ ...which, ...IN_CASH }, { orderId: 1, amountINR: 1 })
			.session(session(context))
			.lean<Array<{ orderId: string; amountINR?: number }>>()
			.exec();
		const orders = await OrderModel.find(
			{ _id: { $in: [...new Set(payments.map((payment) => payment.orderId))] } },
			{ buyer: 1, userId: 1, 'history.detail.creditNoteId': 1 },
		)
			.session(session(context))
			.lean<Array<OrderBuyerRow & { history?: Array<{ detail?: { creditNoteId?: string } }> }>>()
			.exec();
		// An exchange's new bill is paid first with its credit note's money, which goes round the till: only the rest was
		// handed over by the buyer.
		const exchanged = new Map(
			orders.flatMap((order) => {
				const noteId = order.history?.find((entry) => entry.detail?.creditNoteId)?.detail?.creditNoteId;
				return noteId ? [[order._id, noteId] as const] : [];
			}),
		);
		const notes = exchanged.size
			? await CreditNoteModel.find({ _id: { $in: [...exchanged.values()] } }, { totalINR: 1 })
					.session(session(context))
					.lean<Array<{ _id: string; totalINR?: number }>>()
					.exec()
			: [];
		const credit = new Map(notes.map((note) => [note._id, Math.round((note.totalINR ?? 0) * 100)]));
		const buyers = buyersOf(orders);
		return payments.map((payment) => ({
			orderId: payment.orderId,
			paise: Math.max(
				0,
				Math.round((payment.amountINR ?? 0) * 100) - (credit.get(exchanged.get(payment.orderId) ?? '') ?? 0),
			),
			buyer: buyers.get(payment.orderId) ?? cashBuyerOf({}),
		}));
	}

	async cashPaid(from: string, to: string, context?: TransactionContext): Promise<CashPaid[]> {
		const within = { $gte: from, $lte: to };
		const vouchers = await PaymentVoucherModel.find({ mode: 'cash', date: within, status: { $ne: 'cancelled' } })
			.session(session(context))
			.lean<
				Array<{
					_id: string;
					number: string;
					date: string;
					amountINR: number;
					supplierId: string;
					payeeName: string;
					supplierPaymentId?: string | null;
					against: { kind: string; id: string; number: string; detail?: string | null };
					cashOverLimit?: CashOverLimit | null;
				}>
			>()
			.exec();
		const payments = await SupplierPaymentModel.find({ mode: 'cash', paidOn: within, reversedAt: null })
			.session(session(context))
			.lean<
				Array<{
					_id: string;
					supplierId: string;
					purchaseEntryId: string;
					amountINR: number;
					paidOn: string;
					cashOverLimit?: CashOverLimit | null;
				}>
			>()
			.exec();
		const entries = await PurchaseInvoiceModel.find(
			{ _id: { $in: [...new Set(payments.map((payment) => payment.purchaseEntryId))] } },
			{ number: 1, billNumber: 1 },
		)
			.session(session(context))
			.lean<Array<{ _id: string; number?: string | null; billNumber?: string | null }>>()
			.exec();
		const petty = (
			await PettyExpenseModel.find({ date: within }).session(session(context)).lean<AggregateDoc[]>().exec()
		).map(pettyOf);
		const suppliers = await SupplierModel.find(
			{ _id: { $in: [...new Set([...vouchers, ...payments].map((row) => row.supplierId))] } },
			{ legalName: 1, gstin: 1, pan: 1 },
		)
			.session(session(context))
			.lean<Array<{ _id: string; legalName: string; gstin?: string | null; pan?: string | null }>>()
			.exec();
		const known = new Map(suppliers.map((row) => [row._id, row]));
		const payeeOf = (supplierId: string, name: string) => {
			const supplier = known.get(supplierId);
			return { supplierId, pan: panOf(supplier ?? {}) || null, name: supplier?.legalName ?? name };
		};
		// A supplier bill's payment has a paper of its own, a payment voucher too: it is counted once, as the payment.
		const papers = new Map(
			vouchers.flatMap((v) => (v.supplierPaymentId ? [[v.supplierPaymentId, v] as const] : [])),
		);
		const entryOf = new Map(entries.map((entry) => [entry._id, entry]));
		return [
			...payments.map((payment): CashPaid => {
				const entry = entryOf.get(payment.purchaseEntryId);
				return {
					kind: 'supplierBill',
					id: payment.purchaseEntryId,
					number: papers.get(payment._id)?.number ?? entry?.number ?? '',
					day: payment.paidOn,
					paise: Math.round(payment.amountINR * 100),
					payee: payeeOf(payment.supplierId, ''),
					what: [entry?.number, entry?.billNumber].filter(Boolean).join(' · '),
					expenseBillId: null,
					answer: payment.cashOverLimit ?? null,
				};
			}),
			...vouchers
				.filter((voucher) => voucher.against.kind !== 'purchaseEntry')
				.map((voucher): CashPaid => ({
					kind: 'paymentVoucher',
					id: voucher._id,
					number: voucher.number,
					day: voucher.date,
					paise: Math.round(voucher.amountINR * 100),
					payee: payeeOf(voucher.supplierId, voucher.payeeName),
					what: [voucher.against.number, voucher.against.detail].filter(Boolean).join(' · '),
					expenseBillId: voucher.against.kind === 'expenseBill' ? voucher.against.id : null,
					answer: voucher.cashOverLimit ?? null,
				})),
			...petty.map((row): CashPaid => ({
				kind: 'pettyExpense',
				id: row.id,
				number: row.number,
				day: row.date,
				paise: row.amountPaise,
				payee: {
					supplierId: null,
					pan: panOf({ gstin: row.gst?.supplierGstin ?? null }) || null,
					name: row.paidTo,
				},
				what: `${row.headName} · ${row.whatFor}`,
				expenseBillId: null,
				answer: row.cashOverLimit ?? null,
			})),
			...(await this.cashPaidToStaff(from, to, context)),
		];
	}

	/**
	 * Cash paid to staff: net pay, a bonus and an advance paid from cash, each as its own record says it left (`paidInCash`,
	 * `inCash`), and an expense claim paid back from a cash box. A bonus or an advance undone was never paid.
	 */
	private async cashPaidToStaff(from: string, to: string, context?: TransactionContext): Promise<CashPaid[]> {
		const within = { $gte: from, $lte: to };
		const [first, after] = istDayBounds(from, to);
		const at = session(context);
		const runs = await PayrollRunModel.find({ paidInCash: true, paidOn: within })
			.session(at)
			.lean<Array<Pick<PayrollRun, 'month' | 'paidOn' | 'rows'>>>()
			.exec();
		const advances = await PayrollAdvanceModel.find({ inCash: true, givenOn: within, undone: null })
			.session(at)
			.lean<Array<Omit<PayrollAdvance, 'id'>>>()
			.exec();
		const withBonus = await EmployeeModel.find(
			{ bonusPaid: { $elemMatch: { inCash: true, paidOn: within } } },
			{ bonusPaid: 1 },
		)
			.session(at)
			.lean<Array<{ _id: string; bonusPaid: BonusPaid[] }>>()
			.exec();
		const claims = (
			await ExpenseClaimModel.find({
				status: 'paid',
				payBoxId: { $type: 'string' },
				paidAt: { $gte: first, $lt: after },
			})
				.session(at)
				.lean<AggregateDoc[]>()
				.exec()
		).map(claimOf);
		const people = await EmployeeModel.find(
			{
				$or: [
					{
						_id: {
							$in: [
								...runs.flatMap((run) => run.rows.map((row) => row.employeeId)),
								...advances.map((advance) => advance.employeeId),
								...withBonus.map((person) => person._id),
							],
						},
					},
					{ userId: { $in: claims.map((claim) => claim.staffUserId) } },
				],
			},
			{ name: 1, pan: 1, userId: 1 },
		)
			.session(at)
			.lean<Array<{ _id: string; name: string; pan?: string; userId?: string | null }>>()
			.exec();
		const byId = new Map(people.map((person) => [person._id, person]));
		const byLogin = new Map(people.map((person) => [person.userId, person]));
		const staff = (person: (typeof people)[number] | undefined, name: string): CashPaid['payee'] => ({
			supplierId: null,
			employeeId: person?._id ?? null,
			pan: person?.pan?.toUpperCase() || null,
			name: person?.name ?? name,
		});
		return [
			...runs.flatMap((run) =>
				run.rows
					.filter((row) => row.netPaise > 0)
					.map((row): CashPaid => ({
						kind: 'payroll',
						id: run.month,
						number: row.payslipNo ?? '',
						day: run.paidOn as string,
						paise: row.netPaise,
						payee: staff(byId.get(row.employeeId), row.name),
						what: run.month,
						expenseBillId: null,
						answer: row.cashOverLimit ?? null,
					})),
			),
			...withBonus.flatMap((person) =>
				person.bonusPaid
					.filter((part) => part.inCash && !part.undone && part.paidOn >= from && part.paidOn <= to)
					.map((part): CashPaid => ({
						kind: 'bonus',
						id: part.paymentId,
						number: '',
						day: part.paidOn,
						paise: part.paise,
						payee: staff(byId.get(person._id), ''),
						what: part.year,
						expenseBillId: null,
						answer: part.cashOverLimit ?? null,
					})),
			),
			...advances.map((advance): CashPaid => ({
				kind: 'staffAdvance',
				id: advance.employeeId,
				number: '',
				day: advance.givenOn,
				paise: advance.amountPaise,
				payee: staff(byId.get(advance.employeeId), ''),
				what: advance.note,
				expenseBillId: null,
				answer: advance.cashOverLimit ?? null,
			})),
			...claims.map((claim): CashPaid => ({
				kind: 'expenseClaim',
				id: claim.id,
				number: claim.number,
				day: istDay(claim.paidAt as string),
				paise: claim.amountPaise,
				payee: staff(byLogin.get(claim.staffUserId), claim.staffName),
				what: `${claim.headName} · ${claim.whatFor}`,
				expenseBillId: null,
				answer: claim.cashOverLimit ?? null,
			})),
		];
	}

	async settings(context?: TransactionContext): Promise<CashSettings | null> {
		const doc = await CashSettingModel.findById('cash').session(session(context)).lean<AggregateDoc>().exec();
		return doc ? CashSettings.parse(strip(doc)) : null;
	}

	async saveSettings(settings: CashSettings, context?: TransactionContext): Promise<void> {
		await CashSettingModel.replaceOne(
			{ _id: 'cash' },
			{ _id: 'cash', ...settings },
			{ upsert: true, session: sessionFrom(context) },
		).exec();
	}

	async boxes(context?: TransactionContext): Promise<CashBox[]> {
		const docs = await CashBoxModel.find({})
			.sort({ name: 1 })
			.session(session(context))
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map((doc) => CashBox.parse(withId(doc)));
	}

	async box(id: string, context?: TransactionContext): Promise<CashBox | null> {
		const doc = await CashBoxModel.findById(id).session(session(context)).lean<AggregateDoc>().exec();
		return doc ? CashBox.parse(withId(doc)) : null;
	}

	async saveBox(box: CashBox, context?: TransactionContext): Promise<void> {
		await CashBoxModel.replaceOne({ _id: box.id }, docOf(box), { upsert: true, session: sessionFrom(context) })
			.exec()
			.catch((error: unknown) => duplicate(error, 'duplicate_cash_box_ledger'));
	}

	async sheet(id: string, context?: TransactionContext): Promise<CashSheet | null> {
		const doc = await CashSheetModel.findById(id).session(session(context)).lean<AggregateDoc>().exec();
		return doc ? sheetOf(doc) : null;
	}

	async openSheet(boxId: string, context?: TransactionContext): Promise<CashSheet | null> {
		const doc = await CashSheetModel.findOne({ boxId, status: 'open' })
			.session(session(context))
			.lean<AggregateDoc>()
			.exec();
		return doc ? sheetOf(doc) : null;
	}

	async sheetOn(boxId: string, date: string, context?: TransactionContext): Promise<CashSheet | null> {
		const doc = await CashSheetModel.findOne({ boxId, date }).session(session(context)).lean<AggregateDoc>().exec();
		return doc ? sheetOf(doc) : null;
	}

	async lastSheetOn(boxId: string, day: string, context?: TransactionContext): Promise<CashSheet | null> {
		const doc = await CashSheetModel.findOne({ boxId, date: { $lte: day } })
			.sort({ date: -1 })
			.session(session(context))
			.lean<AggregateDoc>()
			.exec();
		return doc ? sheetOf(doc) : null;
	}

	async unsettled(boxId: string, context?: TransactionContext): Promise<CashSheet[]> {
		const docs = await CashSheetModel.find({ boxId, status: 'difference' })
			.sort({ date: 1 })
			.session(session(context))
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map(sheetOf);
	}

	async insertSheet(sheet: CashSheet, context?: TransactionContext): Promise<void> {
		await CashSheetModel.create([docOf(sheet)], { session: sessionFrom(context) }).catch((error: unknown) =>
			duplicate(error, 'cash_sheet_exists'),
		);
	}

	async saveSheet(sheet: CashSheet, expectedVersion: number, context?: TransactionContext): Promise<CashSheet> {
		const next = { ...sheet, version: expectedVersion + 1 };
		const result = await CashSheetModel.replaceOne({ _id: sheet.id, version: expectedVersion }, docOf(next), {
			session: sessionFrom(context),
		}).exec();
		if (result.matchedCount === 0) throw new Error('cash_sheet_changed');
		return next;
	}

	async listSheets(
		query: Parameters<CashRepository['listSheets']>[0],
	): Promise<CashPage<CashSheet, 'all' | 'difference' | 'open'>> {
		const base = {
			date: { $gte: query.from, $lte: query.to },
			...(query.locationIds ? { locationId: { $in: [...query.locationIds] } } : {}),
			...matchOf(query.match),
		};
		const { docs, total, counts } = await paged(
			CashSheetModel,
			base,
			{ all: {}, difference: { status: 'difference' }, open: { status: 'open' } },
			query.chip,
			{ page: query.page, pageSize: query.pageSize, sort: { date: -1, _id: -1 } },
		);
		return { items: docs.map(sheetOf), total, counts };
	}

	async suspenseDue(today: string): Promise<CashSheet[]> {
		const ended = { how: 'excess_suspense', suspenseUntil: { $lte: today }, releaseVoucherId: null };
		const docs = await CashSheetModel.find({
			$or: [
				{
					'settlement.how': ended.how,
					'settlement.suspenseUntil': ended.suspenseUntil,
					'settlement.releaseVoucherId': null,
				},
				{ earlierSettlements: { $elemMatch: ended } },
			],
		})
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map(sheetOf);
	}

	async unfinishedIn(month: string): Promise<CashSheet[]> {
		const docs = await CashSheetModel.find({
			date: { $gte: `${month}-01`, $lte: `${month}-31` },
			status: { $in: ['open', 'difference'] },
		})
			.sort({ date: 1 })
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map(sheetOf);
	}

	async insertLine(line: CashSheetLine, context?: TransactionContext): Promise<void> {
		await CashSheetLineModel.create([docOf(line)], { session: sessionFrom(context) }).catch((error: unknown) =>
			duplicate(error, 'duplicate_cash_line'),
		);
	}

	async linesOf(sheetId: string, context?: TransactionContext): Promise<CashSheetLine[]> {
		const docs = await CashSheetLineModel.find({ sheetId })
			.sort({ at: 1, _id: 1 })
			.session(session(context))
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map(lineOf);
	}

	async adoptLines(boxId: string, sheetId: string, context?: TransactionContext): Promise<number> {
		const result = await CashSheetLineModel.updateMany(
			{ boxId, sheetId: null },
			{ $set: { sheetId } },
			{ session: sessionFrom(context) },
		).exec();
		return result.modifiedCount;
	}

	async sheetTotals(sheetIds: readonly string[]): Promise<Record<string, { inPaise: number; outPaise: number }>> {
		const rows = await CashSheetLineModel.aggregate<{ _id: string; inPaise: number; outPaise: number }>([
			{ $match: { sheetId: { $in: [...sheetIds] } } },
			{ $group: { _id: '$sheetId', inPaise: { $sum: '$inPaise' }, outPaise: { $sum: '$outPaise' } } },
		]).exec();
		return Object.fromEntries(rows.map((row) => [row._id, { inPaise: row.inPaise, outPaise: row.outPaise }]));
	}

	async insertPetty(expense: PettyExpense, context?: TransactionContext): Promise<void> {
		await PettyExpenseModel.create([{ ...docOf(expense), paidToKey: payeeKey(expense.paidTo) }], {
			session: sessionFrom(context),
		}).catch((error: unknown) => duplicate(error, 'duplicate_petty_expense'));
	}

	async petty(id: string): Promise<PettyExpense | null> {
		const doc = await PettyExpenseModel.findById(id).lean<AggregateDoc>().exec();
		return doc ? pettyOf(doc) : null;
	}

	async pettyPaidOn(date: string, paidTo: string, context?: TransactionContext): Promise<number> {
		const [row] = await PettyExpenseModel.aggregate<{ paise: number }>([
			{ $match: { date, paidToKey: payeeKey(paidTo) } },
			{ $group: { _id: null, paise: { $sum: '$amountPaise' } } },
		])
			.session(session(context))
			.exec();
		return row?.paise ?? 0;
	}

	async pettySameOn(
		date: string,
		paidTo: string,
		amountPaise: number,
		context?: TransactionContext,
	): Promise<string | null> {
		const doc = await PettyExpenseModel.findOne({ date, paidToKey: payeeKey(paidTo), amountPaise })
			.sort({ number: -1 })
			.session(session(context))
			.lean<AggregateDoc>()
			.exec();
		return doc ? String(doc.number) : null;
	}

	async pettySinceRefill(boxId: string, context?: TransactionContext): Promise<PettyExpense[]> {
		const docs = await PettyExpenseModel.find({ boxId, refillId: null })
			.sort({ date: 1, number: 1 })
			.session(session(context))
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map(pettyOf);
	}

	async markRefilled(ids: readonly string[], refillId: string, context?: TransactionContext): Promise<void> {
		await PettyExpenseModel.updateMany(
			{ _id: { $in: [...ids] }, refillId: null },
			{ $set: { refillId } },
			{ session: sessionFrom(context) },
		).exec();
	}

	async listPetty(
		query: Parameters<CashRepository['listPetty']>[0],
	): Promise<{ items: PettyExpense[]; total: number; totalPaise: number }> {
		const search = query.search
			? {
					$or: ['number', 'paidTo', 'whatFor', 'headName'].map((field) => ({
						[field]: { $regex: escapeRegex(query.search), $options: 'i' },
					})),
				}
			: {};
		const filter = {
			date: { $gte: query.from, $lte: query.to },
			...(query.boxIds ? { boxId: { $in: [...query.boxIds] } } : {}),
			...search,
		};
		const [docs, total, sums] = await Promise.all([
			PettyExpenseModel.find(filter)
				.sort({ date: -1, number: -1 })
				.skip((query.page - 1) * query.pageSize)
				.limit(query.pageSize)
				.lean<AggregateDoc[]>()
				.exec(),
			PettyExpenseModel.countDocuments(filter).exec(),
			PettyExpenseModel.aggregate<{ paise: number }>([
				{ $match: filter },
				{ $group: { _id: null, paise: { $sum: '$amountPaise' } } },
			]).exec(),
		]);
		return { items: docs.map(pettyOf), total, totalPaise: sums[0]?.paise ?? 0 };
	}

	async insertClaim(claim: ExpenseClaim, context?: TransactionContext): Promise<void> {
		await ExpenseClaimModel.create([docOf(claim)], { session: sessionFrom(context) }).catch((error: unknown) =>
			duplicate(error, 'duplicate_expense_claim'),
		);
	}

	async claim(id: string, context?: TransactionContext): Promise<ExpenseClaim | null> {
		const doc = await ExpenseClaimModel.findById(id).session(session(context)).lean<AggregateDoc>().exec();
		return doc ? claimOf(doc) : null;
	}

	async saveClaim(claim: ExpenseClaim, expectedVersion: number, context?: TransactionContext): Promise<ExpenseClaim> {
		const next = { ...claim, version: expectedVersion + 1 };
		const result = await ExpenseClaimModel.replaceOne({ _id: claim.id, version: expectedVersion }, docOf(next), {
			session: sessionFrom(context),
		}).exec();
		if (result.matchedCount === 0) throw new Error('expense_claim_changed');
		return next;
	}

	async listClaims(
		query: Parameters<CashRepository['listClaims']>[0],
	): Promise<CashPage<ExpenseClaim, 'all' | ExpenseClaimStatus>> {
		const search = query.search
			? {
					$or: ['number', 'staffName', 'whatFor', 'headName'].map((field) => ({
						[field]: { $regex: escapeRegex(query.search), $options: 'i' },
					})),
				}
			: {};
		const base = {
			spentOn: { $gte: query.from, $lte: query.to },
			...(query.locationIds ? { locationId: { $in: [...query.locationIds] } } : {}),
			...search,
		};
		const { docs, total, counts } = await paged(
			ExpenseClaimModel,
			base,
			{
				all: {},
				waiting: { status: 'waiting' },
				approved: { status: 'approved' },
				paid: { status: 'paid' },
				rejected: { status: 'rejected' },
			},
			query.chip,
			{ page: query.page, pageSize: query.pageSize, sort: { spentOn: -1, _id: -1 } },
		);
		return { items: docs.map(claimOf), total, counts };
	}

	async claimsForPayroll(): Promise<ExpenseClaim[]> {
		const docs = await ExpenseClaimModel.find({ status: 'approved', payBack: 'salary', payrollRunId: null })
			.sort({ spentOn: 1 })
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map(claimOf);
	}
}
