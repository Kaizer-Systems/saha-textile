import { randomUUID } from 'node:crypto';

import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
	TdsChallan,
	TdsChallanWrite,
	TdsQuoteQuery,
	type PaymentVoucher,
	type TdsChoice,
	type TdsDeduction,
	type TdsOnPayment,
	type TdsPayableRow,
	type TdsQuote,
	type TdsReceivable,
	type TdsStatementImport,
	type TdsStatementImportResult,
} from '@saha-textile/contracts';
import {
	defaultStockLocation,
	entriesOn,
	financialYearStart,
	istDay,
	matchTdsStatement,
	panOf,
	quarterMonths,
	salaryTdsDeductions,
	tdsChallanPosting,
	tdsChoiceFor,
	tdsChoices,
	tdsPayableRows,
	tdsQuote,
	readTdsStatement,
	type LocationRepository,
	type PaymentVoucherRepository,
	type PayrollRunRepository,
	type SupplierRepository,
	type TdsRepository,
	type TransactionContext,
	type TransactionManagerPort,
} from '@saha-textile/core-domain';

import { AccountsTemplatesService } from '../accounts-templates/accounts-templates.service';
import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { isBank } from '../cash/cash-books';
import {
	LOCATION_REPOSITORY,
	PAYMENT_VOUCHER_REPOSITORY,
	PAYROLL_RUN_REPOSITORY,
	SUPPLIER_REPOSITORY,
	TDS_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { accountsRefusal } from './accounts-refusal';
import { EditLogService } from './edit-log';
import { LedgerService } from './ledger.service';

const refuse = (code: string) => new BadRequestException(accountsRefusal(code));

/**
 * The first and last days of the quarter a day falls in; the financial year's quarters (April to June…) are the
 * calendar's, so a statement's deductions are matched against all of their quarters'.
 */
export function quarterBounds(day: string): [string, string] {
	const year = Number(day.slice(0, 4));
	const first = Number(day.slice(5, 7)) - ((Number(day.slice(5, 7)) - 1) % 3);
	const last = first + 2;
	const pad = (n: number) => String(n).padStart(2, '0');
	return [`${year}-${pad(first)}-01`, `${year}-${pad(last)}-${new Date(Date.UTC(year, last, 0)).getUTCDate()}`];
}

/** TDS worked out for a payment, before it is kept. */
export interface TdsWorked {
	choice: TdsChoice;
	quote: Omit<TdsQuote, 'paidThisYearINR' | 'paidThisMonthINR'>;
	supplierId: string;
	partyName: string;
	partyPan: string;
	baseINR: number;
	amountINR: number;
}

/**
 * Brief 26 B2, B3: TDS on payments to suppliers. The sections, rates and limits come from the TDS sections rule set
 * (RS-TDS) installed for the company, as on the payment's day; the year's and month's payments to the payee come
 * from their payment vouchers. A deduction is kept with its payment and leaves when the payment is reversed; TDS
 * payable lists each month and section with its due date and challans, and a quarter's deductions make the 26Q.
 */
@Injectable()
export class TdsService {
	constructor(
		@Inject(TDS_REPOSITORY) private readonly store: TdsRepository,
		@Inject(SUPPLIER_REPOSITORY) private readonly suppliers: Pick<SupplierRepository, 'findById'>,
		@Inject(PAYMENT_VOUCHER_REPOSITORY) private readonly vouchers: Pick<PaymentVoucherRepository, 'forSupplier'>,
		@Inject(AccountsTemplatesService)
		private readonly templates: Pick<AccountsTemplatesService, 'ruleSetEntries' | 'kind'>,
		@Inject(LedgerService) private readonly ledger: Pick<LedgerService, 'post' | 'chart'>,
		@Inject(TRANSACTION_MANAGER) private readonly tx: TransactionManagerPort,
		@Inject(LOCATION_REPOSITORY) private readonly locations: Pick<LocationRepository, 'list'>,
		@Inject(EditLogService) private readonly log: Pick<EditLogService, 'append'>,
		/** REQUEST-37: salary TDS from the posted payroll runs joins TDS payable. */
		@Inject(PAYROLL_RUN_REPOSITORY) private readonly payroll: Pick<PayrollRunRepository, 'list'>,
	) {}

	private async entries(day: string) {
		return entriesOn(await this.templates.ruleSetEntries('RS-TDS', day), await this.templates.kind(), day);
	}

	/** The sections a payment on this day can deduct under. */
	async choices(day: string): Promise<TdsChoice[]> {
		return tdsChoices(await this.entries(day));
	}

	/** What was paid to the supplier so far this financial year, and this month, before this day (TDS included). */
	private async paidSoFar(supplierId: string, day: string): Promise<{ year: number; month: number }> {
		const from = financialYearStart(day);
		const paid = (await this.vouchers.forSupplier(supplierId)).filter(
			(v) => v.status === 'paid' && v.date >= from && v.date <= day,
		);
		const sum = (rows: typeof paid) => Math.round(rows.reduce((s, v) => s + v.amountINR + v.tdsINR, 0) * 100) / 100;
		return { year: sum(paid), month: sum(paid.filter((v) => v.date.startsWith(day.slice(0, 7)))) };
	}

	/** B2: whether TDS applies to a payment, at what rate, and the TDS. */
	async work(
		tds: TdsOnPayment,
		supplierId: string,
		day: string,
	): Promise<TdsWorked & { paid: { year: number; month: number } }> {
		const choice = tdsChoiceFor(await this.entries(day), tds.key);
		if (!choice) throw refuse('tds_section_unknown');
		const supplier = await this.suppliers.findById(supplierId);
		if (!supplier) throw refuse('tds_supplier_unknown');
		const pan = panOf(supplier);
		const paid = await this.paidSoFar(supplierId, day);
		const quote = tdsQuote(choice, {
			baseINR: tds.baseINR,
			noPan: !pan,
			paidThisYearINR: paid.year,
			paidThisMonthINR: paid.month,
		});
		return {
			choice,
			quote,
			supplierId,
			partyName: supplier.legalName,
			partyPan: pan,
			baseINR: tds.baseINR,
			amountINR: quote.amountINR,
			paid,
		};
	}

	async quote(query: TdsQuoteQuery): Promise<TdsQuote> {
		const worked = await this.work({ key: query.key, baseINR: query.baseINR }, query.supplierId, query.day);
		return { ...worked.quote, paidThisYearINR: worked.paid.year, paidThisMonthINR: worked.paid.month };
	}

	/** Keeps a payment's deduction, in the payment's own transaction; refused when no TDS is due on it. */
	async keep(
		worked: TdsWorked,
		day: string,
		source: TdsDeduction['source'],
		by: string | null,
		context: TransactionContext,
	): Promise<TdsDeduction> {
		if (!worked.quote.applies) throw refuse('tds_under_limit');
		const deduction: TdsDeduction = {
			id: `tds_${randomUUID()}`,
			date: day,
			supplierId: worked.supplierId,
			partyName: worked.partyName,
			partyPan: worked.partyPan,
			key: worked.choice.key,
			code: worked.choice.code,
			name: worked.choice.name,
			baseINR: worked.baseINR,
			ratePercent: worked.quote.ratePercent,
			amountINR: worked.amountINR,
			noPan: worked.quote.noPan,
			source,
			challanId: null,
			reversed: false,
			createdAt: new Date().toISOString(),
			createdBy: by,
		};
		await this.store.insertDeduction(deduction, context);
		return deduction;
	}

	/** A payment's TDS, worked out before it is saved and kept in the payment's own transaction. */
	async prepare(
		tds: TdsOnPayment,
		supplierId: string,
		day: string,
	): Promise<{
		amountINR: number;
		keep: (source: TdsDeduction['source'], by: string | null, context: TransactionContext) => Promise<TdsDeduction>;
	}> {
		const worked = await this.work(tds, supplierId, day);
		if (!worked.quote.applies) throw refuse('tds_under_limit');
		return {
			amountINR: worked.amountINR,
			keep: (source, by, context) => this.keep(worked, day, source, by, context),
		};
	}

	/** Revision 6, C4: the deduction a payment voucher carries, for its print; none when nothing was deducted. */
	async ofVoucher(voucher: PaymentVoucher): Promise<TdsDeduction | null> {
		if (!voucher.tdsINR) return null;
		// A purchase entry's payment keeps its TDS under the supplier payment; the others under the voucher itself.
		const sources: Record<PaymentVoucher['against']['kind'], [TdsDeduction['source']['type'], string]> = {
			expenseBill: ['expenseBillPayment', voucher.id],
			selfInvoice: ['selfInvoicePayment', voucher.id],
			purchaseEntry: ['supplierPayment', voucher.supplierPaymentId as string],
			// Revision 10, H3: an advance carries no TDS until the CA answers D12.7; kept under the voucher like the rest.
			supplierAdvance: ['expenseBillPayment', voucher.id],
		};
		const [type, id] = sources[voucher.against.kind];
		return this.store.forSource(type, id);
	}

	/** A reversed or cancelled payment takes its deduction with it. */
	async reverse(type: TdsDeduction['source']['type'], id: string, context: TransactionContext): Promise<void> {
		const found = await this.store.forSource(type, id, context);
		if (found && !found.reversed) await this.store.markReversed(found.id, context);
	}

	/** B3: each month and section, due date and challans; salary TDS (392, or 192 before April 2026) as its own section. */
	async payable(): Promise<TdsPayableRow[]> {
		const [deductions, challans, runs] = await Promise.all([
			this.store.deductions('2000-01-01', '9999-12-31'),
			this.store.challans(),
			this.payroll.list(),
		]);
		return tdsPayableRows([...deductions, ...salaryTdsDeductions(runs)], challans);
	}

	/** B3: a challan paid: TDS payable against the bank, booked where the stock is kept by default. */
	async challan(write: TdsChallanWrite, principal: AuthenticatedPrincipal | undefined): Promise<TdsChallan> {
		if (!isBank(await this.ledger.chart(), write.paidFromLedgerId)) throw refuse('cash_move_needs_bank');
		const locationId = defaultStockLocation(await this.locations.list());
		if (!locationId) throw refuse('books_need_a_location');
		const by = principal?.userId ?? null;
		const id = `tdc_${randomUUID()}`;
		const challan = await this.tx.withTransaction(async (context) => {
			const voucher = await this.ledger.post(
				{
					kind: 'payment',
					date: write.paidOn,
					narration: `TDS ${write.code} for ${write.month} · challan ${write.cin}`,
					lines: tdsChallanPosting(write.amountINR, { id: write.paidFromLedgerId }).map((line) => ({
						...line,
						locationId,
					})),
					source: { type: 'tdsChallan', id, number: write.cin },
					idempotencyKey: `tdsChallan:${id}`,
				},
				context,
				by,
			);
			const made = TdsChallan.parse({
				...write,
				id,
				voucherId: voucher.id,
				createdAt: new Date().toISOString(),
				createdBy: by,
			});
			await this.store.insertChallan(made, context);
			return made;
		});
		await this.log.append(by, 'tds.challan.record', 'tdsChallan', id, [
			{ field: 'amount', before: null, after: write.amountINR },
		]);
		return challan;
	}

	/** B3: a quarter's deductions, for the CA's 26Q. */
	async quarter(quarter: string): Promise<TdsDeduction[]> {
		const months = quarterMonths(quarter);
		const rows = await this.store.deductions(`${months[0]}-01`, `${months[2]}-31`);
		return rows.filter((d) => !d.reversed);
	}

	/** Revision 10, H7: Accounts › TDS › Deducted from us: what customers deducted in the period, and the 26AS tick. */
	receivables(from: string, to: string) {
		return this.store.receivables(from, to);
	}

	/**
	 * H7: a 26AS or AIS file ticks "In 26AS" on the deductions it shows, each once; what it shows that ticks nothing is
	 * listed with why. One edit log entry for the import.
	 */
	async importStatement(
		write: TdsStatementImport,
		by: string | null,
		now = new Date(),
	): Promise<TdsStatementImportResult> {
		const read = readTdsStatement(write.content);
		if (typeof read === 'string') throw refuse(read);
		const days = read.rows.map((row) => row.date).sort();
		const receivables = days.length
			? await this.store.receivables(
					quarterBounds(days[0] as string)[0],
					quarterBounds(days[days.length - 1] as string)[1],
				)
			: [];
		const { ticked, missed } = matchTdsStatement(receivables, read.rows);
		const today = istDay(now);
		for (const tick of ticked) await this.store.markIn26as(tick.receivableId, true, today);
		await this.log.append(by, 'tds.receivable.import', 'tdsReceivable', write.fileName, [], {
			format: read.format,
			rows: read.rows.length,
			ticked: ticked.length,
		});
		const byId = new Map(receivables.map((r) => [r.id, r]));
		return {
			format: read.format,
			rows: read.rows.length,
			ticked: ticked.map(({ receivableId }) => {
				const r = byId.get(receivableId) as TdsReceivable;
				return {
					receivableId,
					partyName: r.partyName,
					section: r.section,
					date: r.date,
					amountINR: r.amountINR,
				};
			}),
			missed: missed.map(({ row, reason }) => ({
				deductor: row.deductor,
				tan: row.tan,
				section: row.section,
				date: row.date,
				taxINR: row.taxINR,
				status: row.status,
				reason,
			})),
		};
	}

	async markIn26as(id: string, in26as: boolean, on: string | null, by: string | null) {
		const marked = await this.store.markIn26as(id, in26as, on).catch((error: Error) => {
			throw new NotFoundException(accountsRefusal(error.message));
		});
		await this.log.append(by, 'tds.receivable.in26as', 'tdsReceivable', id, [], { in26as });
		return marked;
	}
}
