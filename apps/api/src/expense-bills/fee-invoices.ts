import { randomUUID } from 'node:crypto';

import {
	BadRequestException,
	Body,
	ConflictException,
	Controller,
	Get,
	Header,
	Inject,
	Injectable,
	NotFoundException,
	Param,
	Post,
	Query,
	forwardRef,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
	bankOfFeeInvoice,
	DocumentUndo,
	type ExpenseBillWrite,
	FeeInvoiceWrite,
	type FeeInvoice,
	type FeeInvoiceBooked,
	type PaymentMethodNode,
	type Settlement,
	type SettlementKind,
	FeeInvoiceListQuery,
	FeeInvoiceBookedQuery,
} from '@saha-textile/contracts';
import {
	bankInvoicePosting,
	billedGstRate,
	defaultStockLocation,
	feeAdjustmentPosting,
	feeBankPosting,
	gstRatesOn,
	istDay,
	lapsedCreditKey,
	ledgerClass,
	methodOf,
	payoutOfProvider,
	receiptLanding,
	type BankChargesBooked,
	type LedgerRef,
	type LocationRepository,
	type MoneyLandingRepository,
	type SettlementRepository,
	type SupplierRepository,
	type TransactionManagerPort,
} from '@saha-textile/core-domain';
import { z } from 'zod';

