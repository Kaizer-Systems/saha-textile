import {
	BadRequestException,
	Controller,
	ForbiddenException,
	Get,
	Header,
	Inject,
	Injectable,
	Logger,
	type OnModuleInit,
	Optional,
	Post,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
	type BooksCatchUp,
	type BooksCatchUpResult,
	type CatchUpKind,
	type JournalVoucher,
	type LedgerEntry,
	type Order,
	OrderListQuery,
	type PaymentMethod,
} from '@saha-textile/contracts';
import {
	accountTurn,
	istDay,
	owedAgainKey,
	receiptTakenBack,
	receiptWay,
	resolveRole,
	returnedOnOf,
	tdsDeductedPosting,
	type AdminOrderRepository,
	type BusinessRepository,
	type CashRepository,
	type LedgerRepository,
	type OrderPaymentRepository,
	type PurchaseEntryRepository,
	type PurchaseReturnRepository,
	type SupplierPaymentRepository,
	type TransactionContext,
	type TransactionManagerPort,
} from '@saha-textile/core-domain';

import { StartupTasks } from '../infra/cluster/startup-tasks';
import { Principal } from '../auth/ownership';
import { Audience, RequirePermissions, type AuthenticatedPrincipal } from '../auth/session.guard';
import {
	ADMIN_ORDER_REPOSITORY,
	BUSINESS_REPOSITORY,
	CASH_REPOSITORY,
	LEDGER_REPOSITORY,
	ORDER_PAYMENT_REPOSITORY,
	PURCHASE_ENTRY_REPOSITORY,
	PURCHASE_RETURN_REPOSITORY,
	SUPPLIER_PAYMENT_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { API_TAGS } from '../openapi-tags';
import { AccountsTemplatesService } from '../accounts-templates/accounts-templates.service';
import { accountsRefusal } from './accounts-refusal';
import {
	bounceChargeKey,
	bouncedMoneyKey,
	bouncedTdsKey,
	BooksPostingService,
	businessReceiptKey,
	CAME_IN,
	keptOutWriteOffKeys,
} from './books-posting';
import { LedgerService } from './ledger.service';
import { EveryPlaceOnly } from '../locations/place.decorator';

/** F-15 (P11): a business receipt whose voucher left out the TDS the customer deducted. */
interface MissingTdsLeg {
	businessId: string;
	documentId: string;
	number: string | null;
	businessName: string;
	/** The receipt voucher's day and location, which the leg takes. */
	date: string;
	locationId: string;
	tdsINR: number;
}

/** What the F-15 release step did: the receipts given their TDS leg, and those the books refused, with why. */
export interface ReceiptTdsLegsResult {
	posted: (string | null)[];
	held: { number: string | null; date: string; reason: string }[];
}

/** One document saved before the books took it: its voucher key, and how to post it on its own date. */
interface Waiting {
	kind: CatchUpKind;
	key: string;
	number: string | null;
	date: string;
	/** Answers an empty list when there was nothing left to post (another press had just posted it). */
	post: (context: TransactionContext, by: string | null) => Promise<unknown>;
}

/** Ways of paying that move money (on account and set off post nothing). */
const MOVES_MONEY: ReadonlySet<PaymentMethod> = new Set([
	'gateway',
	'upi',
	'bankTransfer',
	'cashOnDelivery',
	'cash',
	'card',
]);
const PAGE = 100;
/** The key of a receipt's TDS leg booked apart from it (F-15). */
const tdsLegKey = (receiptId: string): string => `${businessReceiptKey(receiptId)}:tds`;
/** A posting that found nothing left to post answers an empty list (`Waiting.post`). */
const nothingPosted = (posted: unknown): boolean => Array.isArray(posted) && !posted.length;

const none = (): BooksCatchUpResult['posted'] => ({
	receipts: 0,
	purchaseEntries: 0,
	supplierPayments: 0,
	purchaseReturns: 0,
	returnRefunds: 0,
	businessReceipts: 0,
	takenBackReceipts: 0,
	bouncedReceipts: 0,
});

/**
 * "Post them" (Postings and Convert brief AP3, AP-D3): receipts, purchase entries, supplier payments, debit notes,
 * their refunds and business receipts saved before the books took them, each posted on its own date, once (the
 * voucher key makes a second press post nothing new). A document the books can't take, such as one in a locked month,
 * is skipped and listed with why; nothing is unlocked. Super admin only.
 *
 * A business's receipt taken back before the books took it is never posted: its money came and went, or never came. What
 * a bounced one leaves on the customer is: the TDS they deducted, and the bank's charge passed on (`bouncedReceipts`);
 * and, when the cheque is in the opening balances and was returned since, its money going back out.
 *
 * It also puts right the payments taken back after their order's invoice before 26 Dec 2026, whose debt was left on
 * Customer advances: each is owed again on Customers (`BooksPostingService.owedAgain`), once the documents are posted, as
 * a payment not posted yet may be what the advance is short of.
 */
@Injectable()
export class BooksCatchUpService implements OnModuleInit {
	private readonly logger = new Logger(BooksCatchUpService.name);

	constructor(
		private readonly ledger: LedgerService,
		private readonly books: BooksPostingService,
		@Inject(ADMIN_ORDER_REPOSITORY) private readonly orders: Pick<AdminOrderRepository, 'list'>,
		@Inject(ORDER_PAYMENT_REPOSITORY)
		private readonly payments: Pick<OrderPaymentRepository, 'listByOrder' | 'findById' | 'claimForPayout'>,
		@Inject(PURCHASE_ENTRY_REPOSITORY) private readonly entries: Pick<PurchaseEntryRepository, 'list'>,
		@Inject(SUPPLIER_PAYMENT_REPOSITORY)
		private readonly supplierPayments: Pick<SupplierPaymentRepository, 'forEntry'>,
		@Inject(PURCHASE_RETURN_REPOSITORY) private readonly returns: Pick<PurchaseReturnRepository, 'forEntry'>,
		@Inject(BUSINESS_REPOSITORY) private readonly businesses: Pick<BusinessRepository, 'list'>,
		@Inject(LEDGER_REPOSITORY) private readonly accounts: Pick<LedgerRepository, 'list' | 'forDocument'>,
		@Inject(TRANSACTION_MANAGER) private readonly tx: TransactionManagerPort,
		private readonly templates: AccountsTemplatesService,
		@Inject(CASH_REPOSITORY) private readonly turns: Pick<CashRepository, 'takeTurns'>,
		@Optional() @Inject(StartupTasks) private readonly startup: StartupTasks | null = null,
	) {}

	/** F-15 runs at every start in every copy: each leg is keyed, so a second copy posts nothing (safeTwice keyed). */
	onModuleInit(): void {
		this.startup?.register({
			name: 'ledger-receipt-tds-legs',
			safeTwice: 'keyed',
			run: () => this.postMissingTdsLegsAtStart(),
		});
	}

	/** Every row of a paged list. */
	private async all<T>(page: (n: number) => Promise<{ items: T[]; total: number }>): Promise<T[]> {
		const rows: T[] = [];
		for (let n = 1; ; n += 1) {
			const { items, total } = await page(n);
			rows.push(...items);
			if (!items.length || rows.length >= total) return rows;
		}
	}

	private everyOrder() {
		return this.all(async (page) => {
			const { orders, total } = await this.orders.list(OrderListQuery.parse({ page, pageSize: PAGE }));
			return { items: orders, total };
		});
	}

	/** The payments taken back whose debt still sits on Customer advances, each with its entry on Customers to post. */
	private async takenBack(): Promise<Waiting[]> {
		const waiting: Waiting[] = [];
		for (const order of await this.everyOrder())
			for (const { payment, on } of await this.books.leftOnAdvances(order.id))
				waiting.push({
					kind: 'takenBackReceipts',
					key: owedAgainKey(payment.id, 1),
					number: payment.receiptNumber ?? order.orderNumber,
					date: on,
					post: (context, by) => this.books.owedAgain(payment, order.orderNumber, on, context, by),
				});
		return waiting;
	}

	private async receipts(): Promise<Waiting[]> {
		const waiting: Waiting[] = [];
		for (const order of await this.everyOrder())
			for (const payment of await this.payments.listByOrder(order.id))
				if (CAME_IN.has(payment.state) && MOVES_MONEY.has(payment.method))
					waiting.push({
						kind: 'receipts',
						key: `receipt:${payment.id}`,
						number: payment.receiptNumber ?? order.orderNumber,
						date: payment.receivedOn ?? istDay(payment.recordedAt),
						post: (context, by) => this.paymentInTurn(payment.id, order, context, by),
					});
		return waiting;
	}

	/**
	 * Posts an order's payment in that payment's own turn: a write on its record, which the undo that voids it makes too.
	 * Of the two at once the second starts again and reads what the first one did. Nothing when another press posted it
	 * since it was counted, or when it was taken back.
	 */
	private async paymentInTurn(
		paymentId: string,
		order: Order,
		context: TransactionContext,
		by: string | null,
	): Promise<unknown> {
		await this.payments.claimForPayout([paymentId], context);
		if (await this.ledger.voucherByKey(`receipt:${paymentId}`, context)) return [];
		const current = await this.payments.findById(paymentId);
		if (!current || !CAME_IN.has(current.state)) return [];
		return this.books.paymentReceived(current, order, context, by, { keepCustomerPayment: false });
	}

	private async purchases(): Promise<Waiting[]> {
		const today = istDay(new Date());
		const entries = await this.all((page) => this.entries.list({ filter: 'all', page, pageSize: PAGE, today }));
		const waiting: Waiting[] = [];
		// A voided entry and its stock net to nothing; its payments were reversed before it could be voided.
		for (const entry of entries.filter((row) => row.status === 'posted')) {
			waiting.push({
				kind: 'purchaseEntries',
				key: `purchaseEntry:${entry.id}`,
				number: entry.number,
				date: istDay(entry.postedAt ?? entry.updatedAt),
				post: (context, by) => this.books.purchaseEntryPosted(entry, context, by),
			});
			for (const payment of await this.supplierPayments.forEntry(entry.id))
				if (!payment.reversedAt)
					waiting.push({
						kind: 'supplierPayments',
						key: `supplierPayment:${payment.id}`,
						number: entry.number,
						date: payment.paidOn,
						post: (context, by) => this.books.supplierPaid(payment, entry, context, by),
					});
			for (const doc of await this.returns.forEntry(entry.id)) {
				const written = doc.writeOff;
				if (written)
					waiting.push({
						kind: 'purchaseReturns',
						key: keptOutWriteOffKeys(doc.id, written.id)[0],
						number: doc.number ?? entry.number,
						date: written.on,
						post: (context, by) =>
							this.books.keptOutWrittenOff(
								{ ...doc, writeOff: written },
								entry.itcClaimable,
								context,
								by,
							),
					});
				// B7-ED5: a cancelled return's entry, if it was ever posted, is reversed with it; never posted late.
				if (doc.status === 'draft' || doc.status === 'cancelled') continue;
				waiting.push({
					kind: 'purchaseReturns',
					key: `purchaseReturn:${doc.id}`,
					number: doc.number,
					date: istDay(doc.sentAt ?? doc.updatedAt),
					post: (context, by) => this.books.purchaseReturnSent(doc, entry.itcClaimable, context, by),
				});
				for (const settlement of doc.settlements.filter((row) => row.how === 'refund'))
					waiting.push({
						kind: 'returnRefunds',
						key: `purchaseReturn:${doc.id}:refund:${settlement.id}`,
						number: doc.number,
						date: settlement.date,
						post: (context, by) => this.books.purchaseReturnSettled(doc, settlement, context, by),
					});
			}
		}
		return waiting;
	}

	/**
	 * Posts an entry of a business's receipt in its account's turn, which a bounce, an undo and another press take first
	 * too: nothing when that entry was posted since, or when the receipt's rows as they now stand leave none to post.
	 */
	private async inAccountTurn(
		receipt: { businessId: string; documentId: string },
		key: string,
		context: TransactionContext,
		post: (rows: LedgerEntry[]) => Promise<unknown>,
	): Promise<unknown> {
		await this.turns.takeTurns([accountTurn(receipt.businessId)], null, context);
		if (await this.ledger.voucherByKey(key, context)) return [];
		return post(await this.accounts.forDocument(receipt.documentId, context));
	}

	/**
	 * What a receipt that bounced before the books took it leaves to book, each part under the key its bounce posts it
	 * by. Its money only when it came before the books start and was returned since: the opening balances hold it, and it
	 * goes out of them on the return day; a cheque that came and went within the books leaves none. The TDS stands on the receipt's own day: there a receipt that was in the books put it, and the bounce took it
	 * out and in again on one day. The charge takes the day its bounce gave it.
	 */
	private async leftByBounce(receipt: LedgerEntry, rows: readonly LedgerEntry[]): Promise<Waiting[]> {
		const { documentId, documentNumber: number } = receipt;
		const ref = { id: documentId, number };
		const waiting: Waiting[] = [];
		const date = istDay(receipt.at);
		const inBooks = await this.ledger.voucherByKey(businessReceiptKey(documentId));
		const returnedOn = returnedOnOf(rows);
		if (
			!inBooks &&
			returnedOn &&
			(await this.ledger.beforeBooks(date)) &&
			!(await this.ledger.beforeBooks(returnedOn))
		) {
			const key = bouncedMoneyKey(documentId);
			const money = { amountINR: -receipt.amountINR, returnedOn, way: receiptWay(receipt) };
			waiting.push({
				kind: 'bouncedReceipts',
				key,
				number,
				date: returnedOn,
				post: (context, by) =>
					this.inAccountTurn(receipt, key, context, () =>
						this.books.bouncedOpening(ref, money, { date: returnedOn }, context, by),
					),
			});
		}
		const tds = rows.find((row) => row.kind === 'tdsDeducted');
		// A receipt that was in the books had its TDS booked by its bounce, or apart (`<key>:tds`).
		if (tds && !inBooks) {
			const key = bouncedTdsKey(documentId);
			waiting.push({
				kind: 'bouncedReceipts',
				key,
				number,
				date,
				post: (context, by) =>
					this.inAccountTurn(receipt, key, context, () =>
						this.books.bouncedTds(ref, -tds.amountINR, { date }, context, by),
					),
			});
		}
		const charged = rows.find((row) => row.kind === 'bounceCharge');
		if (charged) {
			const key = bounceChargeKey(documentId);
			const { amountINR, charge } = charged;
			waiting.push({
				kind: 'bouncedReceipts',
				key,
				number,
				date: charge?.postOn ?? istDay(charged.at),
				post: (context, by) => {
					if (!charge) throw new Error('bounce_charge_ledger_unknown');
					return this.inAccountTurn(receipt, key, context, () =>
						this.books.bounceCharge(ref, { amountINR, ...charge }, { date: charge.postOn }, context, by),
					);
				},
			});
		}
		return waiting;
	}

	private async businessReceipts(): Promise<Waiting[]> {
		const businesses = await this.all((page) => this.businesses.list({ role: 'all', page, pageSize: PAGE }));
		const waiting: Waiting[] = [];
		for (const business of businesses) {
			const rows = await this.all(async (page) => {
				const { rows, total } = await this.accounts.list(business.id, 'receivable', { page, pageSize: PAGE });
				return { items: rows, total };
			});
			// A payment on one order is posted as that payment (`receipts()`), never again from its row on the account.
			for (const row of rows.filter((entry) => entry.kind === 'receipt' && entry.documentType === 'receipt')) {
				const own = rows.filter((entry) => entry.documentId === row.documentId);
				const back = receiptTakenBack(own);
				if (back === 'bounced') waiting.push(...(await this.leftByBounce(row, own)));
				if (back) continue;
				const way = receiptWay(row);
				const receivedOn = istDay(row.at);
				// F-15: the TDS the customer deducted posts with its receipt, to TDS receivable (its row holds the section).
				const tds = own.find((entry) => entry.kind === 'tdsDeducted');
				const tdsDeducted = tds ? { amountINR: -tds.amountINR, section: String(tds.note) } : null;
				const key = businessReceiptKey(row.documentId);
				waiting.push({
					kind: 'businessReceipts',
					key,
					number: row.documentNumber,
					date: receivedOn,
					post: (context, by) => {
						if (!way) throw new Error('receipt_method_unknown');
						return this.inAccountTurn(row, key, context, async (current) =>
							// Taken back since it was counted: nothing of it is posted, and a bounce booked what it leaves.
							receiptTakenBack(current)
								? []
								: this.books.businessReceipt(
										{
											id: row.documentId,
											number: row.documentNumber,
											businessName: business.legalName,
										},
										{ ...way, amountINR: -row.amountINR, receivedOn, tdsDeducted },
										context,
										by,
									),
						);
					},
				});
			}
		}
		return waiting;
	}

	/** Every document with no voucher yet, oldest first; on one day what came in first, for cash paid out of it. */
	private async waiting(): Promise<Waiting[]> {
		const found = [...(await this.receipts()), ...(await this.businessReceipts()), ...(await this.purchases())];
		const posted = await Promise.all(found.map((row) => this.ledger.voucherByKey(row.key)));
		return found.filter((_row, index) => !posted[index]).sort((a, b) => a.date.localeCompare(b.date));
	}

	private async superAdmin(principal: AuthenticatedPrincipal | undefined): Promise<void> {
		if (!(await this.ledger.isSuperAdmin(principal)))
			throw new ForbiddenException(accountsRefusal('catch_up_super_admin_only'));
		// Before the books are set up nothing posts; Post them runs once they are.
		if (!(await this.templates.booksSetUp())) throw new BadRequestException(accountsRefusal('books_not_set_up'));
	}

	async summary(principal: AuthenticatedPrincipal | undefined): Promise<BooksCatchUp> {
		await this.superAdmin(principal);
		const waiting = none();
		for (const row of [...(await this.waiting()), ...(await this.takenBack())]) waiting[row.kind] += 1;
		return { waiting };
	}

	/**
	 * F-15 release step (audit, 12 Dec 2026; review P11), run at every start: a business receipt "Post them" posted
	 * before the TDS leg was added (09ab5db93) took only the money off Debtors, so Debtors stayed over and TDS
	 * receivable short by the TDS the customer deducted, and the customer's account (since migration 0026) reads below
	 * Debtors. Each such receipt gets the missing leg as its own journal on the receipt voucher's day and location (TDS
	 * receivable debited, Debtors credited, `tdsDeductedPosting`), keyed `businessReceipt:<id>:tds` so a second run posts
	 * nothing; the receipt's voucher is never edited. The books' own checks decide: a leg whose month is locked,
	 * closed or filed goes on the first open day, and its narration keeps the true day (`late: 'automatic'`). One from
	 * before the books start, or with no open month to go to, is not posted but listed in the log with why, at every
	 * start, until a person puts it right. Every leg posted is in the audit trail as a voucher posted by the system.
	 * A receipt taken back as entered wrongly gets none: its TDS went back with it. One that bounced does: its TDS stands.
	 */
	async postMissingTdsLegsAtStart(): Promise<void> {
		try {
			const { posted, held } = await this.releaseReceiptTdsLegs();
			if (posted.length) this.logger.log(`F-15: the TDS leg posted for receipts ${posted.join(', ')}`);
			for (const row of held)
				this.logger.warn(
					`F-15: receipt ${row.number} of ${row.date} has no TDS leg in the books and was not posted: ${row.reason}`,
				);
		} catch (error) {
			this.logger.error(`F-15: receipts' TDS legs not checked: ${(error as Error).message}`);
		}
	}

	/** F-15 (P11): the receipts whose voucher lacks the TDS leg get it; refused ones are listed, never forced. */
	async releaseReceiptTdsLegs(): Promise<ReceiptTdsLegsResult> {
		const result: ReceiptTdsLegsResult = { posted: [], held: [] };
		if (!(await this.templates.booksSetUp())) return result;
		for (const missing of await this.missingTdsLegs())
			try {
				const key = tdsLegKey(missing.documentId);
				const posted = await this.tx.withTransaction((context) =>
					this.inAccountTurn(missing, key, context, async (rows) =>
						receiptTakenBack(rows) === 'entered_wrongly'
							? []
							: this.ledger.post(
									{
										date: missing.date,
										narration: `TDS deducted by ${missing.businessName} on receipt ${missing.number}, left out of its voucher (audit F-15)`,
										lines: tdsDeductedPosting(
											missing.tdsINR,
											await this.ledger.ensureRoleLedger(
												'tds_receivable',
												'TDS receivable',
												'loans_and_advances',
												null,
											),
										).map((line) => ({ ...line, locationId: missing.locationId })),
										source: {
											type: 'businessReceipt',
											id: missing.documentId,
											number: missing.number,
										},
										idempotencyKey: key,
										// No person is waiting on this posting: when its month is shut it moves to the first open day by itself.
										late: 'automatic',
									},
									context,
									null,
								),
					),
				);
				if (!nothingPosted(posted)) result.posted.push(missing.number);
			} catch (error) {
				result.held.push({ number: missing.number, date: missing.date, reason: (error as Error).message });
			}
		return result;
	}

	/** Receipts with a TDS row on the business account whose posted voucher debits no TDS receivable, nor has its leg. */
	private async missingTdsLegs(): Promise<MissingTdsLeg[]> {
		const chart = await this.ledger.chart();
		let tdsLedger: string | null = null;
		try {
			tdsLedger = resolveRole(chart.ledgers, 'tds_receivable').id;
		} catch {
			// No TDS receivable yet: no voucher can hold the leg.
		}
		const missing: MissingTdsLeg[] = [];
		const businesses = await this.all((page) => this.businesses.list({ role: 'all', page, pageSize: PAGE }));
		for (const business of businesses) {
			const rows = await this.all(async (page) => {
				const { rows, total } = await this.accounts.list(business.id, 'receivable', { page, pageSize: PAGE });
				return { items: rows, total };
			});
			for (const tds of rows.filter((row) => row.kind === 'tdsDeducted')) {
				const own = rows.filter((row) => row.documentId === tds.documentId);
				if (receiptTakenBack(own) === 'entered_wrongly') continue;
				const voucher = await this.ledger.voucherByKey(businessReceiptKey(tds.documentId));
				if (!voucher || voucher.lines.some((line) => line.ledgerId === tdsLedger && line.debitPaise > 0))
					continue;
				if (await this.ledger.voucherByKey(tdsLegKey(tds.documentId))) continue;
				missing.push({
					businessId: business.id,
					documentId: tds.documentId,
					number: tds.documentNumber,
					businessName: business.legalName,
					date: voucher.date,
					// A posted voucher always has lines (the books refuse one without), all at the receipt's location.
					locationId: (voucher.lines[0] as JournalVoucher['lines'][number]).locationId,
					tdsINR: -tds.amountINR,
				});
			}
		}
		return missing;
	}

	async run(principal: AuthenticatedPrincipal | undefined): Promise<BooksCatchUpResult> {
		await this.superAdmin(principal);
		const by = principal?.userId ?? null;
		const result: BooksCatchUpResult = { posted: none(), skipped: [] };
		const postAll = async (rows: readonly Waiting[]) => {
			for (const row of rows)
				try {
					const posted = await this.tx.withTransaction((context) => row.post(context, by));
					if (!nothingPosted(posted)) result.posted[row.kind] += 1;
				} catch (error) {
					result.skipped.push({
						kind: row.kind,
						number: row.number,
						date: row.date,
						reason: (error as Error).message,
					});
				}
		};
		await postAll(await this.waiting());
		// Read once the documents are in: a payment posted just now may be what an advance was short of.
		await postAll(await this.takenBack());
		return result;
	}
}

@ApiTags(API_TAGS.accounts)
@Audience('admin')
@Controller('admin/accounts/catch-up')
export class BooksCatchUpController {
	constructor(private readonly catchUp: BooksCatchUpService) {}

	@EveryPlaceOnly('see')
	@Get()
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.lock')
	@ApiOperation({ operationId: 'booksCatchUp', summary: 'Documents saved before the books took them' })
	summary(@Principal() principal?: AuthenticatedPrincipal) {
		return this.catchUp.summary(principal);
	}

	@EveryPlaceOnly('act')
	@Post()
	@RequirePermissions('accounts.lock')
	@ApiOperation({ operationId: 'runBooksCatchUp', summary: 'Post them, each on its own date, once' })
	run(@Principal() principal?: AuthenticatedPrincipal) {
		return this.catchUp.run(principal);
	}
}
