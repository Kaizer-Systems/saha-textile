import { randomUUID } from 'node:crypto';

import {
	BadRequestException,
	ConflictException,
	Inject,
	Injectable,
	NotFoundException,
	type OnModuleInit,
} from '@nestjs/common';
import {
	LedgerEntry,
	PartyOpening,
	PaymentVoucher,
	type BroughtInBalance,
	type Business,
	type JournalVoucher,
	type PartyOpeningPayWrite,
	type PartyOpenings,
	type PartyOpeningUndoWrite,
	type PartyOpeningWrite,
} from '@saha-textile/contracts';
import {
	accountTurn,
	booksEve,
	broughtInBalances,
	defaultStockLocation,
	financialYearOfDay,
	openingLeft,
	OpeningEnteredError,
	openingsClosed,
	openingUsed,
	partyOpeningPosting,
	roundMoney,
	supplierPaymentPosting,
	VOUCHER_TITLES,
	yearStanding,
	type AuditLogRepository,
	type BooksImportRepository,
	type CashRepository,
	type CompanyRepository,
	type LedgerRepository,
	type LocationRepository,
	type PartyOpeningRepository,
	type PaymentVoucherRepository,
	type SupplierRepository,
	type TransactionContext,
	type TransactionManagerPort,
	type YearCloseRepository,
} from '@saha-textile/core-domain';

import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { CashPayments, overLimitFacts } from '../cash/cash-payments';
import { yearStartMonthOf } from '../common/company-year';
import { checkDay, type DayChecks } from '../date-rules/check-day';
import { DateRulesService } from '../date-rules/date-rules.service';
import { billPaidFacts, openingFacts } from '../date-rules/records-books';
import { ADVANCES_TO_SUPPLIERS } from '../expense-bills/supplier-prepayments';
import {
	AUDIT_LOG_REPOSITORY,
	BOOKS_IMPORT_REPOSITORY,
	CASH_REPOSITORY,
	COMPANY_REPOSITORY,
	LEDGER_REPOSITORY,
	LOCATION_REPOSITORY,
	PARTY_OPENING_REPOSITORY,
	PAYMENT_VOUCHER_REPOSITORY,
	SUPPLIER_REPOSITORY,
	TRANSACTION_MANAGER,
	YEAR_CLOSE_REPOSITORY,
} from '../infra/tokens';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { BooksPostingService } from '../ledger/books-posting';
import { EditLogService } from '../ledger/edit-log';
import { LedgerService } from '../ledger/ledger.service';
import { AccountMoneyService } from './account-money.service';
import { BusinessesService, entryMoment } from '../orders-setup/businesses.service';
import { DocumentNumbersService } from '../orders-setup/document-numbers.service';
import { auditOrdersChange } from '../orders-setup/orders-audit';
import { BillRegister } from '../purchasing/bill-register';
import { SupplierAdvances } from '../purchasing/supplier-advances';
import { OpeningBills } from './opening-bills';

const refuse = (code: string, params?: Record<string, string | number>) =>
	new BadRequestException(accountsRefusal(code, params));
const stopped = (code: string, params?: Record<string, string | number>) =>
	new ConflictException(accountsRefusal(code, params));

/** The ledger an opening balance is balanced against, made at first use on books set up before it. */
const OPENING_DIFFERENCE = ['opening_balance_difference', 'Opening balance difference', 'suspense_account'] as const;
/** The key an opening balance is posted under: it enters the books once. */
const openingKey = (id: string): string => `partyOpening:${id}`;
/** The turn of everything that breaks up a balance an import brought in, or takes that import back. */
const BROUGHT_IN_TURN = 'broughtInBalances';

/** Where the books stand, for whatever is entered before them. */
interface BooksAtStart {
	booksStartOn: string | null;
	closed: ReturnType<typeof openingsClosed>;
}