import { AccountsTemplatesService } from '../accounts-templates/accounts-templates.service';
import { Principal } from '../auth/ownership';
import { Audience, RequirePermissions, type AuthenticatedPrincipal } from '../auth/session.guard';
import { addingOnce } from '../common/once/adding-once';
import { AddsOnce } from '../common/once/adds-once.decorator';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { checkDay, type DayChecks } from '../date-rules/check-day';
import { DateRulesService } from '../date-rules/date-rules.service';
import { stamped } from '../date-rules/date-stamp';
import { billedMonthFacts } from '../date-rules/records-books';
import {
	LOCATION_REPOSITORY,
	MONEY_LANDING_REPOSITORY,
	SETTLEMENT_REPOSITORY,
	SUPPLIER_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { gstLaw } from '../gst/gst-law-entries';
import { InputTaxDocuments } from '../gst/input-tax-documents';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { BooksPostingService } from '../ledger/books-posting';
import { EditLogService } from '../ledger/edit-log';
import { LedgerService } from '../ledger/ledger.service';
import { API_TAGS } from '../openapi-tags';
import { PaymentMethodsService } from '../payment-methods/payment-methods.service';
import { BillRegister } from '../purchasing/bill-register';

import { ExpenseBillsService } from './expense-bills';
import { EveryPlaceOnly } from '../locations/place.decorator';
import { everyPage } from '../common/every-page';

const refuse = (code: string) => new BadRequestException(accountsRefusal(code));
const paise = (inr: number) => Math.round(inr * 100);

/** The bill a match makes carries the invoice's own day, typed and listed with the invoice. */
const BILL_OF_FEE_INVOICE = { bookOn: null, dayListed: true };

/**
 * NB-01: the key of one of an invoice's match postings. An invoice never unmatched keeps the keys it always had;
 * after each undo the next match's keys carry the run, so it is a new entry that still posts once.
 */
const matchKey = (invoice: Pick<FeeInvoice, 'id' | 'matchRun'>, part: 'adjustment' | 'bank'): string =>
	invoice.matchRun ? `feeInvoice:${invoice.id}:${part}:${invoice.matchRun}` : `feeInvoice:${invoice.id}:${part}`;

/** The charges ledger a provider's kind books to when its row names none (as payouts do). */
const KIND_CHARGES: Record<string, string> = {
	card: 'bank_charges',
	cashOnDelivery: 'courier_charges',
	gateway: 'gateway_charges',
};
/** The payout kind a provider's row is imported under. */
const PAYOUT_KIND: Record<string, SettlementKind> = {
	card: 'card_machine',
	cashOnDelivery: 'cod',
	gateway: 'gateway',
};

/**
 * Whether a matched invoice itself holds the provider's paper in the register: every charge on it is already paid. One
 * with charges still to be paid makes an expense bill of the same number, which holds it. A saved invoice books nothing
 * and holds nothing.
 */
const holdsItsPaper = (invoice: Pick<FeeInvoice, 'lines'>): boolean =>
	invoice.lines.every((line) => line.how !== 'toBePaid');
const holderOf = (invoice: Pick<FeeInvoice, 'id' | 'number'>) => ({
	kind: 'feeInvoice' as const,
	id: invoice.id,
	parentId: null,
	number: invoice.number,
	paperNumber: invoice.number,
});

/** A bank's charges as an invoice keeps what the books hold for it: `payouts` counts its entries. */
const bankBooked = ({ chargesPaise, tax, entries }: BankChargesBooked): FeeInvoiceBooked => ({
	chargesPaise,
	gstPaise: tax.igst + tax.cgst + tax.sgst,
	payouts: entries,
});

/**
 * How a bank's invoice splits what the account paid, beside how the books hold it. Refused while the two totals differ,
 * naming both: a charge on the statement is not in the books yet, or the invoice is another month's.
 */
function bankSplit(invoice: Pick<FeeInvoice, 'lines' | 'interState'>, charged: BankChargesBooked) {
	const typed = (pick: 'taxableINR' | 'gstINR') => invoice.lines.reduce((sum, line) => sum + paise(line[pick]), 0);
	const chargesPaise = typed('taxableINR');
	const gstPaise = typed('gstINR');
	const { chargesPaise: charges, gstPaise: gst } = bankBooked(charged);
	const rows = bankInvoicePosting(
		charged,
		{ chargesPaise, gstPaise, interState: invoice.interState },
		{ role: 'bank_charges' },
	);
	if (rows) return { rows, chargesPaise, gstPaise };
	throw new BadRequestException(
		accountsRefusal('fee_invoice_bank_total_differs', {
			invoiceINR: (chargesPaise + gstPaise) / 100,
			booksINR: (charges + gst) / 100,
		}),
	);
}

/** A month's first and last days. */
export function monthDays(month: string): [string, string] {
	const [year, mon] = month.split('-').map(Number) as [number, number];
	const last = new Date(Date.UTC(year, mon, 0)).getUTCDate();
	return [`${month}-01`, `${month}-${String(last).padStart(2, '0')}`];
}

/**
 * H8: the payouts a provider's month booked: a card machine provider's or courier's by its row (or a row inside it), a
 * gateway's by the gateway its row stands for, whatever name was typed on the payout (core `payoutOfProvider`).
 */
export function bookedFrom(
	payouts: readonly Settlement[],
	rows: readonly PaymentMethodNode[],
	row: PaymentMethodNode,
): FeeInvoiceBooked {
	const mine = payouts.filter((payout) => payoutOfProvider(payout, rows, row));
	return {
		chargesPaise: mine.reduce((sum, payout) => sum + payout.chargesPaise, 0),
		gstPaise: mine.reduce((sum, payout) => sum + payout.gstPaise, 0),
		payouts: mine.length,
	};
}

/**
 * Brief 26 revision 10, H8: Accounts › Settlements › Fee invoices. A provider that keeps its charges from payouts (a
 * card machine provider, a courier, a gateway) sends one invoice a month; its lines are typed from it, each saying how it
 * was paid. Match posts once: the difference between the invoice's kept charges and what the payouts booked, as an
 * adjustment against the provider's clearing (R10-D4); charges debited from our bank, against that bank; charges still
 * to be paid, as a posted expense bill of the supplier, paid like any bill. One invoice per provider and month. Once
 * matched it is the bill the provider's GSTR-2B line finds, so its GST is claimed through it and nothing else: the same
 * paper can't also be an expense bill, a purchase entry or a petty cash bill (the register of supplier papers).
 *
 * A bank's own monthly invoice for its charges is kept here too, under its account in place of a method's row. Its
 * charges are in the books already, from the statement; its match books only how they split into charge and GST.
 */
@Injectable()
export class FeeInvoicesService {
	constructor(
		@Inject(SETTLEMENT_REPOSITORY) private readonly store: SettlementRepository,
		@Inject(SUPPLIER_REPOSITORY) private readonly suppliers: Pick<SupplierRepository, 'findById'>,
		@Inject(LOCATION_REPOSITORY) private readonly locations: Pick<LocationRepository, 'list'>,
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort,
		@Inject(LedgerService)
		private readonly ledger: Pick<LedgerService, 'post' | 'undoHold' | 'undoByKeys' | 'reverseByKey' | 'chart'>,
		@Inject(BooksPostingService) private readonly books: Pick<BooksPostingService, 'gatewayClearing'>,
		@Inject(PaymentMethodsService)
		private readonly methods: Pick<PaymentMethodsService, 'rows' | 'feesOf' | 'clearingFor'>,
		// expense-bills.ts registers this service, so the class is read once both files have loaded.
		@Inject(forwardRef(() => ExpenseBillsService))
		private readonly bills: Pick<ExpenseBillsService, 'create' | 'post' | 'get'>,
		@Inject(EditLogService) private readonly log: Pick<EditLogService, 'append'>,
		/** Where a courier's or a gateway's money lands without a clearing of its own, as its payouts cleared it. */
		@Inject(MONEY_LANDING_REPOSITORY) private readonly landing: Pick<MoneyLandingRepository, 'get'>,
		/** The supplier papers already in the books, whatever screen they were typed on. */
		@Inject(BillRegister)
		private readonly register: Pick<BillRegister, 'paperKeys' | 'refuseIfSeen' | 'hold' | 'release' | 'rethrow'>,
		@Inject(InputTaxDocuments) private readonly inputTax: Pick<InputTaxDocuments, 'gatewayFees' | 'bankCharges'>,
		/**
		 * RS-GST: the rates in force on the invoice's day, among which a charge's rate is found. Not optional to the
		 * API (a missing provider stops the start); a service built by hand without it refuses charges still to be paid.
		 */
		@Inject(AccountsTemplatesService)
		private readonly templates: Pick<AccountsTemplatesService, 'ruleSetEntries'> | null = null,
		/** The date rules: a provider's invoice is not dated after today. */
		@Inject(DateRulesService) private readonly dates: DayChecks | null = null,
	) {}

	/**
	 * The lines of charges still to be paid, each with the GST rate it was billed at: the rate RS-GST has in force on
	 * the invoice's day at which the charge gives the GST typed (core `billedGstRate`). The rate is never worked out by
	 * dividing the GST by the charge: on a small charge that gives 17.99% or 18.03%, which no bill can carry. A line
	 * whose two amounts fit no rate in force is refused, naming it, so the amounts are checked against the provider's
	 * invoice instead of a rate being guessed.
	 */
	private async ratedToBePaid(invoice: Pick<FeeInvoice, 'lines' | 'date' | 'interState'>) {
		const lines = invoice.lines.filter((line) => line.how === 'toBePaid');
		if (!lines.length) return [];
		if (!this.templates) throw refuse('gst_rates_unavailable');
		const inForce = gstRatesOn(invoice.date, await gstLaw(this.templates));
		return lines.map((line) => {
			const rate = billedGstRate(line.taxableINR, line.gstINR, inForce, invoice.interState);
			if (rate === null)
				throw new BadRequestException(
					accountsRefusal('fee_invoice_gst_not_a_rate', {
						what: line.what.slice(0, 80),
						day: invoice.date,
						rates: inForce.map((percent) => `${percent}%`).join(', '),
					}),
				);
			return { ...line, gstRatePct: rate };
		});
	}

	async list(month?: string): Promise<FeeInvoice[]> {
		// Nobody's rights limit a month that is only looked at.
		if (month) await this.dates?.check('feeInvoiceList.month', month, { person: null });
		return this.store.feeInvoices(month);
	}

	private async row(methodRowId: string): Promise<{ rows: PaymentMethodNode[]; row: PaymentMethodNode }> {
		const rows = await this.methods.rows();
		const row = rows.find((candidate) => candidate.id === methodRowId);
		const kind = row ? methodOf(rows, row.id)?.kind : undefined;
		// A gateway invoices on its own row (CCAvenue, PayPal), never on the Online payment gateways group.
		if (!row || !kind || !PAYOUT_KIND[kind] || (kind === 'gateway' && !row.gateway))
			throw refuse('fee_invoice_not_a_provider');
		return { rows, row: { ...row, kind } };
	}

	/**
	 * What a provider's payouts booked in a month: its charges and their GST, and how many payouts. A gateway's fees on
	 * disputes and refunds, booked with those, are in it: its invoice lists them as well.
	 */
	async booked(methodRowId: string, month: string): Promise<FeeInvoiceBooked> {
		const [from, to] = monthDays(month);
		const bank = bankOfFeeInvoice(methodRowId);
		if (bank) return bankBooked(await this.inputTax.bankCharges(bank, from, to));
		const { rows, row } = await this.row(methodRowId);
		const payouts = await everyPage((page) =>
			this.store.list({ kind: PAYOUT_KIND[row.kind] as SettlementKind, from, to, show: 'all', ...page }),
		);
		const kept = bookedFrom(payouts, rows, row);
		if (!row.gateway) return kept;
		const fees = await this.inputTax.gatewayFees(row.gateway, from, to);
		return {
			...kept,
			chargesPaise: kept.chargesPaise + fees.chargesPaise,
			gstPaise: kept.gstPaise + fees.gstPaise,
		};
	}

	/**
	 * Who sends the invoice: a method's row names its provider and supplier. A bank is its account, with the supplier
	 * chosen on the invoice and the location its charges are booked at.
	 */
	private async sender(
		write: Pick<FeeInvoiceWrite, 'methodRowId' | 'supplierId' | 'month'>,
	): Promise<{ name: string; supplierId: string | null; at: { id: string; stateCode: string } | null }> {
		const bank = bankOfFeeInvoice(write.methodRowId);
		if (!bank) {
			const { row } = await this.row(write.methodRowId);
			return { name: row.name.en, supplierId: (await this.methods.feesOf(row.id)).supplierId, at: null };
		}
		const chart = await this.ledger.chart();
		const ledger = chart.ledgers.find(({ id }) => id === bank);
		if (!ledger || ledgerClass(ledger, chart.groups) !== 'bank') throw refuse('fee_invoice_not_a_provider');
		const { locationId } = await this.inputTax.bankCharges(bank, ...monthDays(write.month));
		const at = (await this.locations.list()).find(({ id }) => id === locationId) ?? (await this.bookedAt());
		return {
			name: ledger.name,
			supplierId: write.supplierId ?? null,
			at: { id: at.id, stateCode: at.stateCode },
		};
	}

	/** Save a fee invoice as typed, with what the payouts booked; nothing posts until Match. */
	async create(write: FeeInvoiceWrite, principal: AuthenticatedPrincipal | undefined, now = new Date()) {
		await checkDay(this.dates, 'feeInvoice.month', write.month, principal, { now });
		const stamp = await checkDay(this.dates, 'feeInvoice.date', write.date, principal, {
			now,
			record: billedMonthFacts(write.month),
		});
		const sender = await this.sender(write);
		const supplier = sender.supplierId ? await this.suppliers.findById(sender.supplierId) : null;
		if (!supplier) throw refuse(sender.at ? 'fee_invoice_bank_needs_supplier' : 'fee_invoice_needs_supplier');
		const bank = bankOfFeeInvoice(write.methodRowId);
		// Every line of a bank's invoice was taken from the account it is for.
		const lines = bank
			? write.lines.map((line) => ({ ...line, how: 'debitedFromBank' as const, bankLedgerId: bank }))
			: write.lines;
		if (lines.some((line) => line.how === 'debitedFromBank' && !line.bankLedgerId))
			throw refuse('fee_invoice_bank_needed');
		const home = sender.at ?? (await this.bookedAt());
		const invoice: FeeInvoice = {
			...write,
			lines,
			...(bank ? { locationId: home.id } : {}),
			id: `fee_${randomUUID()}`,
			provider: sender.name,
			supplierId: supplier.id,
			supplierName: supplier.legalName,
			supplierGstin: supplier.gstin,
			interState: supplier.stateCode !== home.stateCode,
			status: 'saved',
			booked: await this.booked(write.methodRowId, write.month),
			adjustmentVoucherId: null,
			bankVoucherId: null,
			expenseBillId: null,
			createdAt: now.toISOString(),
			createdBy: principal?.userId ?? null,
			matchedAt: null,
		};
		// Refused at Save, not first at Match: a bank's total the account did not pay, and a charge still to be paid whose
		// GST fits no rate in force that day.
		if (bank) bankSplit(invoice, await this.inputTax.bankCharges(bank, ...monthDays(write.month)));
		await this.ratedToBePaid(invoice);
		await this.register.refuseIfSeen(await this.paperKeys(invoice), null);
		// Nothing is posted before its Match, so its own line is what the list of late entries reads.
		const facts = stamped({ provider: invoice.provider, month: invoice.month }, stamp, {
			what: 'feeInvoice',
			documentId: invoice.id,
			number: invoice.number,
			party: invoice.supplierName,
			amountPaise: invoice.lines.reduce((sum, line) => sum + paise(line.taxableINR) + paise(line.gstINR), 0),
			locationId: home.id,
			voucherId: null,
			reason: null,
		});
		const by = invoice.createdBy;
		const adding = addingOnce(
			this.transactions,
			'feeInvoice',
			async (context) => {
				await this.store.insertFeeInvoice(invoice, context);
				await this.log.append(by, 'feeInvoice.save', 'feeInvoice', invoice.id, [], facts, context);
				return invoice;
			},
			({ id, number }) => ({ id, number }),
		);
		return adding.catch((error: Error) => {
			if (error.message !== 'fee_invoice_month_taken') throw error;
			throw new ConflictException(accountsRefusal('fee_invoice_month_taken'));
		});
	}

	/** One fee invoice as it is saved: the second answer to an invoice that was added. */
	async get(id: string): Promise<FeeInvoice> {
		const invoice = await this.store.feeInvoice(id);
		if (!invoice) throw new NotFoundException(accountsRefusal('fee_invoice_not_found'));
		return invoice;
	}

	/** The provider's paper as the register of supplier papers keys it. */
	private paperKeys(invoice: FeeInvoice): Promise<string[]> {
		return this.register.paperKeys({
			paper: 'bill',
			supplierId: invoice.supplierId,
			supplierGstin: invoice.supplierGstin,
			number: invoice.number,
			date: invoice.date,
		});
	}

	/** Where a provider's charges and adjustments book: the default stock location (as an advance does). */
	private async bookedAt(): Promise<{ id: string; stateCode: string }> {
		const locations = await this.locations.list();
		const id = defaultStockLocation(locations);
		const location = locations.find((candidate) => candidate.id === id);
		if (!location) throw refuse('books_need_a_location');
		return { id: location.id, stateCode: location.stateCode };
	}

	/** The provider's clearing, which its payouts cleared: the adjustment's other side. */
	private async clearingOf(row: PaymentMethodNode, by: string | null): Promise<LedgerRef> {
		if (row.kind === 'gateway' && row.gateway) {
			const own = await this.books.gatewayClearing(row.gateway, by);
			if (own) return own;
		}
		const own = await this.methods.clearingFor(row.id, by);
		if (own) return own;
		// As its payouts cleared it: a machine the shared UPI and card clearing, a courier or a gateway where money lands.
		if (row.kind === 'card') return { role: 'upi_card_clearing' };
		return receiptLanding(
			row.kind === 'gateway' ? 'gateway' : 'cashOnDelivery',
			await this.landing.get(),
		) as LedgerRef;
	}

	/** Match: everything the invoice still has to post, once. */
	async match(id: string, principal: AuthenticatedPrincipal | undefined, now = new Date()): Promise<FeeInvoice> {
		const invoice = await this.get(id);
		if (invoice.status === 'matched') throw new ConflictException(accountsRefusal('fee_invoice_matched'));
		const by = principal?.userId ?? null;
		const sent = bankOfFeeInvoice(invoice.methodRowId);
		if (sent) return this.matchBank(invoice, sent, principal, now);
		const { row } = await this.row(invoice.methodRowId);
		const fees = await this.methods.feesOf(row.id);
		const charges: LedgerRef = fees.chargesLedgerId
			? { id: fees.chargesLedgerId }
			: { role: KIND_CHARGES[row.kind] as string };
		const at = await this.bookedAt();
		const sum = (how: string, pick: 'taxableINR' | 'gstINR') =>
			invoice.lines.filter((line) => line.how === how).reduce((total, line) => total + paise(line[pick]), 0);
		const booked = await this.booked(row.id, invoice.month);
		const chargesDiff = sum('keptFromPayouts', 'taxableINR') - booked.chargesPaise;
		const gstDiff = sum('keptFromPayouts', 'gstINR') - booked.gstPaise;
		const clearing = chargesDiff || gstDiff ? await this.clearingOf(row, by) : null;
		// Charges still to be paid become a posted bill first: a bill refused (a supplier with no GSTIN charging GST, a
		// locked month) stops Match before anything is posted, and a Match run again reuses the bill it made.
		const owed = await this.toBePaid(invoice, fees.chargesLedgerId, at.id, principal);
		const own = holdsItsPaper(invoice) ? holderOf(invoice) : null;
		const keys = own ? await this.paperKeys(invoice) : [];
		if (own) await this.register.refuseIfSeen(keys, own);
		const matching = this.transactions.withTransaction(async (context) => {
			if (own) await this.register.hold(own, keys, context, now);
			const adjustment = clearing
				? await this.ledger.post(
						{
							date: invoice.date,
							narration: `Fee invoice ${invoice.number} · ${invoice.provider} · ${invoice.month}: difference from payouts`,
							lines: feeAdjustmentPosting(
								chargesDiff,
								gstDiff,
								invoice.interState,
								charges,
								clearing,
							).map((line) => ({ ...line, locationId: at.id })),
							source: { type: 'feeInvoice', id: invoice.id, number: invoice.number },
							idempotencyKey: matchKey(invoice, 'adjustment'),
							mayPostWhenClosed: !!principal?.permissions.includes('accounts.lock'),
						},
						context,
						by,
					)
				: null;
			const bankLines = invoice.lines.filter((line) => line.how === 'debitedFromBank');
			const bank = bankLines.length
				? await this.ledger.post(
						{
							date: invoice.date,
							narration: `Fee invoice ${invoice.number} · ${invoice.provider}: debited from the bank`,
							lines: bankLines.flatMap((line) =>
								feeBankPosting(
									paise(line.taxableINR),
									paise(line.gstINR),
									invoice.interState,
									charges,
									{ id: line.bankLedgerId as string },
								).map((posting) => ({ ...posting, locationId: at.id })),
							),
							source: { type: 'feeInvoice', id: invoice.id, number: invoice.number },
							idempotencyKey: matchKey(invoice, 'bank'),
							mayPostWhenClosed: !!principal?.permissions.includes('accounts.lock'),
						},
						context,
						by,
					)
				: null;
			const next: FeeInvoice = {
				...invoice,
				...(owed ? { expenseBillId: owed } : {}),
				booked,
				status: 'matched',
				adjustmentVoucherId: adjustment?.id ?? null,
				bankVoucherId: bank?.id ?? null,
				matchedAt: now.toISOString(),
			};
			await this.store.saveFeeInvoice(next, context);
			await this.log.append(
				by,
				'feeInvoice.match',
				'feeInvoice',
				invoice.id,
				[],
				{ chargesDiffPaise: chargesDiff, gstDiffPaise: gstDiff },
				context,
			);
			return next;
		});
		return matching.catch(this.register.rethrow(own));
	}

	/**
	 * A bank's invoice matched to the charges its account paid that month: nothing leaves the bank, and only the split
	 * between the charges and each tax follows the invoice, once (its key is an ordinary match's).
	 */
	private async matchBank(
		invoice: FeeInvoice,
		bank: string,
		principal: AuthenticatedPrincipal | undefined,
		now: Date,
	): Promise<FeeInvoice> {
		const by = principal?.userId ?? null;
		const charged = await this.inputTax.bankCharges(bank, ...monthDays(invoice.month));
		const booked = bankBooked(charged);
		const { rows, chargesPaise, gstPaise } = bankSplit(invoice, charged);
		const at = charged.locationId ?? invoice.locationId ?? (await this.bookedAt()).id;
		const own = holderOf(invoice);
		const keys = await this.paperKeys(invoice);
		await this.register.refuseIfSeen(keys, own);
		const matching = this.transactions.withTransaction(async (context) => {
			await this.register.hold(own, keys, context, now);
			const adjustment = rows.length
				? await this.ledger.post(
						{
							date: invoice.date,
							narration: `Fee invoice ${invoice.number} · ${invoice.provider} · ${invoice.month}: charges and GST as the bank's invoice`,
							lines: rows.map((line) => ({ ...line, locationId: at })),
							source: { type: 'feeInvoice', id: invoice.id, number: invoice.number },
							idempotencyKey: matchKey(invoice, 'adjustment'),
							mayPostWhenClosed: !!principal?.permissions.includes('accounts.lock'),
						},
						context,
						by,
					)
				: null;
			const next: FeeInvoice = {
				...invoice,
				booked,
				locationId: at,
				status: 'matched',
				adjustmentVoucherId: adjustment?.id ?? null,
				matchedAt: now.toISOString(),
			};
			await this.store.saveFeeInvoice(next, context);
			await this.log.append(
				by,
				'feeInvoice.match',
				'feeInvoice',
				invoice.id,
				[],
				{
					chargesDiffPaise: chargesPaise - booked.chargesPaise,
					gstDiffPaise: gstPaise - booked.gstPaise,
				},
				context,
			);
			return next;
		});
		return matching.catch(this.register.rethrow(own));
	}

	/**
	 * NB-01 (owner, 23 Dec 2026): a fee invoice matched wrongly is unmatched here, never on its vouchers' pages. In
	 * one transaction the difference-from-payouts entry and the debited-from-bank entry are turned round
	 * (`reverseByKey`, keyed, so a second run posts nothing) and the invoice goes back to saved with its run moved
	 * on, only while it is still matched on the run read; it can then be corrected and matched again under new keys.
	 *
	 * Refused while the expense bill it made for charges still to be paid stands (`fee_invoice_bill_stands`: cancel
	 * that bill on its own page first, which is itself refused once the bill is paid); when its month's GST return is
	 * filed (`undo_gst_filed`: the provider's next invoice or note corrects it); when an accepted bank line is matched
	 * to the debited-from-bank entry (`undo_bank_matched`); and when dated after today.
	 */
	async unmatch(
		id: string,
		write: DocumentUndo,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<FeeInvoice> {
		const invoice = await this.get(id);
		if (invoice.status !== 'matched') throw new ConflictException(accountsRefusal('fee_invoice_not_matched'));
		if (invoice.expenseBillId && (await this.bills.get(invoice.expenseBillId)).status === 'posted')
			throw refuse('fee_invoice_bill_stands');
		const keys = [matchKey(invoice, 'adjustment'), matchKey(invoice, 'bank')];
		const on = write.on ?? istDay(now);
		const hold = await this.ledger.undoHold(keys, on, istDay(now));
		if (hold) throw refuse(hold);
		const by = principal?.userId ?? null;
		const run = invoice.matchRun ?? 0;
		return this.transactions.withTransaction(async (context) => {
			const reversal = await this.ledger.undoByKeys(
				keys,
				{ on, reason: `Fee invoice ${invoice.number} unmatched: ${write.reason}` },
				context,
				by,
				!!principal?.permissions.includes('accounts.lock'),
			);
			// Its credit already written off as time-barred (s.16(4)) is no longer in the books: the write-off goes back too.
			const writeOff = lapsedCreditKey('fee_invoice', invoice.id);
			await this.ledger.reverseByKey(
				writeOff,
				{
					date: on,
					reason: `Fee invoice ${invoice.number} unmatched: ${write.reason}`,
					idempotencyKey: `${writeOff}:unmatch:${run}`,
				},
				context,
				by,
				!!principal?.permissions.includes('accounts.lock'),
			);
			await this.register.release({ kind: 'feeInvoice', id: invoice.id }, context);
			const saved: FeeInvoice = {
				...invoice,
				status: 'saved',
				adjustmentVoucherId: null,
				bankVoucherId: null,
				// The bill it made was cancelled before this; the next match makes its own.
				expenseBillId: null,
				matchedAt: null,
				matchRun: run + 1,
				matchesUndone: [
					...(invoice.matchesUndone ?? []),
					{ on, reason: write.reason, at: now.toISOString(), by, voucherId: reversal?.id ?? null },
				],
			};
			// Someone unmatched it at the same moment: this transaction is undone and theirs stands.
			if (!(await this.store.unmatchFeeInvoice(saved, run, context)))
				throw new ConflictException(accountsRefusal('fee_invoice_not_matched'));
			await this.log.append(
				by,
				'feeInvoice.unmatch',
				'feeInvoice',
				invoice.id,
				[],
				{ reason: write.reason, on },
				context,
			);
			return saved;
		});
	}

	/**
	 * Charges still to be paid: a posted expense bill of the supplier (its lines at their GST rate, worked from the
	 * invoice), paid like any bill from its Pay pop-up. Needs an expense ledger for the charges on the provider's row.
	 */
	private async toBePaid(
		invoice: FeeInvoice,
		chargesLedgerId: string | null,
		locationId: string,
		principal: AuthenticatedPrincipal | undefined,
	): Promise<string | null> {
		const lines = await this.ratedToBePaid(invoice);
		if (!lines.length) return null;
		if (!chargesLedgerId) throw refuse('fee_invoice_ledger_needed');
		// Made by an earlier Match that stopped later: posted now if it is still a draft, never made twice.
		if (invoice.expenseBillId) {
			const made = await this.bills.get(invoice.expenseBillId);
			if (made.status === 'draft') await this.bills.post(made.id, principal, new Date(), BILL_OF_FEE_INVOICE);
			return made.id;
		}
		const write: ExpenseBillWrite = {
			supplierId: invoice.supplierId,
			billNumber: invoice.number,
			billDate: invoice.date,
			locationId,
			note: `${invoice.provider} · ${invoice.month}`,
			lines: lines.map((line) => ({
				expenseLedgerId: chargesLedgerId,
				what: line.what,
				sac: '',
				taxableINR: line.taxableINR,
				gstRatePct: line.gstRatePct,
				credit: 'claim',
				blockedClause: '',
			})),
		};
		// Saved on the invoice in the bill's own step, so a bill refused at posting (a locked month) is posted on the next
		// Match, and no draft is ever left that its invoice doesn't know of.
		const bill = await this.bills.create(write, new Date(), ({ id: expenseBillId }, context) =>
			this.store.saveFeeInvoice({ ...invoice, expenseBillId }, context),
		);
		await this.bills.post(bill.id, principal, new Date(), BILL_OF_FEE_INVOICE);
		return bill.id;
	}
}

/** H8: Accounts › Settlements › Fee invoices. */
@ApiTags(API_TAGS.accounts)
@Audience('admin')
@EveryPlaceOnly('see')
@Controller('admin/accounts/fee-invoices')
export class FeeInvoicesController {
	constructor(private readonly invoices: FeeInvoicesService) {}

	@Get()
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({ operationId: 'feeInvoices', summary: "Providers' monthly fee invoices (H8)" })
	list(@Query(new ZodValidationPipe(FeeInvoiceListQuery)) query: z.infer<typeof FeeInvoiceListQuery>) {
		return this.invoices.list(query.month);
	}

	@Get('booked')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({ operationId: 'feeInvoiceBooked', summary: "What a provider's month of payouts booked (H8)" })
	booked(@Query(new ZodValidationPipe(FeeInvoiceBookedQuery)) query: z.infer<typeof FeeInvoiceBookedQuery>) {
		return this.invoices.booked(query.methodRowId, query.month);
	}

	@EveryPlaceOnly('act')
	@Post()
	@AddsOnce<FeeInvoicesController>('feeInvoice', ({ invoices }, { id }) => invoices.get(id))
	@RequirePermissions('accounts.edit')
	@ApiOperation({ operationId: 'feeInvoiceSave', summary: 'Save a fee invoice as typed (H8)' })
	create(
		@Body(new ZodValidationPipe(FeeInvoiceWrite)) body: FeeInvoiceWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.invoices.create(body, principal);
	}

	@EveryPlaceOnly('act')
	@Post(':id/match')
	@RequirePermissions('accounts.edit')
	@ApiOperation({ operationId: 'feeInvoiceMatch', summary: 'Match a fee invoice: post what it still has to (H8)' })
	match(@Param('id') id: string, @Principal() principal?: AuthenticatedPrincipal) {
		return this.invoices.match(id, principal);
	}

	@EveryPlaceOnly('act')
	@Post(':id/unmatch')
	@RequirePermissions('accounts.edit')
	@ApiOperation({
		operationId: 'feeInvoiceUnmatch',
		summary: 'Undo a fee invoice’s match: what it posted is turned round and it can be matched again',
	})
	unmatch(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(DocumentUndo)) body: DocumentUndo,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.invoices.unmatch(id, body, principal);
	}
}
