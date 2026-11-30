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
	FeeInvoiceWrite,
	type FeeInvoice,
	type FeeInvoiceBooked,
	type PaymentMethodNode,
	type Settlement,
	type SettlementKind,
} from '@saha-textile/contracts';
import {
	chainOf,
	defaultStockLocation,
	feeAdjustmentPosting,
	feeBankPosting,
	methodOf,
	type LedgerRef,
	type LocationRepository,
	type SettlementRepository,
	type SupplierRepository,
	type TransactionManagerPort,
} from '@saha-textile/core-domain';
import { z } from 'zod';

import { Principal } from '../auth/ownership';
import { Audience, RequirePermissions, type AuthenticatedPrincipal } from '../auth/session.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { LOCATION_REPOSITORY, SETTLEMENT_REPOSITORY, SUPPLIER_REPOSITORY, TRANSACTION_MANAGER } from '../infra/tokens';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { BooksPostingService } from '../ledger/books-posting';
import { EditLogService } from '../ledger/edit-log';
import { LedgerService } from '../ledger/ledger.service';
import { API_TAGS } from '../openapi-tags';
import { PaymentMethodsService } from '../payment-methods/payment-methods.service';

import { ExpenseBillsService } from './expense-bills';

const refuse = (code: string) => new BadRequestException(accountsRefusal(code));
const paise = (inr: number) => Math.round(inr * 100);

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

/** A month's first and last days. */
export function monthDays(month: string): [string, string] {
	const [year, mon] = month.split('-').map(Number) as [number, number];
	const last = new Date(Date.UTC(year, mon, 0)).getUTCDate();
	return [`${month}-01`, `${month}-${String(last).padStart(2, '0')}`];
}

/**
 * H8: the payouts a provider's month booked: a card machine provider's or courier's by its row (or a row inside it), a
 * gateway's by its name.
 */
export function bookedFrom(
	payouts: readonly Settlement[],
	rows: readonly PaymentMethodNode[],
	row: PaymentMethodNode,
): FeeInvoiceBooked {
	const mine = payouts.filter((payout) =>
		row.kind === 'gateway'
			? payout.provider.trim().toLowerCase() === row.name.en.trim().toLowerCase()
			: !!payout.methodRowId && chainOf(rows, payout.methodRowId).some((level) => level.id === row.id),
	);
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
 * to be paid, as a posted expense bill of the supplier, paid like any bill. One invoice per provider and month.
 */
@Injectable()
export class FeeInvoicesService {
	constructor(
		@Inject(SETTLEMENT_REPOSITORY) private readonly store: SettlementRepository,
		@Inject(SUPPLIER_REPOSITORY) private readonly suppliers: Pick<SupplierRepository, 'findById'>,
		@Inject(LOCATION_REPOSITORY) private readonly locations: Pick<LocationRepository, 'list'>,
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort,
		@Inject(LedgerService) private readonly ledger: Pick<LedgerService, 'post'>,
		@Inject(BooksPostingService) private readonly books: Pick<BooksPostingService, 'gatewayClearing'>,
		@Inject(PaymentMethodsService)
		private readonly methods: Pick<PaymentMethodsService, 'rows' | 'feesOf' | 'clearingFor'>,
		// expense-bills.ts registers this service, so the class is read once both files have loaded.
		@Inject(forwardRef(() => ExpenseBillsService))
		private readonly bills: Pick<ExpenseBillsService, 'create' | 'post'>,
		@Inject(EditLogService) private readonly log: Pick<EditLogService, 'append'>,
	) {}

	list(month?: string): Promise<FeeInvoice[]> {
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

	/** What a provider's payouts booked in a month: its charges and their GST, and how many payouts. */
	async booked(methodRowId: string, month: string): Promise<FeeInvoiceBooked> {
		const { rows, row } = await this.row(methodRowId);
		const [from, to] = monthDays(month);
		const payouts: Settlement[] = [];
		for (let page = 1; page <= 50; page++) {
			const found = await this.store.list({
				kind: PAYOUT_KIND[row.kind] as SettlementKind,
				from,
				to,
				page,
				pageSize: 100,
				show: 'all',
			});
			payouts.push(...found.items);
			if (page * 100 >= found.total) break;
		}
		return bookedFrom(payouts, rows, row);
	}

	/** Save a fee invoice as typed, with what the payouts booked; nothing posts until Match. */
	async create(write: FeeInvoiceWrite, principal: AuthenticatedPrincipal | undefined, now = new Date()) {
		const { row } = await this.row(write.methodRowId);
		const fees = await this.methods.feesOf(row.id);
		const supplier = fees.supplierId ? await this.suppliers.findById(fees.supplierId) : null;
		if (!supplier) throw refuse('fee_invoice_needs_supplier');
		if (write.lines.some((line) => line.how === 'debitedFromBank' && !line.bankLedgerId))
			throw refuse('fee_invoice_bank_needed');
		const home = await this.bookedAt();
		const invoice: FeeInvoice = {
			...write,
			id: `fee_${randomUUID()}`,
			provider: row.name.en,
			supplierId: supplier.id,
			supplierName: supplier.legalName,
			supplierGstin: supplier.gstin,
			interState: supplier.stateCode !== home.stateCode,
			status: 'saved',
			booked: await this.booked(row.id, write.month),
			adjustmentVoucherId: null,
			bankVoucherId: null,
			expenseBillId: null,
			createdAt: now.toISOString(),
			createdBy: principal?.userId ?? null,
			matchedAt: null,
		};
		await this.store.insertFeeInvoice(invoice).catch((error: Error) => {
			throw new ConflictException(accountsRefusal(error.message));
		});
		await this.log.append(invoice.createdBy, 'feeInvoice.save', 'feeInvoice', invoice.id, [], {
			provider: invoice.provider,
			month: invoice.month,
		});
		return invoice;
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
		return { role: row.kind === 'card' ? 'upi_card_clearing' : 'payment_method_clearing' };
	}

	/** Match: everything the invoice still has to post, once. */
	async match(id: string, principal: AuthenticatedPrincipal | undefined, now = new Date()): Promise<FeeInvoice> {
		const invoice = await this.store.feeInvoice(id);
		if (!invoice) throw new NotFoundException(accountsRefusal('fee_invoice_not_found'));
		if (invoice.status === 'matched') throw new ConflictException(accountsRefusal('fee_invoice_matched'));
		const by = principal?.userId ?? null;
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
		const matched = await this.transactions.withTransaction(async (context) => {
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
							idempotencyKey: `feeInvoice:${invoice.id}:adjustment`,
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
							idempotencyKey: `feeInvoice:${invoice.id}:bank`,
						},
						context,
						by,
					)
				: null;
			const next: FeeInvoice = {
				...invoice,
				booked,
				status: 'matched',
				adjustmentVoucherId: adjustment?.id ?? null,
				bankVoucherId: bank?.id ?? null,
				matchedAt: now.toISOString(),
			};
			await this.store.saveFeeInvoice(next, context);
			return next;
		});
		const owed = await this.toBePaid(matched, fees.chargesLedgerId, at.id, principal);
		const done = owed ? { ...matched, expenseBillId: owed } : matched;
		if (owed) await this.store.saveFeeInvoice(done);
		await this.log.append(by, 'feeInvoice.match', 'feeInvoice', invoice.id, [], {
			chargesDiffPaise: chargesDiff,
			gstDiffPaise: gstDiff,
		});
		return done;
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
		const lines = invoice.lines.filter((line) => line.how === 'toBePaid');
		if (!lines.length) return null;
		if (!chargesLedgerId) throw refuse('fee_invoice_ledger_needed');
		const bill = await this.bills.create({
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
				gstRatePct: line.taxableINR ? Math.round((line.gstINR / line.taxableINR) * 10_000) / 100 : 0,
				credit: 'claim',
				blockedClause: '',
			})),
		});
		await this.bills.post(bill.id, principal);
		return bill.id;
	}
}