/**
 * The opening balances of customers and suppliers, bill by bill, either way round (owner, 25 Dec 2026: "No screen lets
 * you enter a customer's or supplier's opening balance"). They follow the way every other opening figure enters the
 * books: one entry on the day before they start, against Opening balance difference.
 *
 * - A balance an import already brought in stands in Customers or Suppliers as one lump. Its bills are entered against
 *   that lump and post nothing: they only say what it is made of, never more than it comes to.
 * - A supplier's bill is owed like any other (`SupplierDues`), paid with a payment voucher, set off, or settled from an
 *   advance. A customer's is a row on their account with its due day, settled by receipts and set-offs.
 * - Entered and undone only until the first year of the books is closed; undone only while nothing was settled on it.
 */
@Injectable()
export class PartyOpeningsService implements OnModuleInit {
	constructor(
		@Inject(PARTY_OPENING_REPOSITORY) private readonly store: PartyOpeningRepository,
		private readonly bills: OpeningBills,
		private readonly businesses: BusinessesService,
		private readonly advances: SupplierAdvances,
		private readonly accountMoney: AccountMoneyService,
		private readonly ledger: LedgerService,
		private readonly posting: BooksPostingService,
		private readonly numbers: DocumentNumbersService,
		private readonly register: BillRegister,
		private readonly cash: CashPayments,
		private readonly log: EditLogService,
		@Inject(LEDGER_REPOSITORY) private readonly accounts: Pick<LedgerRepository, 'append'>,
		@Inject(PAYMENT_VOUCHER_REPOSITORY) private readonly vouchers: Pick<PaymentVoucherRepository, 'insert'>,
		@Inject(SUPPLIER_REPOSITORY) private readonly suppliers: Pick<SupplierRepository, 'claimPrepayments'>,
		@Inject(COMPANY_REPOSITORY) private readonly company: Pick<CompanyRepository, 'getProfile'>,
		@Inject(YEAR_CLOSE_REPOSITORY) private readonly years: Pick<YearCloseRepository, 'list'>,
		@Inject(BOOKS_IMPORT_REPOSITORY) private readonly imports: Pick<BooksImportRepository, 'list'>,
		@Inject(LOCATION_REPOSITORY) private readonly locations: Pick<LocationRepository, 'list'>,
		@Inject(CASH_REPOSITORY) private readonly turns: Pick<CashRepository, 'takeTurns'>,
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort,
		@Inject(AUDIT_LOG_REPOSITORY) private readonly audit: AuditLogRepository,
		/** The date rules: a payment is never dated after today, nor before the books. */
		@Inject(DateRulesService) private readonly dates: DayChecks | null = null,
	) {}

	onModuleInit(): void {
		this.ledger.onPosted((voucher, context) => this.keepImport(voucher, context));
	}

	/** An import can't be taken back while bills entered since say what its balances are made of. */
	private async keepImport(voucher: JournalVoucher, context: TransactionContext): Promise<void> {
		if (!voucher.reversalOfId || voucher.source?.type !== 'import') return;
		await this.turns.takeTurns([BROUGHT_IN_TURN], null, context);
		const resting = (await this.store.fromImports(context)).filter(
			(opening) => opening.broughtIn?.voucherId === voucher.reversalOfId,
		);
		if (resting.length)
			throw stopped('import_has_openings', {
				count: resting.length,
				party: (resting[0] as PartyOpening).partyName,
			});
	}

	private async booksAtStart(context?: TransactionContext): Promise<BooksAtStart> {
		const profile = await this.company.getProfile();
		const booksStartOn = profile?.booksStartOn ?? null;
		const first = booksStartOn ? financialYearOfDay(booksStartOn, yearStartMonthOf(profile)).label : null;
		const record = (await this.years.list(context)).find((year) => year.year === first);
		return {
			booksStartOn,
			closed: openingsClosed({ booksStartOn, firstYearClosed: yearStanding(record) !== 'open' }),
		};
	}

