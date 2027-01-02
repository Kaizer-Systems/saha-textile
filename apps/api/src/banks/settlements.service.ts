import { createHash, randomUUID } from 'node:crypto';

import {
	BadRequestException,
	ConflictException,
	Inject,
	Injectable,
	NotFoundException,
	Optional,
} from '@nestjs/common';
import type {
	ChartOfAccounts,
	DocumentUndo,
	GatewayCharge,
	MoneyLanding,
	OrderPayment,
	PaymentMethodNode,
	Settlement,
	SettlementImported,
	SettlementImportWrite,
	SettlementKind,
	SettlementList,
	SettlementListQuery,
	SettlementPreview,
	SettlementRefundDocument,
	CreditNote,
	CreditNoteRefund,
	SettlementRow,
	SettlementRowWrite,
} from '@saha-textile/contracts';
import {
	UNSETTLED_AFTER_DAYS,
	UNSETTLED_LOOKBACK_DAYS,
	PayoutHeldError,
	cardSalesDay,
	instrumentsOf,
	defaultStockLocation,
	istDay,
	EVERY_PLACE,
	ledgerClass,
	payoutExpectation,
	payoutHolds,
	payoutOfProvider,
	payoutPayer,
	payoutProblem,
	payoutsOf,
	PAYOUTS_NOT_MATCHED,
	receiptLanding,
	rowsPaidBeyond,
	settlementRows,
	stillWaiting,
	stillWaitingPaise,
	waitingClearedPosting,
	waitingPaise,
	machineRowExpected,
	machineWayOf,
	methodChargeFor,
	usedAtOf,
	addDays,
	type GeneralLedgerRepository,
	type LedgerRef,
	type AdminOrderRepository,
	type AuditLogRepository,
	type BankRepository,
	type CreditNoteRepository,
	type LocationRepository,
	type MoneyLandingRepository,
	type OrderPaymentRepository,
	type PayoutPayer,
	type RefundVoucherRepository,
	type SettlementRepository,
	type SupplierRepository,
	type TransactionContext,
	type TransactionManagerPort,
} from '@saha-textile/core-domain';

