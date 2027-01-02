import { randomUUID } from 'node:crypto';

import {
	BadRequestException,
	ConflictException,
	Inject,
	Injectable,
	NotFoundException,
	Optional,
} from '@nestjs/common';
import {
	type AccountGroup,
	BankAccountChoices,
	type BankAccount,
	type BankAccountList,
	type BankAccountRow,
	type BankAccountWrite,
	type BankChip,
	type BankTransferWrite,
	type IfscLookup,
	type JournalVoucher,
	type Location,
	type LocationBanksWrite,
	type MoneyLanding,
} from '@saha-textile/contracts';
import {
	bankGroupFor,
	bankInUse,
	bankTransferPosting,
	booksLocation,
	defaultStockLocation,
	ifscBank,
	maskedNumber,
	openingPosting,
	type BankRepository,
	type BankStatementRepository,
	type CashRepository,
	type GeneralLedgerRepository,
	type LocationRepository,
	type MoneyLandingRepository,
	type TransactionContext,
	type TransactionManagerPort,
	EVERY_PLACE,
} from '@saha-textile/core-domain';

import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { checkDay, type DayChecks } from '../date-rules/check-day';
import { DateRulesService } from '../date-rules/date-rules.service';
import { maturesFacts } from '../date-rules/records-books';
import { changedFields } from '../infra/settings-log';
import {
	BANK_REPOSITORY,
	BANK_STATEMENT_REPOSITORY,
	CASH_REPOSITORY,
	GENERAL_LEDGER_REPOSITORY,
	LOCATION_REPOSITORY,
	MONEY_LANDING_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { EditLogService } from '../ledger/edit-log';
import { LedgerService } from '../ledger/ledger.service';
import { ledgerOfItsOwn } from '../ledger/ledgers-named';
import { seenRows } from '../locations/location-reach.guard';
import { everyPage } from '../common/every-page';
import { addingOnce } from '../common/once/adding-once';

const refuse = (code: string) => new BadRequestException(accountsRefusal(code));

/** Which chip an account counts under (BA1). */
export function chipOf(kind: BankAccount['kind']): Exclude<BankChip, 'all'> {
	if (kind === 'cash_credit' || kind === 'overdraft' || kind === 'credit_card') return 'credit';
	return kind === 'fixed_deposit' ? 'deposits' : 'current';
}

/** What lands in a ledger, from Where money lands, by the setting's own key. */
const LANDS: readonly (keyof Omit<MoneyLanding, 'updatedAt' | 'updatedBy'>)[] = [
	'receivedByGateway',
	'receivedByUpi',
	'receivedByBank',
	'cashOnDelivery',
	'paidByBank',
	'paidInCash',
];

/**
 * Bank accounts (accounts brief BA1–BA3): each is a ledger under Bank accounts (a cash credit or overdraft under the
 * bank overdraft group) with the bank's details beside it, its opening balance posted on its day. The number shows
 * whole only to those who manage the accounts (`accounts.edit`).
 */
@Injectable()
export class BanksService {
	constructor(
		@Inject(BANK_REPOSITORY) private readonly repo: BankRepository,
		@Inject(GENERAL_LEDGER_REPOSITORY)
		private readonly books: Pick<GeneralLedgerRepository, 'balanceBefore' | 'ledgersIn' | 'ledgerInUse'>,
		@Inject(MONEY_LANDING_REPOSITORY) private readonly landing: Pick<MoneyLandingRepository, 'get'>,
		@Inject(TRANSACTION_MANAGER) private readonly tx: TransactionManagerPort,
		@Inject(LOCATION_REPOSITORY) private readonly locations: Pick<LocationRepository, 'list'>,
		private readonly ledger: LedgerService,
		@Inject(BANK_STATEMENT_REPOSITORY) private readonly statements: Pick<BankStatementRepository, 'summary'>,
		@Inject(EditLogService) private readonly log: Pick<EditLogService, 'append'>,
		/** Brief 26 B8: claims still to be paid from an account keep it from being switched off. */
		@Optional()
		@Inject(CASH_REPOSITORY)
		private readonly cash: Pick<CashRepository, 'listClaims'> | null = null,
		/** The date rules: a transfer and an opening balance are never dated after today. */
		@Inject(DateRulesService) private readonly dates: DayChecks | null = null,
	) {}

	private manages(principal: AuthenticatedPrincipal | undefined): boolean {
		return !!principal?.permissions.includes('accounts.edit');
	}

	private async row(
		account: BankAccount,
		whole: boolean,
		landing: MoneyLanding | null,
		lines: Record<string, { lastDate: string | null; toMatch: number }>,
		places: readonly Location[],
	): Promise<BankAccountRow> {
		const name = new Map(places.map((p) => [p.id, p.name]));
		return {
			...account,
			number: whole ? account.number : maskedNumber(account.number),
			numberShown: whole ? account.number : maskedNumber(account.number),
			balancePaise: await this.books.balanceBefore(account.ledgerId, '9999-12-31', EVERY_PLACE),
			lastStatementOn: lines[account.id]?.lastDate ?? null,
			toMatch: lines[account.id]?.toMatch ?? 0,
			lands: LANDS.filter((key) => landing?.[key] === account.ledgerId),
			usedAt: account.locationIds.map((id) => ({ id, name: name.get(id) ?? id })),
		};
	}

	async list(principal: AuthenticatedPrincipal | undefined): Promise<BankAccountList> {
		const whole = this.manages(principal);
		const [accounts, landing, lines, places] = await Promise.all([
			this.seen(principal),
			this.landing.get(),
			this.statements.summary(),
			this.locations.list(),
		]);
		const items: BankAccountRow[] = [];
		for (const account of accounts) items.push(await this.row(account, whole, landing, lines, places));
		const counts = { all: accounts.length, current: 0, credit: 0, deposits: 0 };
		for (const account of accounts) counts[chipOf(account.kind)] += 1;
		return { items, counts, manage: whole };
	}

	/**
	 * The accounts used at the locations the person may see; one linked to no location is the whole company's. Outside
	 * a request (no reach on the principal) every account.
	 */
	private async seen(principal: AuthenticatedPrincipal | undefined): Promise<BankAccount[]> {
		const every = await this.repo.list();
		return principal?.reach
			? seenRows(principal, every, (account) => [account.locationId, ...account.locationIds])
			: every;
	}

	/** The same accounts for a Settings page that only chooses one: names and locations, no number and no figure. */
	async choices(principal: AuthenticatedPrincipal | undefined): Promise<BankAccountChoices> {
		return BankAccountChoices.parse({ items: await this.seen(principal) });
	}

	async get(id: string, principal: AuthenticatedPrincipal | undefined): Promise<BankAccountRow> {
		const account = await this.repo.get(id);
		if (!account) throw new NotFoundException(accountsRefusal('bank_account_not_found'));
		return this.row(
			account,
			this.manages(principal),
			await this.landing.get(),
			await this.statements.summary(),
			await this.locations.list(),
		);
	}

	/** B6: every location named must exist; the account's own vouchers book at its first unless another is picked. */
	private async linked(write: BankAccountWrite): Promise<BankAccountWrite> {
		const known = new Set((await this.locations.list()).map((l) => l.id));
		if (write.locationIds.some((id) => !known.has(id))) throw refuse('location_unknown');
		return { ...write, locationIds: [...new Set(write.locationIds)], locationId: booksLocation(write) };
	}

	/** B8: why an account can't be switched off now; empty when it can. */
	async inUse(account: BankAccount): Promise<string[]> {
		const { cash } = this;
		const [landing, claims] = await Promise.all([
			this.landing.get(),
			cash
				? everyPage((page) =>
						cash.listClaims({
							from: '2020-01-01',
							to: '9999-12-31',
							chip: 'approved',
							search: '',
							locationIds: null,
							...page,
						}),
					)
				: [],
		]);
		return bankInUse({
			locations: account.locationIds.length,
			lands: LANDS.filter((key) => landing?.[key] === account.ledgerId).length,
			claims: claims.filter((c) => c.payBack === 'bank' && c.bankLedgerId === account.ledgerId).length,
		});
	}

	/** BA2: the bank the IFSC names, from the app's own list; anything else is typed. */
	ifsc(code: string): IfscLookup {
		return { ifsc: code.trim().toUpperCase(), bankName: ifscBank(code) };
	}

	private async groupFor(kind: BankAccount['kind']): Promise<AccountGroup> {
		const chart = await this.ledger.chart();
		const key = bankGroupFor(kind);
		const group = chart.groups.find((g) => g.systemKey === key);
		if (!group) throw refuse(`voucher_problem:role_not_mapped:${key}`);
		return group;
	}

	/** A loan falls due, and a deposit matures, on or after the day it was opened; a day already saved stands. */
	private async maturesAfter(
		write: Pick<BankAccountWrite, 'maturesOn' | 'openingOn'>,
		saved: string | null,
		principal: AuthenticatedPrincipal | undefined,
		now: Date,
	): Promise<void> {
		if (write.maturesOn)
			await checkDay(this.dates, 'bankAccount.maturesOn', write.maturesOn, principal, {
				record: maturesFacts(write.openingOn),
				saved,
				now,
			});
	}

	/** BA2 Save on a new account: its ledger, the account, and the opening balance on its day, in one step. */
	async add(
		write: BankAccountWrite,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<BankAccount> {
		if (write.openingINR && !write.openingOn) throw refuse('bank_opening_needs_date');
		if (write.openingOn) await checkDay(this.dates, 'bankAccount.openingOn', write.openingOn, principal, { now });
		await this.maturesAfter(write, null, principal, now);
		// An account with no opening balance, or one on a day inside the books, is added whatever year is closed.
		if (write.openingINR) await this.ledger.refuseOpeningOnceFinal(write.openingOn);
		write = await this.linked(write);
		const by = principal?.userId ?? null;
		const group = await this.groupFor(write.kind);
		// The opening posts at the account's location, else where the stock is kept by default.
		const locationId = write.locationId ?? defaultStockLocation(await this.locations.list());
		if (write.openingINR && !locationId) throw refuse('books_need_a_location');
		const at = now.toISOString();
		const adding = async (context: TransactionContext): Promise<BankAccount> => {
			const id = `bank_${randomUUID()}`;
			const taken = new Set((await this.repo.list(context)).map((account) => account.ledgerId));
			const own = { name: write.shortName, group, active: write.active };
			const ledger = await ledgerOfItsOwn(this.ledger, this.books, own, taken, by, context);
			const ledgerId = ledger.id;
			let openingVoucherId: string | null = null;
			const rows = openingPosting(write.openingINR);
			if (rows.length) {
				const voucher = await this.ledger.post(
					{
						kind: 'opening',
						// An opening needs its day (refused above without one).
						date: write.openingOn as string,
						narration: `Opening balance of ${write.shortName}`,
						lines: rows.map((row) => ({
							ledger: row.role === 'bank' ? { id: ledgerId } : { role: row.role },
							locationId: locationId as string,
							...(row.debitPaise ? { debitPaise: row.debitPaise } : {}),
							...(row.creditPaise ? { creditPaise: row.creditPaise } : {}),
						})),
						source: { type: 'bankAccount', id },
						idempotencyKey: `bankOpening:${id}`,
						mayPostWhenClosed: !!principal?.permissions.includes('accounts.lock'),
					},
					context,
					by,
					[ledger],
				);
				openingVoucherId = voucher.id;
			}
			const account: BankAccount = {
				...write,
				id,
				ledgerId,
				openingVoucherId,
				version: 0,
				createdAt: at,
				updatedAt: at,
				updatedBy: by,
			};
			await this.repo.insert(account, context);
			return account;
		};
		return addingOnce(this.tx, 'bankAccount', adding, ({ id }) => ({ id }));
	}

	/** One account as it is saved: the second answer to an account that was added. */
	async account(id: string): Promise<BankAccount> {
		const account = await this.repo.get(id);
		if (!account) throw new NotFoundException(accountsRefusal('bank_account_not_found'));
		return account;
	}

	/** BA2 Save on an account: its details, and its ledger's name and group; the opening balance stays as posted. */
	async edit(
		id: string,
		write: BankAccountWrite & { version: number },
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<BankAccount> {
		const current = await this.account(id);
		if (write.openingINR !== current.openingINR || write.openingOn !== current.openingOn)
			throw new ConflictException(accountsRefusal('bank_opening_is_posted'));
		await this.maturesAfter(write, current.maturesOn, principal, now);
		const { version: expected, ...fields } = write;
		const checked = await this.linked(fields);
		write = { ...checked, version: expected };
		if (current.active && !write.active) {
			const reasons = await this.inUse({ ...current, locationIds: write.locationIds });
			if (reasons.length)
				throw new ConflictException(accountsRefusal(`bank_account_in_use:${reasons.join(',')}`));
		}
		const by = principal?.userId ?? null;
		const { id: groupId } = await this.groupFor(write.kind);
		return this.tx.withTransaction(async (context) => {
			const { version, ...details } = write;
			const saved = await this.repo.save(
				{ ...current, ...details, updatedAt: now.toISOString(), updatedBy: by },
				version,
				context,
			);
			// Copied value: the ledger's name, group and whether it is active follow the account in the account's own step.
			await this.ledger.saveLedger(
				current.ledgerId,
				{ name: write.shortName, groupId, active: write.active, expectedUpdatedAt: null },
				by,
				context,
			);
			return saved;
		});
	}

	/**
	 * B7: the location form's "Bank accounts": the accounts ticked are used at the location, those unticked no longer.
	 * Only the ticks the person changed are sent, and the accounts are read in the step, so an account somebody else
	 * added to the location or took off it meanwhile stays as they left it. Each account turned has its line in the edit
	 * log, in the same step.
	 */
	async linkLocation(
		locationId: string,
		{ ticked, unticked }: LocationBanksWrite,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<BankAccount[]> {
		if (!(await this.locations.list()).some((l) => l.id === locationId)) throw refuse('location_unknown');
		const by = principal?.userId ?? null;
		return this.tx.withTransaction(async (context) => {
			const accounts = await this.repo.list(context);
			if ([...ticked, ...unticked].some((id) => !accounts.some((a) => a.id === id)))
				throw refuse('bank_account_not_found');
			const saved: BankAccount[] = [];
			for (const account of accounts) {
				const has = account.locationIds.includes(locationId);
				if (!(has ? unticked : ticked).includes(account.id)) continue;
				const locationIds = has
					? account.locationIds.filter((id) => id !== locationId)
					: [...account.locationIds, locationId];
				const turned = await this.repo.save(
					{
						...account,
						locationIds,
						locationId: booksLocation({ locationId: account.locationId, locationIds }),
						updatedAt: now.toISOString(),
						updatedBy: by,
					},
					account.version,
					context,
				);
				await this.log.append(
					by,
					'bank.account.locations',
					'bankAccount',
					account.id,
					changedFields(account, turned),
					{ name: account.shortName, locationId },
					context,
				);
				saved.push(turned);
			}
			return saved;
		});
	}

	/**
	 * B6: money moved between two of the business's bank accounts: one contra, booked where the paying account is. The
	 * key the pop-up made when it opened names the transfer (`ONCE_PER`: one voucher per key), so a double press or a
	 * retry is answered with the first one's voucher. The same key with other details is a person who changed the form
	 * after an answer that never came: refused with the voucher already there, never answered as if it were the change.
	 */
	async transfer(write: BankTransferWrite, principal: AuthenticatedPrincipal | undefined): Promise<JournalVoucher> {
		const [from, to] = await Promise.all([this.repo.get(write.fromId), this.repo.get(write.toId)]);
		if (!from || !to) throw new NotFoundException(accountsRefusal('bank_account_not_found'));
		if (!from.active || !to.active) throw refuse('bank_account_off');
		const stamp = await checkDay(this.dates, 'bankTransfer.date', write.date, principal);
		const locationId = from.locationId ?? to.locationId ?? defaultStockLocation(await this.locations.list());
		if (!locationId) throw refuse('books_need_a_location');
		const id = `btr_${write.requestKey}`;
		const voucher = await this.tx.withTransaction((context) =>
			this.ledger.post(
				{
					kind: 'contra',
					date: write.date,
					narration: [`Transfer from ${from.shortName} to ${to.shortName}`, write.reference, write.note]
						.filter(Boolean)
						.join(' · '),
					lines: bankTransferPosting(write.amountPaise, from.ledgerId, to.ledgerId).map((line) => ({
						...line,
						locationId,
					})),
					source: { type: 'bankTransfer', id, number: write.reference || null },
					idempotencyKey: `bankTransfer:${id}`,
					stamp,
					mayPostWhenClosed: !!principal?.permissions.includes('accounts.lock'),
					...(write.bookOn ? { late: { bookOn: write.bookOn } } : {}),
				},
				context,
				principal?.userId ?? null,
			),
		);
		const booked = (ledgerId: string, debitPaise: number, creditPaise: number) =>
			voucher.lines.some(
				(line) =>
					line.ledgerId === ledgerId && line.debitPaise === debitPaise && line.creditPaise === creditPaise,
			);
		if (
			(voucher.ownDate ?? voucher.date) !== write.date ||
			(voucher.source?.number ?? '') !== write.reference ||
			!booked(to.ledgerId, write.amountPaise, 0) ||
			!booked(from.ledgerId, 0, write.amountPaise)
		)
			throw new ConflictException(accountsRefusal('bank_transfer_already_booked', { number: voucher.number }));
		return voucher;
	}
}