	/**
	 * The day the books start, or the refusal of anything entered or undone before them. Asked before the work, so the
	 * person hears at once, and again in the step that saves it: closing the first year takes the turn of the month the
	 * entry stands in (`savedUnlessPosted`), so of the two one is whole first.
	 */
	private async startOf(context?: TransactionContext): Promise<string> {
		const { booksStartOn, closed } = await this.booksAtStart(context);
		if (closed) throw stopped(closed);
		return booksStartOn as string;
	}

	/** Every party's balance the standing imports brought in, with what still has no bill entered. */
	private async broughtIn(): Promise<BroughtInBalance[]> {
		const standing = (await this.imports.list()).filter((entry) => !entry.undoneAt);
		if (!standing.length) return [];
		const entries: JournalVoucher[] = [];
		for (const { voucherId } of standing) entries.push(await this.ledger.voucher(voucherId));
		return broughtInBalances(entries, (await this.ledger.chart()).ledgers, await this.store.fromImports());
	}

	async list(businessId: string): Promise<PartyOpenings> {
		await this.businesses.get(businessId);
		return {
			items: await this.store.forBusiness(businessId),
			...(await this.booksAtStart()),
			broughtIn: (await this.broughtIn()).filter((line) => line.leftINR > 0),
		};
	}

	/** What must hold for the party and the day, whatever else is true. */
	private check(business: Business, write: PartyOpeningWrite, booksStartOn: string): void {
		if (write.side === 'payable' && !business.roles.supplier) throw refuse('opening_not_a_supplier');
		if (write.side === 'receivable' && !business.roles.customer) throw refuse('opening_not_a_customer');
		// A bill from abroad is settled in its own currency, with the exchange difference and Forms 15CA and 15CB.
		if (write.side === 'payable' && business.abroad) throw refuse('opening_supplier_abroad');
		if (write.date >= booksStartOn) throw refuse('opening_in_these_books', { booksStartOn });
	}

	/** The line of an import it is part of; refused when it is another kind of balance or holds less. */
	private async lineOf(write: PartyOpeningWrite): Promise<BroughtInBalance | null> {
		const picked = write.broughtIn;
		if (!picked) return null;
		const line = (await this.broughtIn()).find(
			(each) => each.voucherId === picked.voucherId && each.line === picked.line,
		);
		if (!line || line.side !== write.side || line.kind !== write.kind) throw refuse('opening_line_unknown');
		if (write.amountINR > line.leftINR) throw refuse('opening_over_line', { leftINR: line.leftINR });
		return line;
	}