import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { codedRefusal } from '../common/coded-refusal';
import { checkDay, type DayChecks } from '../date-rules/check-day';
import { DateRulesService } from '../date-rules/date-rules.service';
import { payoutFacts } from '../date-rules/records-books';
import {
	ADMIN_ORDER_REPOSITORY,
	AUDIT_LOG_REPOSITORY,
	BANK_REPOSITORY,
	CREDIT_NOTE_REPOSITORY,
	LOCATION_REPOSITORY,
	GENERAL_LEDGER_REPOSITORY,
	MONEY_LANDING_REPOSITORY,
	ORDER_PAYMENT_REPOSITORY,
	REFUND_VOUCHER_REPOSITORY,
	SETTLEMENT_REPOSITORY,
	SUPPLIER_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { BooksPostingService } from '../ledger/books-posting';
import { LedgerService } from '../ledger/ledger.service';
import { PaymentMethodsService } from '../payment-methods/payment-methods.service';

const refuse = (code: string, params?: Record<string, string>) =>
	new BadRequestException(accountsRefusal(code, params));

/**
 * F-23 (audit, 6 Dec 2026): the payments a payout row can pay, by the kind of payout. A gateway or UPI provider
 * (CCAvenue, PayPal, PhonePe, Razorpay…) pays out money taken through it, by UPI or by card as well as through the
 * gateway's page; all of it waits in a clearing ledger the payout then clears. A courier remits cash on delivery.
 */
const PAID_OUT_BY: Record<'gateway' | 'cod', ReadonlySet<OrderPayment['method']>> = {
	gateway: new Set(['gateway', 'upi', 'card']),
	cod: new Set(['cashOnDelivery']),
};

/**
 * Brief "Refunds, fees and draft entries" F1 (19 Dec 2026): the refunds a payout can take back, by how they were made:
 * a gateway's refunds made through it, a card machine's made on it. A courier takes none.
 */
const REFUNDED_BY: Record<'gateway' | 'card_machine', ReadonlySet<string>> = {
	gateway: new Set(['gateway']),
	card_machine: new Set(['card_machine']),
};

/**
 * B7-ED5: a credit note's refunds through a gateway or machine that went out, newest round first: the one paid now
 * (when it went that way, for that payment), then each earlier one undone because its money came back (its entry
 * stays; one reversed never went out). After the first round, the document's id carries its round (`<id>~<n>`), which
 * names the entry's key and keeps each round apart when payouts take them.
 */
export function refundRounds(
	note: Pick<CreditNote, 'id' | 'number' | 'refund'>,
	ways: ReadonlySet<string>,
	ofPayment: (paymentId: string | null) => boolean,
): SettlementRefundDocument[] {
	const refund = note.refund;
	if (!note.number || !refund) return [];
	const undone = refund.undone ?? [];
	const roundId = (round: number) => (round ? `${note.id}~${round}` : note.id);
	const out: SettlementRefundDocument[] = [];
	if (refund.status === 'paid' && ways.has(refund.method ?? '') && ofPayment(refund.paymentId))
		out.push({ type: 'creditNote', id: roundId(undone.length), number: note.number });
	for (let round = undone.length - 1; round >= 0; round -= 1) {
		const undo = undone[round] as NonNullable<CreditNoteRefund['undone']>[number];
		if (undo.how === 'came_back' && ways.has(undo.method ?? ''))
			out.push({ type: 'creditNote', id: roundId(round), number: note.number });
	}
	return out;
}

/** F1: the books entry a refund posted, by its document (a credit note's round in its id, `creditNoteRefund:<id>~<n>`). */
const refundKey = (document: SettlementRefundDocument): string =>
	document.type === 'refundVoucher' ? `refundVoucher:${document.id}` : `creditNoteRefund:${document.id}`;

/**
 * A-11: a row as its payout keeps it: one matched to no payment carries what of it waits in Suspense until its payment
 * is found (`matchWaiting`).
 */
const keptRow = (kind: SettlementKind, row: SettlementRow): SettlementRow => {
	const paise = waitingPaise(kind, row);
	return paise ? { ...row, waiting: { paise, cleared: null } } : row;
};

/** A-11: the books entry that took one waiting row out of Suspense, once for each row of a payout. */
const clearedKey = (id: string, index: number): string => `settlement:${id}:row${index}`;

/** What one look for the payments of waiting rows did: the rows cleared, and those their entry was refused for. */
export interface WaitingMatched {
	cleared: number;
	refused: { reference: string; why: string }[];
}

/** C-13: how a payout of a file that pays a payment beyond what is left of it is known: by all that was shown of it. */
const acceptOf = (payoutReference: string, beyond: readonly unknown[]): string | null =>
	beyond.some(Boolean)
		? createHash('sha256')
				.update(JSON.stringify([payoutReference, beyond]))
				.digest('hex')
		: null;

/** Money that was taken and can be paid out: not a payment still waiting, failed or voided. */
const TAKEN: ReadonlySet<OrderPayment['state']> = new Set(['received', 'refunded', 'partRefunded']);

/** Revision 8 (R8-D2): what a payment was expected to cost, its charges and their GST (null: nothing expected). */
const expectedCost = (payment: Pick<OrderPayment, 'expected'>): number | null =>
	payment.expected ? payment.expected.chargesPaise + payment.expected.gstPaise : null;

/**
 * Settlements (accounts brief Q10, D27): a gateway's payout file, a courier's COD remittance file or a store's card
 * machine payouts (revision 6, C2), read in the admin, becomes one settlement per payout. Each row is matched to the
 * order payment it pays (the gateway's own payment id, else the order number; a card batch to the store's card sales on
 * its day), and each payout posts Bank, the charges and their input GST against Gateway clearing, COD receivable or UPI
 * and card clearing. A payout is imported once, known by its reference with its bank account and with its gateway or
 * provider's row, never by the provider's name (core `payoutHolds`); gateway payments no payout has paid after 7 days
 * are listed.
 */
@Injectable()
export class SettlementsService {
	constructor(
		@Inject(SETTLEMENT_REPOSITORY) private readonly repo: SettlementRepository,
		@Inject(BANK_REPOSITORY) private readonly banks: Pick<BankRepository, 'get'>,
		@Inject(ORDER_PAYMENT_REPOSITORY)
		private readonly payments: Pick<
			OrderPaymentRepository,
			| 'findById'
			| 'findByGatewayReference'
			| 'listByOrder'
			| 'listGatewayReceived'
			| 'listCardReceived'
			| 'claimForPayout'
		>,
		@Inject(ADMIN_ORDER_REPOSITORY)
		private readonly orders: Pick<AdminOrderRepository, 'findById' | 'findByNumber'>,
		@Inject(MONEY_LANDING_REPOSITORY) private readonly landing: Pick<MoneyLandingRepository, 'get'>,
		@Inject(LOCATION_REPOSITORY) private readonly locations: Pick<LocationRepository, 'list'>,
		@Inject(TRANSACTION_MANAGER) private readonly tx: TransactionManagerPort,
		@Inject(AUDIT_LOG_REPOSITORY) private readonly audit: Pick<AuditLogRepository, 'append'>,
		private readonly ledger: LedgerService,
		private readonly books: BooksPostingService,
		/** Brief 26 revision 9 (F5): providers, couriers and their machines from Settings › Payment methods. */
		@Optional()
		@Inject(PaymentMethodsService)
		private readonly paymentMethods: Pick<
			PaymentMethodsService,
			'rows' | 'clearingFor' | 'feesOf' | 'feeGstRate'
		> | null = null,
		/** Revision 10, H9: the supplier who invoices a provider's fees, whose State decides their GST. */
		@Optional()
		@Inject(SUPPLIER_REPOSITORY)
		private readonly suppliers: Pick<SupplierRepository, 'findById'> | null = null,
		/** F1: the refunds a payout's refund rows are matched to: refund vouchers, and credit notes paid back. */
		@Optional()
		@Inject(REFUND_VOUCHER_REPOSITORY)
		private readonly refundVouchers: Pick<RefundVoucherRepository, 'listForOrder'> | null = null,
		@Optional()
		@Inject(CREDIT_NOTE_REPOSITORY)
		private readonly creditNotes: Pick<CreditNoteRepository, 'listForOrder'> | null = null,
		/** The date rules: neither a payout nor a sale it pays is dated after today. */
		@Inject(DateRulesService) private readonly dates: DayChecks | null = null,
		/** A-11: what Suspense holds, before a row that waited in it is cleared. */
		@Inject(GENERAL_LEDGER_REPOSITORY) private readonly journal: Pick<GeneralLedgerRepository, 'balancesAt'>,
	) {}

	/** Whose payout file it is: its gateway, its row in Settings › Payment methods and its name (core `payoutPayer`). */
	private async payerOf(
		write: Pick<SettlementImportWrite, 'kind' | 'provider' | 'methodRowId'>,
	): Promise<PayoutPayer> {
		return payoutPayer(write, (await this.paymentMethods?.rows()) ?? []);
	}

	/**
	 * H9 (R10-D6): the provider's row and so its charges ledger and the GST split its invoicing supplier's State gives at
	 * the location the payout books at. Nothing set: as before.
	 */
	private async providerCharges(
		payer: PayoutPayer,
		locationState: string | null,
	): Promise<{ interState?: boolean; ledger?: LedgerRef | null }> {
		if (!this.paymentMethods || !payer.methodRowId) return {};
		const fees = await this.paymentMethods.feesOf(payer.methodRowId);
		const supplier = fees.supplierId && this.suppliers ? await this.suppliers.findById(fees.supplierId) : null;
		return {
			...(supplier && locationState ? { interState: supplier.stateCode !== locationState } : {}),
			...(fees.chargesLedgerId ? { ledger: { id: fees.chargesLedgerId } } : {}),
		};
	}

	/** F5: what one machine took by card on a day, each machine and day read once per file. */
	private machineSales(machineId: string, day: string, read: Map<string, Promise<number>>): Promise<number> {
		const key = `${machineId}:${day}`;
		const known = read.get(key);
		if (known) return known;
		const work = (async () => {
			let paise = 0;
			for (const payment of await this.payments.listCardReceived(day, day))
				if (payment.instrumentId === machineId) paise += Math.round(payment.amountINR * 100);
			return paise;
		})();
		read.set(key, work);
		return work;
	}

	/**
	 * F5: a provider's batch matched to its machine by terminal ID (the only machine when there is one), and to that
	 * machine's card sales on the batch's day. No machine, or no sales, leaves it unmatched.
	 */
	private async matchMachineRow(
		machines: readonly { id: string; terminalId: string | null }[],
		row: SettlementRowWrite,
		read: Map<string, Promise<number>>,
	): Promise<SettlementRow> {
		const salesDate = cardSalesDay(row);
		const machine =
			machines.find((m) => !!m.terminalId && m.terminalId === row.terminalId?.trim()) ??
			(machines.length === 1 && !row.terminalId ? machines[0] : undefined);
		// Revision 10, R10-D7: the card type the file names sets the way of paying its expected charges are read at. Owner,
		// 16 Dec 2026: only the rate typed for that way in Payment methods counts; none typed, nothing is expected.
		const way = machineWayOf(row.cardType);
		// The way's agreed rate, and the GST the law puts on a charge with none agreed, on the batch's day.
		let rate: GatewayCharge | null = null;
		let feeGstRate: number | null = null;
		if (machine && this.paymentMethods) {
			rate = methodChargeFor(await this.paymentMethods.rows(), machine.id, way);
			feeGstRate = await this.paymentMethods.feeGstRate(salesDate);
		}
		const expected = row.cardType ? machineRowExpected(row.grossPaise, rate, feeGstRate) : null;
		return {
			reference: row.reference,
			grossPaise: row.grossPaise,
			chargesPaise: row.chargesPaise,
			gstPaise: row.gstPaise,
			salesDate,
			keptBackPaise: row.keptBackPaise,
			expectedChargesPaise: expected,
			orderId: null,
			orderNumber: null,
			paymentId: null,
			terminalId: row.terminalId ?? null,
			instrumentId: machine?.id ?? null,
			cardSalesPaise: machine ? await this.machineSales(machine.id, salesDate, read) : 0,
		};
	}

	/** F5: the machines under the provider picked (itself when it has none inside). */
	private async machinesOf(methodRowId: string): Promise<{ id: string; terminalId: string | null }[]> {
		const rows = (await this.paymentMethods?.rows()) ?? [];
		const inside = instrumentsOf(rows, methodRowId);
		const own = rows.filter((row) => row.id === methodRowId);
		return (inside.length ? inside : own).map((row) => ({ id: row.id, terminalId: row.terminalId }));
	}

	/**
	 * F5: a provider's payout clears each machine's own clearing, the shared one for a machine without. F1: a refund the
	 * machine took out of the payout comes off the ledger its refund was paid from.
	 */
	private async machineClearing(
		rows: readonly SettlementRow[],
		by: string | null,
	): Promise<{ ledger: LedgerRef; paise: number }[]> {
		const byLedger = new Map<string, { ledger: LedgerRef; paise: number }>();
		for (const row of rows) {
			const own =
				(await this.refundLedger(row)) ??
				(await this.paymentMethods?.clearingFor(row.instrumentId, by)) ??
				null;
			const ledger: LedgerRef = own ?? { role: 'upi_card_clearing' };
			const key = JSON.stringify(ledger);
			const found = byLedger.get(key) ?? { ledger, paise: 0 };
			found.paise += row.grossPaise - (row.refundPaise ?? 0);
			byLedger.set(key, found);
		}
		return [...byLedger.values()];
	}

	/** F1: the books entry of a refund, and so the ledger it was paid from and how much: its first credit line. */
	private async refundPosted(
		document: SettlementRefundDocument,
	): Promise<{ ledger: LedgerRef; paise: number } | null> {
		const posted = await this.ledger.voucherByKey(refundKey(document));
		const line = posted?.lines.find((l) => l.creditPaise > 0);
		return line ? { ledger: { id: line.ledgerId }, paise: line.creditPaise } : null;
	}

	/** F1: the ledger a refund row's refund was paid from (null: not a refund row, or its entry can't be read). */
	private async refundLedger(row: SettlementRow): Promise<LedgerRef | null> {
		return row.refundDocument ? ((await this.refundPosted(row.refundDocument))?.ledger ?? null) : null;
	}

	/**
	 * F1: the refunds of an order made through this kind of payout's gateway or machine, of its refunded payment when
	 * known: refund vouchers refunded, and credit notes paid back.
	 */
	private async refundsOf(
		kind: 'gateway' | 'card_machine',
		orderId: string,
		paymentId: string | null,
	): Promise<SettlementRefundDocument[]> {
		const ways = REFUNDED_BY[kind];
		const [vouchers, notes] = await Promise.all([
			this.refundVouchers?.listForOrder(orderId) ?? [],
			this.creditNotes?.listForOrder(orderId) ?? [],
		]);
		const ofPayment = (id: string | null) => !paymentId || id === paymentId;
		return [
			...vouchers
				.filter((v) => v.status === 'refunded' && ways.has(v.how) && ofPayment(v.paymentId))
				.map((v): SettlementRefundDocument => ({ type: 'refundVoucher', id: v.id, number: v.number })),
			...notes.flatMap((n) => refundRounds(n, ways, ofPayment)),
		];
	}

	/**
	 * F1: a refund row matched to its refund: the refunded payment by the gateway's own id, else the order by its number;
	 * then, among that order's refunds made through the same gateway or machine, the first whose books entry paid out
	 * exactly the row's refund, not taken by an earlier payout or another row of the file. Its order is kept; its
	 * `paymentId` stays null, so the refunded payment is never read as paid by this payout.
	 */
	private async matchRefundRow(
		kind: 'gateway' | 'card_machine',
		payer: PayoutPayer,
		row: SettlementRowWrite,
		taken: Set<string>,
		already: boolean,
	): Promise<SettlementRow> {
		const base: SettlementRow = {
			reference: row.reference,
			grossPaise: row.grossPaise,
			chargesPaise: row.chargesPaise,
			gstPaise: row.gstPaise,
			salesDate: row.salesDate,
			keptBackPaise: row.keptBackPaise,
			refundPaise: row.refundPaise,
			cardSalesPaise: null,
			expectedChargesPaise: null,
			orderId: null,
			orderNumber: null,
			paymentId: null,
			refundDocument: null,
			...(row.terminalId ? { terminalId: row.terminalId } : {}),
		};
		const paid = payer.gateway ? await this.payments.findByGatewayReference(payer.gateway, row.reference) : null;
		const order = paid ? await this.orders.findById(paid.orderId) : await this.orders.findByNumber(row.reference);
		const orderId = paid?.orderId ?? order?.id;
		if (!orderId) return base;
		const refunds = await this.refundsOf(kind, orderId, paid?.id ?? null);
		// An imported payout shows its own refunds again; a new one never takes a refund an earlier payout took.
		const before = already ? new Set<string>() : await this.repo.refundDocumentsTaken(refunds.map((r) => r.id));
		for (const refund of refunds) {
			if (before.has(refund.id)) continue;
			const posted = await this.refundPosted(refund);
			// Another row of the file may have taken it while its entry was read.
			if (posted?.paise !== row.refundPaise || taken.has(refund.id)) continue;
			taken.add(refund.id);
			return { ...base, orderId, orderNumber: order?.orderNumber ?? null, refundDocument: refund };
		}
		return { ...base, orderId, orderNumber: order?.orderNumber ?? null };
	}

	/** Revision 6, C2: what the store's counter took by card on a day, each day read once per file. */
	private cardSales(locationId: string, day: string, read: Map<string, Promise<number>>): Promise<number> {
		const known = read.get(day);
		if (known) return known;
		const work = (async () => {
			let paise = 0;
			for (const payment of await this.payments.listCardReceived(day, day)) {
				const order = await this.orders.findById(payment.orderId);
				if (order?.shipsFromLocationId === locationId) paise += Math.round(payment.amountINR * 100);
			}
			return paise;
		})();
		read.set(day, work);
		return work;
	}

	/** The ledger a payment's receipt landed in (its first debit line), or null while it has no receipt that says. */
	private async landedOf(paymentId: string): Promise<string | null> {
		const receipt = await this.ledger.voucherByKey(`receipt:${paymentId}`);
		return receipt?.lines.find((line) => line.debitPaise > 0)?.ledgerId ?? null;
	}

	/**
	 * F-23 (review P7): whether a payment's receipt landed straight in a bank account or a cash ledger (Where money lands
	 * lets UPI land in any ledger). That money is already in hand, not waiting in a clearing ledger, so it is not part
	 * of any payout: a payout clearing it would put the same money in the bank twice.
	 */
	private async inHand(paymentId: string, chart: () => Promise<ChartOfAccounts>): Promise<boolean> {
		const landed = await this.landedOf(paymentId);
		if (!landed) return false;
		const { ledgers, groups } = await chart();
		const ledger = ledgers.find((l) => l.id === landed);
		return !!ledger && ledgerClass(ledger, groups) !== 'other';
	}

	/** The chart, read once for every question of one preview or import. */
	private chartOnce(): () => Promise<ChartOfAccounts> {
		let read: Promise<ChartOfAccounts> | null = null;
		return () => (read ??= this.ledger.chart());
	}

	/**
	 * F-23 (review P7): a payout is refused while one of its rows pays a payment whose money landed straight in a bank or
	 * cash ledger, naming the order: that payment is not part of the payout (`payout_payment_in_hand`).
	 */
	private async refuseInHand(
		payoutReference: string,
		rows: readonly SettlementRow[],
		chart: () => Promise<ChartOfAccounts>,
	): Promise<void> {
		for (const row of rows) {
			if (!row.paymentId || !(await this.inHand(row.paymentId, chart))) continue;
			const order = row.orderNumber ?? row.reference;
			throw new BadRequestException(
				codedRefusal(
					'payout_payment_in_hand',
					`The payment of order ${order} was received straight into a bank or cash ledger, so it is not part of payout ${payoutReference}.`,
					'rows',
					{ payoutReference, orderNumber: order },
				),
			);
		}
	}

	/**
	 * Brief 26 revision 8: what a gateway payout clears, row by row: the ledger the row's payment landed in (its receipt's
	 * debit), else the gateway's own clearing once it has a bank, else Where money lands. What a row kept back is not
	 * cleared again (revision 7, D2). A payment that landed in a bank or cash ledger never reaches here (F-23, P7). F1:
	 * a refund the gateway took out of the payout is cleared that much less from the ledger its refund was paid from.
	 * A-11: a row matched to no payment clears nothing: nobody knows whose money it is, so it waits in Suspense.
	 */
	private async clearingOf(
		payer: PayoutPayer,
		rows: readonly SettlementRow[],
		landing: MoneyLanding,
		by: string | null,
		/** Revision 9 (F5): a courier's own clearing, for rows whose payment's receipt can't be read. */
		courier: LedgerRef | null = null,
	): Promise<{ ledger: LedgerRef; paise: number }[]> {
		const own = payer.gateway ? await this.books.gatewayClearing(payer.gateway, by) : null;
		const otherwise = courier ?? own ?? (receiptLanding('gateway', landing) as LedgerRef);
		const suspense: LedgerRef | null = rows.some((row) => row.waiting)
			? { id: await this.suspenseLedger(by) }
			: null;
		const byLedger = new Map<string, { ledger: LedgerRef; paise: number }>();
		for (const row of rows) {
			const landed = row.paymentId ? await this.landedOf(row.paymentId) : null;
			// F1: a refund taken comes off the ledger its refund was paid from.
			const ledger: LedgerRef =
				row.waiting && suspense
					? suspense
					: ((await this.refundLedger(row)) ?? (landed ? { id: landed } : otherwise));
			const key = JSON.stringify(ledger);
			const found = byLedger.get(key) ?? { ledger, paise: 0 };
			found.paise += row.grossPaise - row.keptBackPaise - (row.refundPaise ?? 0);
			byLedger.set(key, found);
		}
		return [...byLedger.values()];
	}

	/** A card machine's batch: matched when the store took card payments on its sales day. */
	private async matchCardRow(
		locationId: string,
		row: SettlementRowWrite,
		read: Map<string, Promise<number>>,
	): Promise<SettlementRow> {
		const salesDate = cardSalesDay(row);
		return {
			reference: row.reference,
			grossPaise: row.grossPaise,
			chargesPaise: row.chargesPaise,
			gstPaise: row.gstPaise,
			salesDate,
			keptBackPaise: row.keptBackPaise,
			expectedChargesPaise: null,
			orderId: null,
			orderNumber: null,
			paymentId: null,
			cardSalesPaise: await this.cardSales(locationId, salesDate, read),
		};
	}

	/**
	 * A row's order payment: by the gateway's own payment id, else by the order number. F-23 (review P7): among the
	 * order's payments, the one for the row's amount first, and one still waiting in a clearing ledger before one whose
	 * money landed straight in a bank or cash ledger (which Import then refuses to clear).
	 */
	private async matchRow(
		kind: SettlementKind,
		payer: PayoutPayer,
		row: SettlementRowWrite,
		chart: () => Promise<ChartOfAccounts>,
	): Promise<SettlementRow> {
		const base = {
			reference: row.reference,
			grossPaise: row.grossPaise,
			chargesPaise: row.chargesPaise,
			gstPaise: row.gstPaise,
			salesDate: row.salesDate,
			keptBackPaise: row.keptBackPaise,
			cardSalesPaise: null,
			expectedChargesPaise: null,
		};
		const byGateway = payer.gateway
			? await this.payments.findByGatewayReference(payer.gateway, row.reference)
			: null;
		if (byGateway) {
			const order = await this.orders.findById(byGateway.orderId);
			return {
				...base,
				orderId: byGateway.orderId,
				orderNumber: order?.orderNumber ?? null,
				paymentId: byGateway.id,
				// Revision 8 (R8-D2): what the payment was expected to cost, to check the payout against.
				expectedChargesPaise: expectedCost(byGateway),
			};
		}
		const order = await this.orders.findByNumber(row.reference);
		if (!order) return { ...base, orderId: null, orderNumber: null, paymentId: null };
		// F-23: the order's payment this kind of payout pays, the one for the row's amount first.
		const paidOut = PAID_OUT_BY[kind === 'gateway' ? 'gateway' : 'cod'];
		const candidates = (await this.payments.listByOrder(order.id)).filter(
			(p) => paidOut.has(p.method) && TAKEN.has(p.state),
		);
		const ranked = [
			...candidates.filter((p) => Math.round(p.amountINR * 100) === row.grossPaise),
			...candidates.filter((p) => Math.round(p.amountINR * 100) !== row.grossPaise),
		];
		let payment = ranked[0];
		for (const candidate of ranked)
			if (!(await this.inHand(candidate.id, chart))) {
				payment = candidate;
				break;
			}
		return {
			...base,
			orderId: order.id,
			orderNumber: order.orderNumber,
			paymentId: payment?.id ?? null,
			expectedChargesPaise: payment ? expectedCost(payment) : null,
		};
	}

	/**
	 * What a payout clears: a gateway's rows each payment's clearing (revision 8); a provider's machines their own
	 * clearings, and a courier's rows its own clearing (revision 9, F5); a store's card machine taking refunds back, its
	 * sales from the shared clearing and its refunds from where they were paid (F1); else one landing.
	 */
	private async clearingFor(
		write: Pick<SettlementImportWrite, 'kind' | 'methodRowId'>,
		payer: PayoutPayer,
		rows: readonly SettlementRow[],
		landing: MoneyLanding,
		by: string | null,
	): Promise<{ ledger: LedgerRef; paise: number }[]> {
		if (write.kind === 'gateway') return this.clearingOf(payer, rows, landing, by);
		if (write.kind === 'card_machine' && (write.methodRowId || rows.some((row) => row.refundDocument)))
			return this.machineClearing(rows, by);
		const own = write.methodRowId ? await this.paymentMethods?.clearingFor(write.methodRowId, by) : null;
		if (own) return this.clearingOf(payer, rows, landing, by, own);
		// A-11: a courier with no clearing of its own: its money comes from one landing, but for what waits in Suspense.
		return rows.some((row) => row.waiting)
			? this.clearingOf(payer, rows, landing, by, receiptLanding('cashOnDelivery', landing))
			: [];
	}

	/** What one payout of the file will hold once saved (core `payoutHolds`). */
	private holdsOf(
		write: Pick<SettlementImportWrite, 'kind' | 'bankAccountId'>,
		payer: PayoutPayer,
		payout: { payoutReference: string },
	): string[] {
		return payoutHolds({ ...write, ...payer, payoutReference: payout.payoutReference });
	}

	/** The payouts in the books that hold these references, by reference held. */
	private async heldBy(holds: readonly string[]): Promise<Map<string, { provider: string; date: string }>> {
		const found = await this.repo.payoutsHolding(holds);
		return new Map(found.flatMap((payout) => payout.holds.map((hold) => [hold, payout] as const)));
	}

	/** The order payments that new payouts pay, by id. */
	private async paymentsOf(
		payouts: readonly { rows: readonly SettlementRow[] }[],
	): Promise<Map<string, OrderPayment>> {
		const ids = new Set(payouts.flatMap((payout) => payout.rows.flatMap((row) => row.paymentId ?? [])));
		const found = await Promise.all([...ids].map((id) => this.payments.findById(id)));
		return new Map(found.flatMap((payment) => (payment ? [[payment.id, payment] as const] : [])));
	}

	/**
	 * C-13: the rows of these new payouts that pay a payment beyond what is left of it, worked out from the payouts in
	 * the books each time (core `rowsPaidBeyond`): one entry for each row, null where nothing is beyond.
	 */
	private async beyondOf(
		payouts: readonly { payoutReference: string; date: string; rows: readonly SettlementRow[] }[],
		payer: PayoutPayer,
		payments: ReadonlyMap<string, OrderPayment>,
		context?: TransactionContext,
	) {
		const ids = [...new Set(payouts.flatMap((payout) => payout.rows.flatMap((row) => row.paymentId ?? [])))];
		return rowsPaidBeyond(payouts, payer.name, payments, await this.repo.paidOutOf(ids, context));
	}

	/**
	 * Q10 before saving: the file's payouts with their rows matched, each marked when imported already. C-13: a row that
	 * pays its payment beyond what is left of it, counting the payouts in the books and those before it in the file,
	 * says so.
	 */
	async preview(
		write: SettlementImportWrite,
		/** The chart, read once for the preview and the import that runs it. */
		chart = this.chartOnce(),
	): Promise<SettlementPreview> {
		const payouts = payoutsOf(write.rows);
		const payer = await this.payerOf(write);
		const heldBy = await this.heldBy(payouts.flatMap((payout) => this.holdsOf(write, payer, payout)));
		const read = new Map<string, Promise<number>>();
		const machines =
			write.kind === 'card_machine' && write.methodRowId ? await this.machinesOf(write.methodRowId) : null;
		// F1: the refunds the file's refund rows took, each once.
		const taken = new Set<string>();
		const match = (row: SettlementRowWrite, already: boolean) =>
			row.refundPaise && write.kind !== 'cod'
				? this.matchRefundRow(write.kind, payer, row, taken, already)
				: machines
					? this.matchMachineRow(machines, row, read)
					: write.kind === 'card_machine'
						? this.matchCardRow(write.locationId as string, row, read)
						: this.matchRow(write.kind, payer, row, chart);
		const matched = await Promise.all(
			payouts.map(async (payout) => {
				const holder = this.holdsOf(write, payer, payout).flatMap((hold) => heldBy.get(hold) ?? [])[0];
				const done = !!holder;
				const rows = await Promise.all(payout.rows.map((row) => match(row, done)));
				return {
					payoutReference: payout.payoutReference,
					date: payout.date,
					rows,
					grossPaise: payout.grossPaise,
					chargesPaise: payout.chargesPaise,
					gstPaise: payout.gstPaise,
					keptBackPaise: payout.keptBackPaise,
					refundPaise: payout.refundPaise,
					netPaise: payout.netPaise,
					...payoutExpectation(rows),
					matched: rows.filter((r) => r.paymentId || r.cardSalesPaise || r.refundDocument).length,
					already: done,
					...(holder ? { importedAs: { provider: holder.provider, date: holder.date } } : {}),
				};
			}),
		);
		// A payout in the books already counts through the books, never a second time through the file.
		const fresh = matched.filter((payout) => !payout.already);
		const beyond = new Map(
			(await this.beyondOf(fresh, payer, await this.paymentsOf(fresh))).map(
				(rows, i) => [fresh[i], rows] as const,
			),
		);
		return {
			payouts: matched.map((payout) => {
				const rows = beyond.get(payout);
				return {
					...payout,
					rows: payout.rows.map((row, i) => ({ ...row, ...(rows?.[i] ? { beyond: rows[i] } : {}) })),
					accept: acceptOf(payout.payoutReference, rows ?? []),
				};
			}),
		};
	}

	/**
	 * The day the bank got a payout: in the books, up to today, and never before the money it pays was taken (a row's
	 * card sales, its order's payment), as far as that is known. A sale after the payout is asked about by itself first:
	 * when it lies after today, its own day is the wrong one.
	 */
	private async daysOf(
		payout: { date: string; rows: readonly SettlementRow[] },
		payments: ReadonlyMap<string, OrderPayment>,
		principal: AuthenticatedPrincipal | undefined,
		now: Date,
	): Promise<void> {
		const sold = [...new Set(payout.rows.flatMap((row) => row.salesDate ?? []))];
		for (const day of sold.filter((one) => one > payout.date))
			await checkDay(this.dates, 'settlement.salesDate', day, principal, { now });
		const paid = payout.rows.flatMap((row) => payments.get(row.paymentId ?? '')?.receivedOn ?? []);
		await checkDay(this.dates, 'settlement.date', payout.date, principal, {
			record: payoutFacts([...sold, ...paid]),
			now,
		});
	}

	/**
	 * Q10 Import: every payout not imported before is saved and posted, each in its own transaction. Revision 6, C2: a
	 * card machine's payout whose batches have no card sales on their day is left out and listed, never posted. The
	 * same file sent twice at once makes each payout once: the second finds its references held, posts nothing and is
	 * answered with the payout as skipped.
	 *
	 * C-13: a payout with a row that pays its payment beyond what is left of it is booked only when the person chose it
	 * from what the check showed (`acceptedPayouts`); any other is left out and named. It is asked again where the payout
	 * is written, after this import has taken the payments it pays (`claimForPayout`), so of two files paying one payment
	 * at the same moment the second sees what the first paid.
	 */
	async import(
		write: SettlementImportWrite,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<SettlementImported> {
		const account = await this.banks.get(write.bankAccountId);
		if (!account) throw new NotFoundException(accountsRefusal('bank_account_not_found'));
		const [landing, locations] = await Promise.all([this.landing.get(), this.locations.list()]);
		if (write.locationId && !locations.some((l) => l.id === write.locationId && l.active))
			throw refuse('location_unknown');
		const chart = this.chartOnce();
		const preview = await this.preview(write, chart);
		// F1: a refund taken out of a new payout must be one made here, through the same gateway or machine. Its days are
		// asked here too, before any payout of the file is written, and also of one that will only be listed.
		const asked = preview.payouts.filter((p) => !p.already);
		const payments = await this.paymentsOf(asked);
		for (const payout of asked) {
			await this.daysOf(payout, payments, principal, now);
			const loose = payout.rows.find((r) => r.refundPaise && !r.refundDocument);
			if (loose)
				throw refuse('settlement_refund_unmatched', {
					payoutReference: payout.payoutReference,
					reference: loose.reference,
				});
		}
		const card = write.kind === 'card_machine';
		const unmatched = preview.payouts.filter((p) => card && !p.already && p.matched < p.rows.length);
		const chosen = new Set(write.acceptedPayouts);
		const left = preview.payouts.filter((p) => p.accept && !chosen.has(p.accept));
		const paidBefore = left.map((p) => p.payoutReference);
		const fresh = preview.payouts.filter((p) => !p.already && !unmatched.includes(p) && !left.includes(p));
		for (const payout of fresh) {
			const problem = payoutProblem(payout);
			if (problem) throw refuse(problem, { payoutReference: payout.payoutReference });
			await this.refuseInHand(payout.payoutReference, payout.rows, chart);
		}
		const posts = await this.books.willPost();
		// A card machine's payout books at its store, whose counter took the card sales.
		const locationId = write.locationId ?? account.locationId ?? defaultStockLocation(locations);
		if (posts && fresh.length && !locationId) throw refuse('books_need_a_location');
		const by = principal?.userId ?? null;
		const saved: Settlement[] = [];
		const skipped = preview.payouts.filter((p) => p.already).map((p) => p.payoutReference);
		const payer = await this.payerOf(write);
		const charges = await this.providerCharges(
			payer,
			locations.find((location) => location.id === locationId)?.stateCode ?? null,
		);
		for (const payout of fresh) {
			const id = `stl_${randomUUID()}`;
			// What was shown stays out of the books: it is worked out again whenever it is asked.
			const rows = payout.rows.map(({ beyond: _beyond, ...row }) => keptRow(write.kind, row));
			const waiting = stillWaitingPaise(rows);
			const pays = [...new Set(rows.flatMap((row) => row.paymentId ?? []))];
			const clearing = posts ? await this.clearingFor(write, payer, rows, landing, by) : [];
			const settlement = await this.onceOnly(async (context) => {
				await this.payments.claimForPayout(pays, context);
				// Read again where it is written: another import of the same file may have finished since the check.
				const held = await this.repo.payoutsHolding(this.holdsOf(write, payer, payout), context);
				if (held.length) return 'held' as const;
				// C-13: another payout may have paid one of these payments since the check: more than was shown is not chosen.
				const [since] = await this.beyondOf([payout], payer, payments, context);
				if (since?.some((row, i) => row && row.paid > (payout.rows[i]?.beyond?.paid ?? -1)))
					return 'paid_before' as const;
				const voucher = posts
					? await this.ledger.post(
							{
								kind: 'receipt',
								date: payout.date,
								narration: `${payer.name} payout ${payout.payoutReference}`,
								source: { type: 'settlement', id, number: payout.payoutReference },
								// Once per payout: the payout saved below holds its references (`ONCE_PER`), and both are one
								// transaction, so a payout met twice posts nothing.
								idempotencyKey: `settlement:${id}`,
								// No person is waiting on this posting: when its month is shut it moves to the first open day by itself.
								late: 'automatic',
								mayPostWhenClosed: !!principal?.permissions.includes('accounts.lock'),
								lines: settlementRows(
									write.kind,
									payout,
									{ id: account.ledgerId },
									landing,
									clearing,
									charges,
								).map((row) => ({
									...row,
									locationId: locationId as string,
								})),
							},
							context,
							by,
						)
					: null;
				const entry: Settlement = {
					id,
					kind: write.kind,
					provider: payer.name,
					gateway: payer.gateway,
					payoutReference: payout.payoutReference,
					date: payout.date,
					bankAccountId: account.id,
					rows,
					grossPaise: payout.grossPaise,
					chargesPaise: payout.chargesPaise,
					gstPaise: payout.gstPaise,
					keptBackPaise: payout.keptBackPaise,
					refundPaise: payout.refundPaise,
					netPaise: payout.netPaise,
					expectedPaise: payout.expectedPaise,
					differencePaise: payout.differencePaise,
					differingRows: payout.differingRows,
					matched: payout.matched,
					...(waiting ? { waitingPaise: waiting } : {}),
					locationId: write.locationId,
					...(payer.methodRowId ? { methodRowId: payer.methodRowId } : {}),
					voucherId: voucher?.id ?? null,
					fileName: write.fileName,
					createdAt: now.toISOString(),
					createdBy: by,
				};
				await this.repo.insert(entry, context);
				await this.audit.append(
					{
						id: `aud_${randomUUID()}`,
						actorUserId: by,
						targetUserId: null,
						audience: 'admin',
						action: 'settlement.import',
						entityType: 'settlement',
						entityId: id,
						severity: 'info',
						retentionTier: 'books',
						diffs: [],
						metadata: {
							provider: payer.name,
							payoutReference: payout.payoutReference,
							netPaise: payout.netPaise,
							matched: `${payout.matched} of ${payout.rows.length}`,
							...(waiting ? { waitingPaise: waiting } : {}),
							// C-13: the orders whose payment the person chose to book beyond what was left of it.
							...(payout.accept
								? {
										paidBeyond: payout.rows
											.filter((row) => row.beyond)
											.map((row) => row.orderNumber ?? row.reference)
											.join(', '),
									}
								: {}),
						},
						requestId: null,
						ipHash: null,
						userAgentHash: null,
						createdAt: now.toISOString(),
					},
					context,
				);
				return entry;
			});
			if (settlement === 'held') skipped.push(payout.payoutReference);
			else if (settlement === 'paid_before') paidBefore.push(payout.payoutReference);
			else saved.push(settlement);
		}
		return {
			saved,
			skipped,
			unmatched: unmatched.map((p) => p.payoutReference),
			paidBefore,
		};
	}

	/** A-11: the ledger unmatched rows wait in, made the first time one is booked. */
	private suspenseLedger(by: string | null): Promise<string> {
		const { role, name, group } = PAYOUTS_NOT_MATCHED;
		return this.ledger.ensureRoleLedger(role, name, group, by);
	}

	/**
	 * A-11: whether Suspense holds as much as its rows say still waits. It holds less once a person moved some of it out
	 * with an entry of their own (or by editing a payout's): clearing a row then could move the same money twice.
	 */
	private async holdsAllWaiting(payouts: readonly Settlement[], day: string): Promise<boolean> {
		const waits = payouts.reduce((sum, { voucherId, rows }) => sum + (voucherId ? stillWaitingPaise(rows) : 0), 0);
		if (!waits) return true;
		const ledgerId = await this.suspenseLedger(null);
		return -((await this.journal.balancesAt(day, EVERY_PLACE))[ledgerId] ?? 0) >= waits;
	}

	/**
	 * A-11: looks again for the payments of the rows that wait in Suspense, as the import looked (the hourly job
	 * `payout-row-match`): a payment recorded after its payout came in is found then. A payment that landed straight in a
	 * bank or cash ledger, or that payouts have paid in full already, clears nothing: its row goes on waiting. A row whose
	 * entry is refused is named, and the others go on. Nothing is cleared while Suspense holds less than waits in it.
	 */
	async matchWaiting(now = new Date(), signal?: AbortSignal): Promise<WaitingMatched> {
		const done: WaitingMatched = { cleared: 0, refused: [] };
		const waiting = await this.repo.waiting();
		if (!(await this.holdsAllWaiting(waiting, istDay(now)))) {
			const why = 'holds less than its rows, so a person moved money out of it';
			return { cleared: 0, refused: [{ reference: PAYOUTS_NOT_MATCHED.name, why }] };
		}
		const landing = await this.landing.get();
		const chart = this.chartOnce();
		for (const payout of waiting) {
			const payer = await this.payerOf(payout);
			for (const [index, row] of payout.rows.entries()) {
				if (signal?.aborted) return done;
				if (!row.waiting || row.waiting.cleared) continue;
				const { payoutReference, date } = payout;
				try {
					const found = await this.matchRow(payout.kind, payer, { ...row, payoutReference, date }, chart);
					if (found.paymentId && !(await this.inHand(found.paymentId, chart)))
						done.cleared += (await this.clearRow(payout, index, found, payer, landing, now)) ? 1 : 0;
				} catch (error) {
					done.refused.push({ reference: row.reference, why: (error as Error).message });
				}
			}
		}
		return done;
	}

	/**
	 * A-11: one waiting row's payment was found. One step takes its money out of Suspense, off the clearing that payment
	 * waited in, and saves the row as matched, over the payout read in that step: the entry has one key for each row, so
	 * two copies, or an undo of the payout at the same moment, never clear it twice. The entry is dated the day the
	 * payment was found, at the place the payout is booked at; the payout's own entry never changes.
	 */
	private async clearRow(
		read: Settlement,
		index: number,
		found: SettlementRow,
		payer: PayoutPayer,
		landing: MoneyLanding,
		now: Date,
	): Promise<boolean> {
		const payment = (await this.payments.findById(found.paymentId as string)) as OrderPayment;
		const [from] = await this.clearingFor(read, payer, [found], landing, null);
		const clearing = from?.ledger ?? (receiptLanding('cashOnDelivery', landing) as LedgerRef);
		const booked = read.voucherId ? await this.ledger.voucher(read.voucherId) : null;
		const [on, at] = [istDay(now), now.toISOString()];
		return this.tx.withTransaction(async (context) => {
			await this.payments.claimForPayout([payment.id], context);
			const payout = await this.repo.get(read.id, context);
			const row = payout?.rows[index];
			if (!payout || payout.undone || !row?.waiting || row.waiting.cleared) return false;
			const { paise } = row.waiting;
			// C-13: payouts have paid all of this payment already: a person says what this row is.
			const [beyond] = await this.beyondOf(
				[{ payoutReference: payout.payoutReference, date: payout.date, rows: [found] }],
				payer,
				new Map([[payment.id, payment]]),
				context,
			);
			if (beyond?.[0]) return false;
			const voucher = booked
				? await this.ledger.post(
						{
							kind: 'journal',
							date: on,
							narration: `Payout ${payout.payoutReference}: ${row.reference} is order ${found.orderNumber ?? found.orderId}`,
							source: { type: 'settlement', id: payout.id, number: payout.payoutReference },
							idempotencyKey: clearedKey(payout.id, index),
							// No person is waiting on this posting: when its month is shut it moves to the first open day by itself.
							late: 'automatic',
							lines: waitingClearedPosting(paise, clearing).map((line) => ({
								...line,
								locationId: (booked.lines[0] as { locationId: string }).locationId,
							})),
						},
						context,
						null,
					)
				: null;
			const { orderId, orderNumber, paymentId, expectedChargesPaise } = found;
			// A shut month moves the entry to its first open day.
			const cleared = { on: voucher?.date ?? on, at, voucherId: voucher?.id ?? null };
			const rows = payout.rows.map((one, i) =>
				i === index
					? { ...one, orderId, orderNumber, paymentId, expectedChargesPaise, waiting: { paise, cleared } }
					: one,
			);
			const next: Settlement = {
				...payout,
				rows,
				...payoutExpectation(rows),
				matched: payout.matched + 1,
				waitingPaise: stillWaitingPaise(rows),
			};
			if (!(await this.repo.saveCleared(next, stillWaitingPaise(payout.rows), context)))
				throw new Error('The payout changed at the same moment');
			await this.audit.append(
				{
					id: `aud_${randomUUID()}`,
					actorUserId: null,
					targetUserId: null,
					audience: 'admin',
					action: 'settlement.rowMatched',
					entityType: 'settlement',
					entityId: payout.id,
					severity: 'info',
					retentionTier: 'books',
					diffs: [],
					metadata: {
						payoutReference: payout.payoutReference,
						reference: row.reference,
						order: orderNumber ?? (orderId as string),
						paise,
					},
					requestId: null,
					ipHash: null,
					userAgentHash: null,
					createdAt: at,
				},
				context,
			);
			return true;
		});
	}

	/**
	 * A-11: with the payout undone, each row of it that was cleared out of Suspense goes back too, read in the undo's own
	 * step so that a row cleared a moment before is not missed; never on a day before its own entry.
	 */
	private async undoCleared(
		id: string,
		write: { on: string; reason: string },
		context: TransactionContext,
		by: string | null,
		mayPostWhenClosed: boolean,
	): Promise<void> {
		const payout = await this.repo.get(id, context);
		for (const [index, { waiting }] of (payout?.rows ?? []).entries()) {
			if (!waiting?.cleared?.voucherId) continue;
			const on = write.on > waiting.cleared.on ? write.on : waiting.cleared.on;
			await this.ledger.undoByKeys([clearedKey(id, index)], { ...write, on }, context, by, mayPostWhenClosed);
		}
	}

	/** The key of the payout's entry that stands (its latest version, when it was edited on the voucher page). */
	private async entryKey(settlement: Settlement): Promise<string | null> {
		if (!settlement.voucherId) return null;
		const entry = await this.ledger.voucher(settlement.voucherId);
		const standing = entry.latestId ? await this.ledger.voucher(entry.latestId) : entry;
		return standing.idempotencyKey;
	}

	/**
	 * C-13, NB-04: takes back a payout imported by mistake. In one transaction its entry is turned round
	 * (`reverseByKey`, keyed, so a second run posts nothing), the payout is marked undone and the references it held are
	 * let go, so the right file can be imported; its payments are waiting for a payout again. Pressed twice, or by two
	 * people at once, it is one undo and both are answered with the payout as undone.
	 *
	 * Refused like every document's undo (`undoHold`): dated after today, its bank line matched, or its month's GST return
	 * filed; and by the ledger when its day is in a locked month. Refused too while a fee invoice of its provider is
	 * matched for its month (`settlement_fee_invoice_matched`): what that match posted rests on this payout's charges.
	 */
	async undo(
		id: string,
		write: DocumentUndo,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<Settlement> {
		const settlement = await this.get(id);
		if (settlement.undone) return settlement;
		const on = write.on ?? istDay(now);
		const key = await this.entryKey(settlement);
		const keys = key ? [key] : [];
		const hold = await this.ledger.undoHold(keys, on, istDay(now));
		if (hold) throw refuse(hold);
		await this.refuseFeeInvoiced(settlement);
		const by = principal?.userId ?? null;
		try {
			await this.tx.withTransaction(async (context) => {
				const why = { on, reason: `Payout ${settlement.payoutReference} undone: ${write.reason}` };
				const closedToo = !!principal?.permissions.includes('accounts.lock');
				await this.undoCleared(id, why, context, by, closedToo);
				const reversal = await this.ledger.undoByKeys(keys, why, context, by, closedToo);
				const undone = { on, reason: write.reason, at: now.toISOString(), by, voucherId: reversal?.id ?? null };
				// Somebody undid it at the same moment: this transaction is dropped whole and theirs stands.
				if (!(await this.repo.markUndone(id, undone, context)))
					throw new ConflictException(accountsRefusal('settlement_undone'));
				await this.audit.append(
					{
						id: `aud_${randomUUID()}`,
						actorUserId: by,
						targetUserId: null,
						audience: 'admin',
						action: 'settlement.undo',
						entityType: 'settlement',
						entityId: id,
						severity: 'info',
						retentionTier: 'books',
						diffs: [],
						metadata: { payoutReference: settlement.payoutReference, reason: write.reason, on },
						requestId: null,
						ipHash: null,
						userAgentHash: null,
						createdAt: now.toISOString(),
					},
					context,
				);
			});
		} catch (error) {
			const today = await this.get(id);
			if (!today.undone) throw error;
			return today;
		}
		return this.get(id);
	}

	/** C-13: a fee invoice matched against the payouts of this one's month and provider counted its charges. */
	private async refuseFeeInvoiced(settlement: Settlement): Promise<void> {
		const rows = (await this.paymentMethods?.rows()) ?? [];
		const month = settlement.date.slice(0, 7);
		for (const invoice of await this.repo.feeInvoices(month)) {
			const row = rows.find((candidate) => candidate.id === invoice.methodRowId);
			if (invoice.status !== 'matched' || !row || !payoutOfProvider(settlement, rows, row)) continue;
			throw new BadRequestException(
				codedRefusal(
					'settlement_fee_invoice_matched',
					`Fee invoice ${invoice.number} of ${month} is matched against this payout's charges. Undo that match first.`,
					'id',
					{ number: invoice.number, month },
				),
			);
		}
	}

	/**
	 * One payout's transaction. When another import saved the same payout first, the database refuses this one whole;
	 * it is run again and then finds the payout held.
	 */
	private async onceOnly<T>(work: (context: TransactionContext) => Promise<T>): Promise<T> {
		try {
			return await this.tx.withTransaction(work);
		} catch (error) {
			if (error instanceof PayoutHeldError) return this.tx.withTransaction(work);
			throw error;
		}
	}

	/**
	 * Q10's list: a kind's payouts in the period, and gateway payments no payout has paid after 7 days, or has paid only
	 * in part (C-13), with what is still to come.
	 */
	async list(query: SettlementListQuery, now = new Date()): Promise<SettlementList> {
		const today = istDay(now);
		const methodRows = (await this.paymentMethods?.rows()) ?? [];
		const machineIds = query.locationId ? machinesEverAt(methodRows, query.locationId) : [];
		const [page, received] = await Promise.all([
			this.repo.list(query, machineIds),
			this.payments.listGatewayReceived(
				addDays(today, -UNSETTLED_LOOKBACK_DAYS),
				addDays(today, -UNSETTLED_AFTER_DAYS),
			),
		]);
		const waiting = stillWaiting(received, await this.repo.paidOutOf(received.map((p) => p.id)));
		const names = new Map((await this.locations.list()).map((l) => [l.id, l.name]));
		return {
			...page,
			items: page.items.map((item) => ({
				...item,
				stores: payoutStores(methodRows, item, names),
				machines: payoutMachines(methodRows, item),
			})),
			unsettled: waiting.map(({ payment: p, leftPaise, paidPaise }) => ({
				paymentId: p.id,
				orderId: p.orderId,
				gateway: p.gateway?.id ?? 'gateway',
				reference: p.gateway?.reference ?? p.reference,
				receivedOn: p.receivedOn as string,
				amountINR: leftPaise / 100,
				paidINR: paidPaise / 100,
			})),
		};
	}

	async get(id: string): Promise<Settlement> {
		const settlement = await this.repo.get(id);
		if (!settlement) throw new NotFoundException(accountsRefusal('settlement_not_found'));
		return settlement;
	}
}

/** K8: the machines that were at a store at any time (now, or before a move), so its older payouts are found too. */
export function machinesEverAt(rows: readonly PaymentMethodNode[], locationId: string): string[] {
	return rows
		.filter(
			(row) =>
				row.usedAt?.locationIds.includes(locationId) ||
				(row.placesBefore ?? []).some((before) => before.usedAt?.locationIds.includes(locationId)),
		)
		.map((row) => row.id);
}

/** K8: a payout's stores by name: its own store, and those of its matched machines on the payout's day (Q-e). */
export function payoutStores(
	rows: readonly PaymentMethodNode[],
	payout: Pick<Settlement, 'date' | 'locationId' | 'rows'>,
	names: ReadonlyMap<string, string>,
): string[] {
	const ids = new Set<string>(payout.locationId ? [payout.locationId] : []);
	for (const row of payout.rows)
		if (row.instrumentId)
			for (const id of usedAtOf(rows, row.instrumentId, payout.date)?.locationIds ?? []) ids.add(id);
	return [...ids].map((id) => names.get(id) ?? id);
}

/** K8: a payout's matched machines by name, with how many of its rows each took ("Plutus 1 (2)"). */
export function payoutMachines(rows: readonly PaymentMethodNode[], payout: Pick<Settlement, 'rows'>): string[] {
	const counts = new Map<string, number>();
	for (const row of payout.rows)
		if (row.instrumentId) counts.set(row.instrumentId, (counts.get(row.instrumentId) ?? 0) + 1);
	return [...counts].map(([id, n]) => `${rows.find((row) => row.id === id)?.name.en ?? id} (${n})`);
}