const FeeInvoiceQuery = z.object({
	month: z
		.string()
		.regex(/^\d{4}-\d{2}$/)
		.optional(),
});
const FeeBookedQuery = z.object({ methodRowId: z.string().min(1), month: z.string().regex(/^\d{4}-\d{2}$/) });

/** H8: Accounts › Settlements › Fee invoices. */
@ApiTags(API_TAGS.orders)
@Audience('admin')
@Controller('admin/accounts/fee-invoices')
export class FeeInvoicesController {
	constructor(private readonly invoices: FeeInvoicesService) {}

	@Get()
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({ operationId: 'feeInvoices', summary: "Providers' monthly fee invoices (H8)" })
	list(@Query(new ZodValidationPipe(FeeInvoiceQuery)) query: z.infer<typeof FeeInvoiceQuery>) {
		return this.invoices.list(query.month);
	}

	@Get('booked')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({ operationId: 'feeInvoiceBooked', summary: "What a provider's month of payouts booked (H8)" })
	booked(@Query(new ZodValidationPipe(FeeBookedQuery)) query: z.infer<typeof FeeBookedQuery>) {
		return this.invoices.booked(query.methodRowId, query.month);
	}

	@Post()
	@RequirePermissions('accounts.edit')
	@ApiOperation({ operationId: 'feeInvoiceSave', summary: 'Save a fee invoice as typed (H8)' })
	create(
		@Body(new ZodValidationPipe(FeeInvoiceWrite)) body: FeeInvoiceWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.invoices.create(body, principal);
	}

	@Post(':id/match')
	@RequirePermissions('accounts.edit')
	@ApiOperation({ operationId: 'feeInvoiceMatch', summary: 'Match a fee invoice: post what it still has to (H8)' })
	match(@Param('id') id: string, @Principal() principal?: AuthenticatedPrincipal) {
		return this.invoices.match(id, principal);
	}
}