	/** Enters one bill or advance that stood when the books started. The same press sent again answers the first one. */
	async add(
		businessId: string,
		write: PartyOpeningWrite,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<PartyOpening> {
		const business = await this.businesses.get(businessId);
		const startsOn = await this.startOf();
		this.check(business, write, startsOn);
		// A supplier's bill is a paper kept as long as the law says; money paid ahead and our own old invoice are of any day.
		const supplierBill = write.side === 'payable' && write.kind === 'bill';
		await checkDay(
			this.dates,
			supplierBill ? 'partyOpening.billDate' : 'partyOpening.date',
			write.date,
			principal,
			{
				record: openingFacts(startsOn),
				now,
			},
		);
		if (write.kind === 'bill' && write.dueOn)
			await checkDay(this.dates, 'partyOpening.dueOn', write.dueOn, principal, {
				record: billPaidFacts({ billDate: write.date }),
				now,
				path: 'dueOn',
			});
		const id = `open_${write.requestKey}`;
		const by = principal?.userId ?? null;
		const at = now.toISOString();
		const advance = write.side === 'payable' && write.kind === 'advance';
		const advancesId = advance ? await this.ledger.ensureRoleLedger(...ADVANCES_TO_SUPPLIERS, by) : null;
		if (!write.broughtIn) await this.ledger.ensureRoleLedger(...OPENING_DIFFERENCE, by);
		const home = defaultStockLocation(await this.locations.list());
		const holder = { kind: 'partyOpening' as const, id };
		// A supplier's bill is in the books once, whichever screen took it.
		const keys =
			write.side === 'payable' && write.kind === 'bill'
				? await this.register.paperKeys({
						paper: 'bill',
						supplierId: businessId,
						supplierGstin: business.gstin,
						number: write.number,
						date: write.date,
					})
				: [];
		await this.register.refuseIfSeen(keys, holder);
		const { opening, made } = await this.register
			.guarded(holder, () =>
				this.transactions.withTransaction(async (context) => {
					await this.turns.takeTurns([BROUGHT_IN_TURN, accountTurn(businessId)], null, context);
					const earlier = await this.store.get(id, context);
					if (earlier) return { opening: earlier, made: false };
					const booksStartOn = await this.startOf(context);
					this.check(business, write, booksStartOn);
					const bookedOn = booksEve(booksStartOn);
					const line = await this.lineOf(write);
					const locationId = line?.locationId ?? home;
					if (!locationId) throw stopped('books_need_a_location');
					const lines = partyOpeningPosting(write, !!line, advancesId);
					const posted = lines.length
						? await this.ledger.post(
								{
									kind: 'opening',
									date: bookedOn,
									narration: `Opening balance · ${business.legalName} · ${write.number}`,
									lines: lines.map((each) => ({
										...each,
										locationId,
										narration: business.legalName,
									})),
									// Named by the business, whose page holds the opening balance and its undo.
									source: { type: 'partyOpening', id: businessId, number: write.number },
									idempotencyKey: openingKey(id),
									mayPostWhenClosed: !!principal?.permissions.includes('accounts.lock'),
									late: 'never',
								},
								context,
								by,
							)
						: null;
					const { requestKey: _key, ...typed } = write;
					const kept = PartyOpening.parse({
						...typed,
						id,
						businessId,
						// Copied value: the name of the day it was entered, kept as issued on purpose.
						partyName: business.legalName,
						dueOn: write.kind === 'bill' ? write.dueOn : null,
						bookedOn,
						locationId,
						journalVoucherId: posted?.id ?? null,
						createdAt: at,
						createdBy: by,
						updatedAt: at,
						version: 0,
					});
					await this.store.insert(kept, context);
					if (keys.length)
						await this.register.hold(
							{ ...holder, parentId: businessId, number: write.number, paperNumber: write.number },
							keys,
							context,
							now,
						);
					if (kept.side === 'receivable') await this.accounts.append(this.accountRow(kept, by), context);
					await auditOrdersChange(
						this.audit,
						by,
						'business.opening',
						'business',
						businessId,
						{ side: write.side, kind: write.kind, number: write.number, amountINR: write.amountINR },
						context,
					);
					return { opening: kept, made: true };
				}),
			)
			.catch((error: unknown) => {
				if (error instanceof OpeningEnteredError)
					throw stopped('opening_already_entered', { number: write.number });
				throw error;
			});
		if (!made) {
			const same =
				opening.businessId === businessId &&
				opening.side === write.side &&
				opening.kind === write.kind &&
				opening.number === write.number &&
				opening.date === write.date &&
				opening.amountINR === write.amountINR;
			if (!same) throw stopped('opening_already_entered', { number: opening.number });
		}
		return opening;
	}

	/** The row on a customer's account: owed on a bill, theirs on an advance, standing from the day before the books. */
	private accountRow(opening: PartyOpening, by: string | null): LedgerEntry {
		return LedgerEntry.parse({
			id: `led_${opening.id}`,
			businessId: opening.businessId,
			side: 'receivable',
			kind: 'openingBalance',
			amountINR: opening.kind === 'bill' ? opening.amountINR : -opening.amountINR,
			documentType: 'opening',
			documentId: opening.id,
			documentNumber: opening.number,
			dueOn: opening.dueOn,
			// Copied values: the paper's own day and the note, kept as entered on purpose.
			note: [opening.date, opening.note].filter(Boolean).join(' · '),
			at: entryMoment(opening.bookedOn),
			by: by ?? 'system',
		});
	}

	private async standing(businessId: string, id: string, context?: TransactionContext): Promise<PartyOpening> {
		const opening = await this.store.get(id, context);
		if (opening?.businessId !== businessId) throw new NotFoundException(accountsRefusal('opening_not_found'));
		return opening;
	}

	/** Why an opening balance is used and can't go: something was settled on the bill, or out of the advance. */
	private async usedRefusal(opening: PartyOpening): Promise<ConflictException | null> {
		if (opening.kind === 'bill') return openingUsed(opening) ? stopped('opening_settled') : null;
		const heldINR =
			opening.side === 'payable'
				? (await this.advances.of(opening.businessId)).heldINR
				: ((await this.accountMoney.usedOf(opening.businessId, opening.amountINR)) ?? opening.amountINR);
		return heldINR < opening.amountINR ? stopped('opening_advance_used', { leftINR: heldINR }) : null;
	}

	/** Takes one entered wrongly out again: its entry turned round on the same day, the account and the register too. */
	async undo(
		businessId: string,
		id: string,
		write: PartyOpeningUndoWrite,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<PartyOpening> {
		const found = await this.standing(businessId, id);
		if (found.status === 'undone') return found;
		await this.startOf();
		const by = principal?.userId ?? null;
		const at = now.toISOString();
		return this.transactions.withTransaction(async (context) => {
			await this.turns.takeTurns([BROUGHT_IN_TURN, accountTurn(businessId)], null, context);
			if (found.side === 'payable') await this.suppliers.claimPrepayments(businessId, context);
			const current = await this.standing(businessId, id, context);
			if (current.status === 'undone') return current;
			await this.startOf(context);
			const used = await this.usedRefusal(current);
			if (used) throw used;
			await this.ledger.undoByKeys(
				[openingKey(id)],
				{ on: current.bookedOn, reason: `Opening balance ${current.number} undone: ${write.reason}` },
				context,
				by,
				!!principal?.permissions.includes('accounts.lock'),
			);
			await this.register.release({ kind: 'partyOpening', id }, context);
			if (current.side === 'receivable') {
				const row = this.accountRow(current, by);
				await this.accounts.append(
					LedgerEntry.parse({
						...row,
						id: `${row.id}_undone`,
						kind: 'reversal',
						amountINR: -row.amountINR,
						dueOn: null,
						note: write.reason,
						reversalOf: row.id,
					}),
					context,
				);
			}
			const undone = { at, by, reason: write.reason };
			const saved = await this.store.save(
				{ ...current, status: 'undone', undone, updatedAt: at },
				current.version,
				context,
			);
			await auditOrdersChange(
				this.audit,
				by,
				'business.opening_undone',
				'business',
				businessId,
				{ side: saved.side, number: saved.number, amountINR: saved.amountINR, reason: write.reason },
				context,
			);
			return saved;
		});
	}

	/**
	 * Pays a supplier's opening bill, in part or in full, with a payment voucher (SP), as an expense bill is paid. TDS is
	 * not asked: it falls due when a bill is entered or paid, whichever is first, and this one was entered earlier.
	 */
	async pay(
		businessId: string,
		id: string,
		write: PartyOpeningPayWrite,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<{ opening: PartyOpening; voucher: PaymentVoucher }> {
		const opening = await this.standing(businessId, id);
		if (opening.side !== 'payable' || opening.kind !== 'bill' || opening.status !== 'standing')
			throw stopped('opening_not_payable');
		if (write.version !== opening.version) throw stopped('opening_changed');
		if (roundMoney(write.amountINR - openingLeft(opening)) > 0) throw refuse('overpayment');
		// Said first in its own words: what was paid before the books belongs to the earlier ones.
		const { booksStartOn } = await this.booksAtStart();
		if (booksStartOn && write.paidOn < booksStartOn) throw refuse('opening_paid_before_books', { booksStartOn });
		const stamp = await checkDay(this.dates, 'partyOpeningPayment.paidOn', write.paidOn, principal, { now });
		const from =
			write.mode === 'cash'
				? await this.cash.leaves(write.paidFromLedgerId, principal)
				: await this.bankOf(write.paidFromLedgerId);
		const by = principal?.userId ?? null;
		const at = now.toISOString();
		return this.transactions.withTransaction(async (context) => {
			// The voucher is a paper of its own, with their name and address of the moment it is made, whatever the bill was
			// entered with: read in this step, which a save of them meets.
			const business = await this.businesses.get(businessId, context);
			const payee = business.legalName;
			const cashOverLimit =
				write.mode === 'cash'
					? await this.cash.answerFor(
							{
								day: write.paidOn,
								to: { supplierId: businessId, name: payee, gstin: business.gstin },
								cashINR: write.amountINR,
								pick: write.cashOverLimit,
								by,
								at,
							},
							context,
						)
					: null;
			const voucherId = `pv_${randomUUID()}`;
			const issued = await this.numbers.issueMoney(
				{ money: 'supplierBill' },
				{
					date: write.paidOn,
					locationId: opening.locationId,
					holder: { kind: 'paymentVoucher', id: voucherId },
					by,
				},
				context,
			);
			const number = issued.number;
			const posted = await this.ledger.post(
				{
					date: write.paidOn,
					narration: `${VOUCHER_TITLES[issued.paper]} ${number} · ${payee} · ${opening.number}`,
					lines: supplierPaymentPosting(write.amountINR, from, 0).map((line) => ({
						...line,
						locationId: opening.locationId,
					})),
					source: { type: 'paymentVoucher', id: voucherId, number },
					idempotencyKey: `paymentVoucher:${voucherId}`,
					stamp,
					about: { party: payee },
					mayPostWhenClosed: !!principal?.permissions.includes('accounts.lock'),
					...(write.bookOn ? { late: { bookOn: write.bookOn } } : {}),
				},
				context,
				by,
			);
			const { line, city, pin } = business.registeredAddress;
			const voucher = PaymentVoucher.parse({
				id: voucherId,
				number,
				// Copied values: the paper, the registration and the payee are kept as issued on purpose.
				paper: issued.paper,
				gstRegistrationId: issued.gstRegistrationId,
				date: write.paidOn,
				supplierId: businessId,
				payeeName: payee,
				payeeAddress: [line, [city, pin].filter(Boolean).join(' ')].filter(Boolean).join(', '),
				against: { kind: 'openingBill', id, number: opening.number, detail: opening.note ?? '' },
				amountINR: write.amountINR,
				mode: write.mode,
				reference: write.reference,
				paidFromLedgerId: 'id' in from ? from.id : null,
				// Copied value: the ledger's name, kept as issued on purpose.
				paidFromName: 'id' in from ? await this.ledger.ledgerName(from.id, context) : null,
				reverseChargeTaxINR: null,
				supplierPaymentId: null,
				cashOverLimit,
				journalVoucherId: posted.id,
				locationId: opening.locationId,
				createdAt: at,
				createdBy: by,
			});
			await this.vouchers.insert(voucher, context);
			const paid = await this.bills.pay(voucher, at, context);
			await this.log.append(
				by,
				'paymentVoucher.issue',
				'paymentVoucher',
				voucher.id,
				[],
				{ number: voucher.number, against: opening.number, ...overLimitFacts(voucher.cashOverLimit) },
				context,
			);
			return { opening: paid, voucher };
		});
	}

	/** The bank it leaves: the one named, or the only one; refused when there is a choice to make, or no bank. */
	private async bankOf(named: string | null): Promise<{ id: string }> {
		const id = await this.posting.supplierBank(named);
		if (!id) throw refuse('payment_needs_a_bank_ledger');
		return { id };
	}
}
