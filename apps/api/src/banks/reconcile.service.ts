import { randomUUID } from 'node:crypto';

import {
	BadRequestException,
	ForbiddenException,
	Inject,
	Injectable,
	NotFoundException,
	type OnModuleInit,
	Optional,
} from '@nestjs/common';
import type {
	AuditFieldDiff,
	BankAccount,
	BankLine,
	BankLineLink,
	BookEntry,
	Brs,
	BrsItem,
	BrsRowKind,
	ChartOfAccounts,
	DraftConfirm,
	DraftLine,
	DraftLineWrite,
	DraftsConfirm,
	JournalVoucher,
	Location,
	MatchRule,
	MatchRuleSave,
	MatchRuleWrite,
	PaymentGatewayId,
	ReconcileDraft,
	ReconcilePeriod,
	ReconcileQuery,
	ReconcileTab,
	ReconcileView,
} from '@saha-textile/contracts';
import {
	BANK_CHARGE_SAC,
	BUILT_IN_RULES,
	defaultStockLocation,
	draftDiffs,
	hsnRateOn,
	istDay,
	rateNotInForce,
	rateNotInForceWords,
	normalText,
	receiptLanding,
	resolveRole,
	rolesOf,
	ruleEntryRows,
	ruleProblem,
	suggestMatch,
	EVERY_PLACE,
	addDays,
	type AuditLogRepository,
	type BankRepository,
	type BankStatementRepository,
	type Candidate,
	type GeneralLedgerRepository,
	type LedgerRef,
	type LocationRepository,
	type MoneyLandingRepository,
	type OrderPaymentRepository,
	type Suggestion,
	type TransactionContext,
	type TransactionManagerPort,
} from '@saha-textile/core-domain';

import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { addingOnce } from '../common/once/adding-once';
import {
	AUDIT_LOG_REPOSITORY,
	BANK_REPOSITORY,
	BANK_STATEMENT_REPOSITORY,
	GENERAL_LEDGER_REPOSITORY,
	LOCATION_REPOSITORY,
	MONEY_LANDING_REPOSITORY,
	ORDER_PAYMENT_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { AccountsTemplatesService } from '../accounts-templates/accounts-templates.service';
import { codedRefusal, refuseOlderCopy } from '../common/coded-refusal';
import { BooksViewDays } from '../date-rules/books-view-days';
import { hsnRates, gstLaw } from '../gst/gst-law-entries';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { BooksPostingService } from '../ledger/books-posting';
import { LedgerService } from '../ledger/ledger.service';
import { LocationsService } from '../locations/locations.service';

const refuse = (code: string) => new BadRequestException(accountsRefusal(code));

/**
 * A line, or an entry it was about to be matched to, that somebody changed since the list was worked out: matched, taken
 * out or edited. One line's own action is refused with it; an action on many lines leaves that line as it is.
 */
class MovedOn extends BadRequestException {
	constructor(
		code: 'bank_line_not_found' | 'bank_line_already_matched' | 'bank_link_entry_taken' | 'bank_entry_changed',
	) {
		super(accountsRefusal(code));
	}
}

/** Entries this many days either side of the period can match its lines (a cheque clears days after it is written). */
const WINDOW_DAYS = 7;
/** How far back "Find what it pays" looks. */
const SEARCH_DAYS = 180;
/** The app's own rules carry this date until someone changes them. */
const BUILT_IN_SINCE = '2026-11-24T00:00:00.000Z';

type Found = Suggestion | { kind: 'entries'; voucherIds: string[]; why: string; sure: boolean; ruleId: null };
/** Refunds brief D1: an entry the app suggests making, drafted until a person confirms it. */
type Draft = Extract<Suggestion, { kind: 'new' }>;

/** A draft worked out in full: its lines as shown (with names), and the ledger each line posts to. */
interface DraftPlan {
	draft: ReconcileDraft;
	refs: LedgerRef[];
}

/** What drafts are worked out with: the chart's ledgers and the company's locations, read once per look. */
interface Known {
	chart: ChartOfAccounts;
	locations: readonly Pick<Location, 'id' | 'name' | 'active' | 'warehouse' | 'shipsOnline' | 'createdAt'>[];
}

/**
 * Owner lock (12 Dec 2026, no rate in code): a bank charge whose rule has no rate of its own takes the one RS-HSN-RATES
 * (`rates`) gives a bank's charges (SAC heading 9971) on the line's day; none in force leaves it without GST.
 */
function withChargeRate<T extends Suggestion | null | undefined>(
	suggestion: T,
	day: string,
	rates: Parameters<typeof hsnRateOn>[0],
): T {
	return suggestion?.kind === 'new' && suggestion.entry === 'bank_charge' && suggestion.gstPercent === null
		? { ...suggestion, gstPercent: hsnRateOn(rates, BANK_CHARGE_SAC, 0, day) }
		: suggestion;
}

/** What a suggestion turned down is kept as: its entry, or the rule that made it. */
const keyOf = (suggestion: Suggestion): string =>
	suggestion.kind === 'entries' ? (suggestion.voucherIds[0] as string) : suggestion.ruleId;

function matchOf(found: Found, by: string | null, at: string | null): NonNullable<BankLine['match']> {
	return found.kind === 'entries'
		? {
				voucherIds: found.voucherIds,
				why: found.why,
				sure: found.sure,
				by,
				at,
				entry: null,
				gstPercent: null,
				gateway: null,
				ruleId: found.ruleId,
			}
		: {
				// D4: a split line names the entries it also pays beside the entry made.
				voucherIds: found.alsoPays ?? [],
				why: found.why,
				sure: false,
				by,
				at,
				entry: found.entry,
				gstPercent: found.gstPercent,
				gateway: found.gateway ?? null,
				ruleId: found.ruleId,
			};
}

/**
 * Reconciling a bank account (accounts brief BA7, BA8, BA10). The matching rules suggest, for each statement line not
 * matched yet, an entry of the books on the account's ledger, or an entry to make (bank charges, interest) shown as a
 * draft with its lines (refunds brief D1). Suggestions are worked out afresh on every look and nothing is written until
 * a person accepts one, confirms a draft (as drafted or edited), links a line by hand, or turns a suggestion down. Every
 * decision is in the edit log, and every confirmed draft's steps are in its entry's history. A line whose entry is
 * reversed, by any route, goes back to Not matched with a note (copy-check fix 7).
 */
@Injectable()
export class ReconcileService implements OnModuleInit {
	constructor(
		@Inject(BANK_STATEMENT_REPOSITORY) private readonly repo: BankStatementRepository,
		@Inject(BANK_REPOSITORY) private readonly banks: Pick<BankRepository, 'get'>,
		@Inject(GENERAL_LEDGER_REPOSITORY)
		private readonly books: Pick<
			GeneralLedgerRepository,
			'statementLines' | 'getVoucher' | 'balanceBefore' | 'claimForBankLine'
		>,
		@Inject(ORDER_PAYMENT_REPOSITORY) private readonly payments: Pick<OrderPaymentRepository, 'findById'>,
		@Inject(LOCATION_REPOSITORY) private readonly locations: Pick<LocationRepository, 'list'>,
		@Inject(TRANSACTION_MANAGER) private readonly tx: TransactionManagerPort,
		@Inject(AUDIT_LOG_REPOSITORY) private readonly audit: Pick<AuditLogRepository, 'append'>,
		private readonly ledger: LedgerService,
		/** Brief 26 revision 8 (E5): where a gateway's money waits, for money paid to it; last, as they are optional. */
		@Optional()
		@Inject(BooksPostingService)
		private readonly postings: Pick<BooksPostingService, 'gatewayClearing'> | null = null,
		@Optional()
		@Inject(MONEY_LANDING_REPOSITORY)
		private readonly landing: Pick<MoneyLandingRepository, 'get'> | null = null,
		/** Owner lock (12 Dec 2026): a bank charge's GST rate is checked against RS-GST's dated list. */
		@Optional()
		@Inject(AccountsTemplatesService)
		private readonly templates: Pick<AccountsTemplatesService, 'ruleSetEntries'> | null = null,
		/** Refunds brief D1: the locations a person may post at, for a draft's edited lines. */
		@Optional()
		@Inject(LocationsService)
		private readonly scopes: Pick<LocationsService, 'scope'> | null = null,
		/** A day only looked at: not after today, nor before the books and their oldest entry. */
		@Inject(BooksViewDays) private readonly viewed: Pick<BooksViewDays, 'check'> | null = null,
	) {}

	/** Copy-check fix 7: hears of every voucher posted, so a reversal frees the bank lines its entry was matched to. */
	onModuleInit(): void {
		this.ledger.onPosted((voucher, context) => this.released(voucher, context));
	}

	/**
	 * A reversal (Vouchers › Reverse, a reversal date, the books import, the year close, a later version): every accepted
	 * line holding the entry it undoes goes back to Not matched, with a note naming it, in the reversal's transaction.
	 * The line's other entries stay in the books; a person matches the line again.
	 */
	private async released(voucher: JournalVoucher, context: TransactionContext): Promise<void> {
		const reversedId = voucher.reversalOfId;
		if (!reversedId) return;
		const holding = await this.repo.linesHolding(reversedId, context);
		if (!holding.length) return;
		const number = (await this.books.getVoucher(reversedId))?.number ?? reversedId;
		for (const line of holding) {
			const next: BankLine = {
				...line,
				status: 'unmatched',
				match: null,
				note: { kind: 'entry_reversed', voucherId: reversedId, number, at: voucher.createdAt },
			};
			await this.repo.saveLine(next, context);
			await this.log(
				voucher.createdBy,
				'bank.line.released',
				'bankLine',
				line.id,
				{
					// An accepted line always carries its match.
					voucherIds: (line.match as NonNullable<BankLine['match']>).voucherIds,
					reversedId,
					reversalId: voucher.id,
				},
				context,
			);
		}
	}

	/**
	 * A bank charge's GST rate must be one RS-GST puts in force on the day (a rule's on the day it is saved, a line's on
	 * its own day); otherwise `gst_rate_not_in_force` with the rates that would work. No rate, nothing to check.
	 */
	private async refuseRateNotInForce(rate: number | null, day: string): Promise<void> {
		if (rate === null || !this.templates) return;
		const offRate = rateNotInForce(rate, day, await gstLaw(this.templates));
		if (offRate)
			throw new BadRequestException(
				codedRefusal('gst_rate_not_in_force', rateNotInForceWords(offRate), 'gstPercent'),
			);
	}

	/** Revision 8 (E5): the gateway's own clearing once it has a bank, else where Where money lands puts gateway money. */
	private async clearingFor(gateway: PaymentGatewayId, by: string | null): Promise<LedgerRef | undefined> {
		const own = await this.postings?.gatewayClearing(gateway, by);
		if (own) return own;
		return this.landing ? (receiptLanding('gateway', await this.landing.get()) as LedgerRef) : undefined;
	}

	/**
	 * BA10, as the page shows them: a bank-charge rule says beside its own rate the one RS-HSN-RATES gives a bank's
	 * charges today (`lawGstPercent`). The two stay apart, so saving a rule never turns today's rate into its own; a rule
	 * with none takes the rate of each line's day.
	 */
	async rulesShown(now = new Date()): Promise<MatchRule[]> {
		const rates = this.templates ? await hsnRates(this.templates) : [];
		const day = istDay(now);
		return (await this.rules()).map((rule) =>
			rule.then === 'bank_charge' ? { ...rule, lawGstPercent: hsnRateOn(rates, BANK_CHARGE_SAC, 0, day) } : rule,
		);
	}

	/** BA10: the app's rules (as changed, where they were), then the ones people added, in order. */
	async rules(context?: TransactionContext): Promise<MatchRule[]> {
		const saved = await this.repo.rules(context);
		const builtIn = BUILT_IN_RULES.map(
			(rule) => saved.find((s) => s.id === rule.id) ?? { ...rule, updatedAt: BUILT_IN_SINCE },
		);
		return [...builtIn, ...saved.filter((s) => !s.builtIn)].sort((a, b) => a.order - b.order);
	}

	/** One rule as the page's save answers it: the second answer to a rule that was added. */
	async rule(id: string): Promise<MatchRule> {
		const rule = (await this.rules()).find((one) => one.id === id);
		if (!rule) throw new NotFoundException(accountsRefusal('match_rule_unknown'));
		return rule;
	}

	/**
	 * BA10 Add rule, or a change: the app's own rules keep what they look at and do; their switch, words and rate change.
	 * The rules are read in the step that saves the rule with its line in the edit log.
	 */
	async saveRule(
		{ expectedUpdatedAt, ...write }: MatchRuleSave,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<MatchRule> {
		await this.refuseRateNotInForce(write.gstPercent, istDay(now));
		return addingOnce(
			this.tx,
			'bankMatchRule',
			(context) => this.keepRule(write, expectedUpdatedAt, principal?.userId ?? null, now, context),
			({ id }) => ({ id }),
		);
	}

	private async keepRule(
		write: MatchRuleWrite,
		expectedUpdatedAt: string | null,
		by: string | null,
		now: Date,
		context: TransactionContext,
	): Promise<MatchRule> {
		const all = await this.rules(context);
		const existing = write.id ? all.find((r) => r.id === write.id) : undefined;
		if (write.id && !existing) throw refuse('match_rule_unknown');
		refuseOlderCopy(expectedUpdatedAt, existing?.updatedAt ?? null);
		const at = now.toISOString();
		const rule: MatchRule = existing?.builtIn
			? { ...existing, on: write.on, words: write.words, gstPercent: write.gstPercent, updatedAt: at }
			: {
					...write,
					id: existing?.id ?? `mr_${randomUUID()}`,
					order: existing?.order ?? Math.max(...all.map((r) => r.order)) + 1,
					builtIn: false,
					updatedAt: at,
				};
		const problem = ruleProblem(rule);
		if (problem) throw refuse(problem);
		await this.repo.saveRule(rule, context);
		const said = { when: rule.when, then: rule.then, on: rule.on, words: rule.words.join(', ') };
		await this.log(by, 'bank.rule.save', 'bankMatchRule', rule.id, said, context);
		return rule;
	}

	private async account(id: string): Promise<BankAccount> {
		const account = await this.banks.get(id);
		if (!account) throw new NotFoundException(accountsRefusal('bank_account_not_found'));
		return account;
	}

	private async lineOf(bankAccountId: string, lineId: string, context?: TransactionContext): Promise<BankLine> {
		const line = await this.repo.line(lineId, context);
		if (!line || line.bankAccountId !== bankAccountId)
			throw new NotFoundException(accountsRefusal('bank_line_not_found'));
		return line;
	}

	/**
	 * The line as it stands in the step that decides on it, with the entries it is about to be matched to taken for it.
	 * What the person saw was read a while before, and somebody else may have matched the line, taken it out, matched
	 * one of the entries to another line or edited one since: then this is refused, and what they did stands.
	 */
	private async stillFree(
		line: Pick<BankLine, 'id' | 'bankAccountId'>,
		voucherIds: readonly string[],
		context: TransactionContext,
	): Promise<BankLine> {
		const stored = await this.repo.line(line.id, context);
		if (!stored) throw new MovedOn('bank_line_not_found');
		if (stored.status === 'accepted') throw new MovedOn('bank_line_already_matched');
		if (!(await this.books.claimForBankLine(voucherIds, context))) throw new MovedOn('bank_entry_changed');
		if (await this.repo.heldByAnother(stored, voucherIds, context)) throw new MovedOn('bank_link_entry_taken');
		return stored;
	}

	/** One line of many: true when it was done, false when somebody was first, which leaves that line as it is. */
	private async unlessMovedOn(match: () => Promise<unknown>): Promise<boolean> {
		try {
			await match();
			return true;
		} catch (error) {
			if (error instanceof MovedOn) return false;
			throw error;
		}
	}

	/** The account's entries in the books between two days, one per voucher, as money in or out of the account. */
	private async entries(account: BankAccount, from: string, to: string): Promise<Map<string, BookEntry>> {
		const rows = await this.books.statementLines(account.ledgerId, from, to, EVERY_PLACE);
		const byVoucher = new Map<string, BookEntry>();
		for (const row of rows) {
			const entry = byVoucher.get(row.voucherId) ?? {
				voucherId: row.voucherId,
				number: row.number,
				date: row.date,
				narration: row.narration,
				inPaise: 0,
				outPaise: 0,
			};
			entry.inPaise += row.debitPaise;
			entry.outPaise += row.creditPaise;
			byVoucher.set(row.voucherId, entry);
		}
		// A voucher on both sides of the account comes to one side, net.
		for (const entry of byVoucher.values()) {
			const net = entry.inPaise - entry.outPaise;
			entry.inPaise = Math.max(0, net);
			entry.outPaise = Math.max(0, -net);
		}
		return byVoucher;
	}

	/** One voucher as an entry of the account, wherever its day falls; null when it isn't on the account. */
	private async entryOf(account: BankAccount, voucherId: string): Promise<BookEntry | null> {
		const voucher = await this.books.getVoucher(voucherId);
		const lines = voucher?.lines.filter((line) => line.ledgerId === account.ledgerId) ?? [];
		if (!voucher || !lines.length) return null;
		const net = lines.reduce((sum, line) => sum + line.debitPaise - line.creditPaise, 0);
		return {
			voucherId: voucher.id,
			number: voucher.number,
			date: voucher.date,
			narration: voucher.narration,
			inPaise: Math.max(0, net),
			outPaise: Math.max(0, -net),
		};
	}

	/** The references the books hold for a voucher: an order payment's UPI or bank reference. */
	private async references(voucherId: string): Promise<Candidate['references']> {
		const source = (await this.books.getVoucher(voucherId))?.source;
		// A payout carries its bank reference (UTR) as the settlement's number.
		if (source?.type === 'settlement') return source.number ? [{ kind: 'payout', value: source.number }] : [];
		if (source?.type !== 'orderPayment') return [];
		const payment = await this.payments.findById(source.id);
		return payment?.reference ? [{ kind: 'upi', value: payment.reference }] : [];
	}

	/**
	 * Brief 26 B13: counter UPI payments still in UPI and card clearing, of an amount some line has. The bank credits
	 * each one with its UPI reference, and accepting the line moves it from the clearing to the bank.
	 */
	private async clearing(amounts: ReadonlySet<number>, period: ReconcilePeriod): Promise<Candidate[]> {
		const ledger = (await this.ledger.chart()).ledgers.find(
			(l) => l.active && rolesOf(l).includes('upi_card_clearing'),
		);
		if (!ledger) return [];
		const rows = await this.books.statementLines(
			ledger.id,
			addDays(period.from, -WINDOW_DAYS),
			addDays(period.to, WINDOW_DAYS),
			EVERY_PLACE,
		);
		const found: Candidate[] = [];
		for (const row of rows) {
			if (!row.debitPaise || !amounts.has(row.debitPaise)) continue;
			found.push({
				voucherId: row.voucherId,
				date: row.date,
				inPaise: row.debitPaise,
				outPaise: 0,
				text: `${row.number} ${row.narration}`,
				references: await this.references(row.voucherId),
				clearing: true,
			});
		}
		return found;
	}

	/**
	 * Every line of the period and the suggestion for each one not matched yet, in date order; `openOnly` reads just the
	 * lines still to match.
	 */
	private async suggestions(account: BankAccount, period: ReconcilePeriod, openOnly = false) {
		const lines = await this.repo.inPeriod(account.id, period.from, period.to, openOnly);
		const open = lines.filter((line) => line.status !== 'accepted');
		const amounts = new Set(open.map((line) => line.inPaise || line.outPaise));
		const [entries, held, rules] = await Promise.all([
			this.entries(account, addDays(period.from, -WINDOW_DAYS), addDays(period.to, WINDOW_DAYS)),
			this.repo.heldVoucherIds(account.id, ['accepted']),
			this.rules(),
		]);
		const candidates: Candidate[] = [];
		for (const entry of entries.values()) {
			// References are looked up only for entries of an amount some line has.
			const references = amounts.has(entry.inPaise || entry.outPaise)
				? await this.references(entry.voucherId)
				: [];
			candidates.push({ ...entry, text: `${entry.number} ${entry.narration}`, references });
		}
		candidates.push(...(await this.clearing(amounts, period)));
		const taken = new Set(held);
		const found = new Map<string, Suggestion | null>();
		const rates = this.templates ? await hsnRates(this.templates) : [];
		for (const line of open) {
			const suggestion = withChargeRate(suggestMatch(line, candidates, rules, taken), line.date, rates);
			if (suggestion?.kind === 'entries') suggestion.voucherIds.forEach((id) => taken.add(id));
			// A counter payment a UPI settlement would clear, or an entry a split line pays, is offered to one line only.
			if (suggestion?.kind === 'new') {
				if (suggestion.settles) taken.add(suggestion.settles);
				suggestion.alsoPays?.forEach((id) => taken.add(id));
			}
			found.set(line.id, suggestion);
		}
		return { lines, found, entries };
	}

	/**
	 * BA7: the lines of the period in one tab (suggested, not matched, accepted), each with the entries it names, and a
	 * suggested line with an entry to make carries that entry's draft (D1). L2: drafts show locations only when the
	 * company has more than one.
	 */
	async view(id: string, query: ReconcileQuery): Promise<ReconcileView> {
		const account = await this.account(id);
		const { lines, found, entries } = await this.suggestions(account, query);
		const rows = lines.map((line): { tab: ReconcileTab; line: BankLine } => {
			if (line.status === 'accepted') return { tab: 'accepted', line };
			const suggestion = found.get(line.id);
			return suggestion
				? { tab: 'suggested', line: { ...line, status: 'suggested', match: matchOf(suggestion, null, null) } }
				: { tab: 'unmatched', line };
		});
		const counts: Record<ReconcileTab, number> = { suggested: 0, unmatched: 0, accepted: 0 };
		rows.forEach((row) => (counts[row.tab] += 1));
		const known = await this.known();
		const items = await Promise.all(
			rows
				.filter((row) => row.tab === query.tab)
				.map(async ({ tab, line }) => {
					const named = await Promise.all(
						(line.match?.voucherIds ?? []).map(
							async (v) => entries.get(v) ?? (await this.entryOf(account, v)),
						),
					);
					const suggestion = tab === 'suggested' ? found.get(line.id) : null;
					const draft =
						suggestion?.kind === 'new'
							? (await this.plan(account, line, suggestion, null, known)).draft
							: null;
					return { ...line, entries: named.filter((e): e is BookEntry => !!e), draft };
				}),
		);
		const sure = rows.filter((row) => row.tab === 'suggested' && row.line.match?.sure).length;
		return { items, counts, sure, showLocation: known.locations.filter((l) => l.active).length > 1 };
	}

	/**
	 * BA7 Accept: the entries suggested for the line in the period become its match. An entry to make is a draft, posted
	 * only by Confirm (refunds brief D1: nothing posts unseen).
	 */
	async accept(id: string, lineId: string, period: ReconcilePeriod, principal: AuthenticatedPrincipal | undefined) {
		const account = await this.account(id);
		const line = await this.lineOf(id, lineId);
		if (line.status === 'accepted') throw refuse('bank_line_already_matched');
		const suggestion = (await this.suggestions(account, period)).found.get(lineId);
		if (!suggestion) throw refuse('bank_line_nothing_to_accept');
		if (suggestion.kind === 'new') throw refuse('bank_line_draft_needs_confirm');
		return this.apply(line, suggestion, principal);
	}

	/**
	 * D1 Confirm: the draft shown for the line in the period is posted (as drafted, or with the lines edited in "Edit
	 * before confirming") and the line is matched to it and to the entries it also pays, in one transaction (D3: anyone
	 * who may post vouchers).
	 */
	async confirm(id: string, lineId: string, write: DraftConfirm, principal: AuthenticatedPrincipal | undefined) {
		const account = await this.account(id);
		const line = await this.lineOf(id, lineId);
		if (line.status === 'accepted') throw refuse('bank_line_already_matched');
		const suggestion = (await this.suggestions(account, write)).found.get(lineId);
		if (suggestion?.kind !== 'new') throw refuse('bank_line_no_draft');
		return this.post(account, line, suggestion, principal, {
			lines: write.lines,
			narration: write.narration,
			instead: null,
		});
	}

	/** D2: drafts ticked in the list, each confirmed as drafted; a line no longer carrying a draft is left as it is. */
	async confirmMany(id: string, write: DraftsConfirm, principal: AuthenticatedPrincipal | undefined) {
		const account = await this.account(id);
		const { lines, found } = await this.suggestions(account, write);
		let confirmed = 0;
		for (const lineId of new Set(write.lineIds)) {
			const line = lines.find((l) => l.id === lineId && l.status !== 'accepted');
			const suggestion = found.get(lineId);
			if (!line || suggestion?.kind !== 'new') continue;
			const done = await this.unlessMovedOn(() =>
				this.post(account, line, suggestion, principal, { lines: null, narration: null, instead: null }),
			);
			if (done) confirmed += 1;
		}
		return { confirmed };
	}

	/**
	 * BA7 "Accept all sure matches": every sure suggestion of entries in the period; drafts wait for a person (D2). A
	 * line or an entry somebody matched meanwhile is left as they matched it, and not counted.
	 */
	async acceptSure(id: string, period: ReconcilePeriod, principal: AuthenticatedPrincipal | undefined) {
		const account = await this.account(id);
		const { lines, found } = await this.suggestions(account, period);
		let accepted = 0;
		for (const line of lines) {
			const suggestion = found.get(line.id);
			if (suggestion?.kind !== 'entries' || !suggestion.sure) continue;
			if (await this.unlessMovedOn(() => this.apply(line, suggestion, principal))) accepted += 1;
		}
		return { accepted };
	}

	/** BA7 Reject: the suggestion is turned down for this line and never offered to it again. */
	async reject(id: string, lineId: string, period: ReconcilePeriod, principal: AuthenticatedPrincipal | undefined) {
		const account = await this.account(id);
		const line = await this.lineOf(id, lineId);
		const suggestion = (await this.suggestions(account, period)).found.get(lineId);
		if (!suggestion) throw refuse('bank_line_nothing_to_reject');
		const by = principal?.userId ?? null;
		return this.tx.withTransaction(async (context) => {
			const free = await this.stillFree(line, [], context);
			const stored = await this.without(suggestion, free, by, context);
			const next: BankLine = { ...stored, status: 'unmatched', match: null };
			await this.repo.saveLine(next, context);
			return next;
		});
	}

	/** The line with a suggestion turned down, for the step that saves it, and the decision's line in the edit log. */
	private async without(
		suggestion: Suggestion | null,
		line: BankLine,
		by: string | null,
		context: TransactionContext,
	): Promise<BankLine> {
		if (!suggestion) return line;
		const key = keyOf(suggestion);
		const said = { turnedDown: key, why: suggestion.why };
		await this.log(by, 'bank.line.reject', 'bankLine', line.id, said, context);
		return { ...line, rejectedKeys: [...new Set([...line.rejectedKeys, key])] };
	}

	/**
	 * The suggestion a line linked by hand turns down: the one shown for the period (`instead`), unless it is the very
	 * entry the line is linked to, or there is none any more.
	 */
	private async turnedDownBy(account: BankAccount, lineId: string, write: BankLineLink): Promise<Suggestion | null> {
		if (!write.instead) return null;
		const shown = (await this.suggestions(account, write.instead)).found.get(lineId);
		return shown && !write.voucherIds.includes(keyOf(shown)) ? shown : null;
	}

	/**
	 * BA8: a line linked by hand to one entry or several that come to its amount. Its suggestion is turned down in the same
	 * step, so a link that is refused leaves the suggestion as it was.
	 */
	async link(id: string, lineId: string, write: BankLineLink, principal: AuthenticatedPrincipal | undefined) {
		const account = await this.account(id);
		const line = await this.lineOf(id, lineId);
		if (line.status === 'accepted') throw refuse('bank_line_already_matched');
		const instead = await this.turnedDownBy(account, lineId, write);
		// Brief 26 revision 8 (E5): money going out to a gateway, for the line's whole amount.
		if (write.topUp) {
			if (line.inPaise > 0) throw refuse('bank_topup_money_out_only');
			const found: Draft = {
				kind: 'new',
				entry: 'gateway_topup',
				gstPercent: null,
				why: 'linked',
				ruleId: 'linked_topup',
				gateway: write.topUp,
			};
			const options = { lines: null, narration: null, history: false, instead };
			return this.post(account, line, found, principal, options);
		}
		const voucherIds = [...new Set(write.voucherIds)];
		const held = await this.repo.heldVoucherIds(id, ['accepted']);
		if (voucherIds.some((v) => held.has(v))) throw refuse('bank_link_entry_taken');
		const entries = await Promise.all(voucherIds.map((v) => this.entryOf(account, v)));
		if (entries.some((e) => !e)) throw refuse('bank_link_entry_not_on_account');
		const net = (entries as BookEntry[]).reduce((sum, e) => sum + e.inPaise - e.outPaise, 0);
		if (net !== line.inPaise - line.outPaise) throw refuse(`bank_link_amount_differs:${net}`);
		const found = { kind: 'entries', voucherIds, why: 'linked', sure: true, ruleId: null } as const;
		return this.apply(line, found, principal, instead);
	}

	/** BA8 "Break a match": an accepted line is free again; an entry a rule made stays in the books until reversed. */
	async unmatch(id: string, lineId: string, principal: AuthenticatedPrincipal | undefined) {
		await this.account(id);
		const by = principal?.userId ?? null;
		return this.tx.withTransaction(async (context) => {
			const line = await this.lineOf(id, lineId, context);
			if (line.status !== 'accepted') throw refuse('bank_line_not_matched');
			const next: BankLine = { ...line, status: 'unmatched', match: null };
			await this.repo.saveLine(next, context);
			await this.log(
				by,
				'bank.line.unmatch',
				'bankLine',
				line.id,
				// An accepted line always carries its match.
				{ voucherIds: (line.match as NonNullable<BankLine['match']>).voucherIds },
				context,
			);
			return next;
		});
	}

	/** BA8 "Find what it pays": the account's entries of the last six months not matched yet, by words or amount. */
	async findEntries(id: string, q: string, now = new Date()): Promise<BookEntry[]> {
		const account = await this.account(id);
		const to = istDay(now);
		const [entries, held] = await Promise.all([
			this.entries(account, addDays(to, -SEARCH_DAYS), to),
			this.repo.heldVoucherIds(id, ['accepted']),
		]);
		const words = normalText(q);
		return [...entries.values()]
			.filter(
				(e) =>
					!held.has(e.voucherId) &&
					(e.inPaise || e.outPaise) > 0 &&
					normalText(`${e.number} ${e.narration} ${(e.inPaise || e.outPaise) / 100}`).includes(words),
			)
			.sort((a, b) => b.date.localeCompare(a.date))
			.slice(0, 50);
	}

	/**
	 * BA9: the bank reconciliation statement as at a day. From the balance in the books: entries not yet through the
	 * bank (paid out, or paid in), statement lines not yet in the books (money in, money out, bank charges), and any
	 * difference already there when the first imported statement starts; together they give the bank's balance, checked
	 * against the statements' own (their opening plus every line to the day). The lines are added up where they are kept,
	 * and only those still to match are read, so the statement holds however many lines the account has.
	 */
	async brs(id: string, asAt: string): Promise<Brs> {
		await this.viewed?.check(asAt, 'asAt');
		const account = await this.account(id);
		const bookPaise = await this.books.balanceBefore(account.ledgerId, addDays(asAt, 1), EVERY_PLACE);
		const first = await this.repo.earliestLine(id);
		if (!first || first.date > asAt)
			return {
				asAt,
				bookPaise,
				rows: [],
				computedPaise: bookPaise,
				statementPaise: null,
				startsOn: first?.date ?? null,
			};
		const start = first.date;
		const [{ lines: open, found }, statement, entries, before, opening] = await Promise.all([
			this.suggestions(account, { from: start, to: asAt }, true),
			this.repo.statementTo(id, asAt),
			this.entries(account, start, asAt),
			this.books.balanceBefore(account.ledgerId, start, EVERY_PLACE),
			this.repo.importById(first.importId),
		]);
		// The account's opening voucher is the books' side of the statement's opening, never an item outstanding.
		let bookBefore = before;
		const openingEntry = account.openingVoucherId ? entries.get(account.openingVoucherId) : undefined;
		if (openingEntry) {
			bookBefore += openingEntry.inPaise - openingEntry.outPaise;
			entries.delete(openingEntry.voucherId);
		}
		const outstanding = [...entries.values()].filter(
			(e) => !statement.clearedIds.has(e.voucherId) && (e.inPaise || e.outPaise),
		);
		const isCharge = (line: BankLine) => {
			const suggestion = found.get(line.id);
			// A split line (D4) pays an entry of the books too, so it is money out, not a charge.
			return suggestion?.kind === 'new' && suggestion.entry === 'bank_charge' && !suggestion.alsoPays;
		};
		const fromEntry = (e: BookEntry, paise: number): BrsItem => ({
			date: e.date,
			text: `${e.number} · ${e.narration}`,
			paise,
		});
		const fromLine = (line: BankLine, paise: number): BrsItem => ({
			date: line.date,
			text: line.description,
			paise,
		});
		const statementOpening = (opening as NonNullable<typeof opening>).openingPaise;
		const groups: [BrsRowKind, BrsItem[]][] = [
			['unpresented', outstanding.filter((e) => e.outPaise).map((e) => fromEntry(e, e.outPaise))],
			['uncredited', outstanding.filter((e) => e.inPaise).map((e) => fromEntry(e, -e.inPaise))],
			['bank_in', open.filter((l) => l.inPaise).map((l) => fromLine(l, l.inPaise))],
			['bank_out', open.filter((l) => l.outPaise && !isCharge(l)).map((l) => fromLine(l, -l.outPaise))],
			['bank_charges', open.filter(isCharge).map((l) => fromLine(l, -l.outPaise))],
			[
				'before_start',
				statementOpening === bookBefore
					? []
					: [{ date: start, text: '', paise: statementOpening - bookBefore }],
			],
		];
		const rows = groups.map(([kind, items]) => ({
			kind,
			items,
			paise: items.reduce((sum, i) => sum + i.paise, 0),
		}));
		return {
			asAt,
			bookPaise,
			rows,
			computedPaise: rows.reduce((sum, row) => sum + row.paise, bookPaise),
			statementPaise: statementOpening + statement.netPaise,
			startsOn: start,
		};
	}

	/** A line matched to entries of the books (a suggestion accepted, or a link by hand `instead` of one). */
	private async apply(
		line: BankLine,
		found: Extract<Found, { kind: 'entries' }>,
		principal: AuthenticatedPrincipal | undefined,
		instead: Suggestion | null = null,
	): Promise<BankLine> {
		const by = principal?.userId ?? null;
		const match = matchOf(found, by, new Date().toISOString());
		return this.tx.withTransaction(async (context) => {
			const free = await this.stillFree(line, match.voucherIds, context);
			const stored = await this.without(instead, free, by, context);
			const next: BankLine = { ...stored, status: 'accepted', match, note: null };
			await this.repo.saveLine(next, context);
			await this.log(
				by,
				'bank.line.accept',
				'bankLine',
				line.id,
				{ voucherIds: match.voucherIds, why: match.why },
				context,
			);
			return next;
		});
	}

	/** The chart and the locations a draft is worked out with. */
	private async known(): Promise<Known> {
		const [chart, locations] = await Promise.all([this.ledger.chart(), this.locations.list()]);
		return { chart, locations };
	}

	/**
	 * A draft worked out in full (D1, picture c1): the entry's own lines first (charges, their GST in them, interest,
	 * clearing), then the bank's line, all at the bank account's location, else where stock is kept by default (L2);
	 * the clearing of a counter UPI payment is emptied where the counter took the money. Each line names its ledger and
	 * location; a role the chart maps to no ledger leaves its ledger empty.
	 */
	private async plan(
		account: BankAccount,
		line: BankLine,
		found: Draft,
		by: string | null,
		known: Known,
	): Promise<DraftPlan> {
		const amount = found.amountPaise ?? (line.inPaise || line.outPaise);
		const moneyIn = found.entry !== 'bank_charge' && found.entry !== 'gateway_topup';
		const locationId = account.locationId ?? defaultStockLocation(known.locations) ?? '';
		const entryAt = found.settles ? ((await this.paidAt(found.settles)) ?? locationId) : locationId;
		const clearing = found.gateway ? await this.clearingFor(found.gateway, by) : undefined;
		const rows = [
			...ruleEntryRows(found.entry, amount, found.gstPercent, clearing).map((row) => ({
				...row,
				locationId: entryAt,
			})),
			{
				ledger: { id: account.ledgerId } as LedgerRef,
				debitPaise: moneyIn ? amount : 0,
				creditPaise: moneyIn ? 0 : amount,
				locationId,
			},
		];
		const names = new Map(known.locations.map((l) => [l.id, l.name]));
		const lines = rows.map((row): DraftLine => {
			const ledger = ledgerOf(known.chart, row.ledger);
			return {
				ledgerId: ledger?.id ?? '',
				ledgerName: ledger?.name ?? '',
				locationId: row.locationId,
				locationName: names.get(row.locationId) ?? '',
				debitPaise: row.debitPaise ?? 0,
				creditPaise: row.creditPaise ?? 0,
			};
		});
		return {
			draft: {
				kind: moneyIn ? 'receipt' : 'payment',
				date: line.date,
				narration: `${line.description} (bank statement)`,
				amountPaise: amount,
				lines,
			},
			refs: rows.map((row) => row.ledger),
		};
	}

	/**
	 * D1 "Edit before confirming": the lines as the person left them. The bank's ledger must still carry the draft's
	 * amount, the same way; a ledger closed to hand entries only where the draft already had it; every location one the
	 * person may post at.
	 */
	private async edited(
		account: BankAccount,
		plan: DraftPlan,
		lines: readonly DraftLineWrite[],
		known: Known,
		principal: AuthenticatedPrincipal | undefined,
	): Promise<DraftLine[]> {
		const bank = plan.draft.kind === 'receipt' ? plan.draft.amountPaise : -plan.draft.amountPaise;
		const net = lines
			.filter((l) => l.ledgerId === account.ledgerId)
			.reduce((sum, l) => sum + l.debitPaise - l.creditPaise, 0);
		if (net !== bank) throw refuse('bank_draft_bank_amount_differs');
		const drafted = new Set(plan.draft.lines.map((l) => l.ledgerId));
		const ledgers = new Map(known.chart.ledgers.map((l) => [l.id, l]));
		if (lines.some((l) => ledgers.get(l.ledgerId)?.handPosting === false && !drafted.has(l.ledgerId)))
			throw refuse('voucher_problem:ledger_not_by_hand');
		const scope = this.scopes ? await this.scopes.scope(principal) : { all: true, ids: [] as string[] };
		if (!scope.all && lines.some((l) => !scope.ids.includes(l.locationId)))
			throw new ForbiddenException(accountsRefusal('location_out_of_scope'));
		const names = new Map(known.locations.map((l) => [l.id, l.name]));
		return lines.map((l) => ({
			ledgerId: l.ledgerId,
			ledgerName: ledgers.get(l.ledgerId)?.name ?? '',
			locationId: l.locationId,
			locationName: names.get(l.locationId) ?? '',
			debitPaise: l.debitPaise,
			creditPaise: l.creditPaise,
		}));
	}

	/**
	 * The key a line's entry posts under: the line's own, or, once an entry made for it was reversed, the next one, so a
	 * fresh entry is made. An entry made for it that still stands is refused: the line is linked to it instead.
	 */
	private async draftKey(line: BankLine): Promise<string> {
		for (let n = 0; ; n += 1) {
			const key = n ? `bankLine:${line.id}:${n}` : `bankLine:${line.id}`;
			const earlier = await this.ledger.voucherByKey(key);
			if (!earlier) return key;
			if (!earlier.reversedById) throw refuse(`bank_draft_already_posted:${earlier.number}`);
		}
	}

	/**
	 * A draft posted and the line matched, in one transaction (D1): the entry made, the entries the line also pays (D4)
	 * and a counter payment a UPI settlement clears. A confirmed draft's steps go into its entry's history.
	 */
	private async post(
		account: BankAccount,
		line: BankLine,
		found: Draft,
		principal: AuthenticatedPrincipal | undefined,
		options: {
			lines: readonly DraftLineWrite[] | null;
			narration: string | null;
			history?: boolean;
			instead: Suggestion | null;
		},
	): Promise<BankLine> {
		const by = principal?.userId ?? null;
		await this.refuseRateNotInForce(found.gstPercent, line.date);
		const known = await this.known();
		const plan = await this.plan(account, line, found, by, known);
		const lines = options.lines
			? await this.edited(account, plan, options.lines, known, principal)
			: plan.draft.lines;
		if (lines.some((l) => !l.locationId)) throw refuse('books_need_a_location');
		const narration = options.narration ?? plan.draft.narration;
		const key = await this.draftKey(line);
		// The entries of the books the line is matched to beside the one made: those it also pays, and a UPI settlement's
		// counter payment, held so no other line is offered it again.
		const beside = [...(found.alsoPays ?? []), ...(found.settles ? [found.settles] : [])];
		return this.tx.withTransaction(async (context) => {
			// First, so nothing is posted for a line somebody else matched.
			const free = await this.stillFree(line, beside, context);
			const stored = await this.without(options.instead, free, by, context);
			const voucher = await this.ledger.post(
				{
					kind: plan.draft.kind,
					date: line.date,
					narration,
					source: { type: 'bankLine', id: line.id, number: null },
					idempotencyKey: key,
					mayPostWhenClosed: !!principal?.permissions.includes('accounts.lock'),
					lines: lines.map((l, i) => ({
						// As drafted, a line keeps the role it was drafted by, so an unmapped role is named when refused.
						ledger: options.lines ? { id: l.ledgerId } : (plan.refs[i] as LedgerRef),
						locationId: l.locationId,
						debitPaise: l.debitPaise,
						creditPaise: l.creditPaise,
					})),
				},
				context,
				by,
			);
			const match = {
				...matchOf(found, by, new Date().toISOString()),
				voucherIds: [voucher.id, ...beside],
			};
			const next: BankLine = { ...stored, status: 'accepted', match, note: null };
			await this.repo.saveLine(next, context);
			await this.log(
				by,
				'bank.line.accept',
				'bankLine',
				line.id,
				{ voucherIds: match.voucherIds, why: match.why },
				context,
			);
			if (options.history !== false)
				await this.history(voucher, account, line, found, plan, { lines, narration }, by, context);
			return next;
		});
	}

	/**
	 * The entry's history (refunds brief D1 note, read by the History list beneath the voucher): drafted by the app
	 * (from which line, by which rule, with which lines), edited before confirming (field by field), confirmed (posted as
	 * which number, matched to what). One millisecond apart, so they always read in that order.
	 */
	private async history(
		voucher: Pick<JournalVoucher, 'id' | 'number'>,
		account: BankAccount,
		line: BankLine,
		found: Draft,
		plan: DraftPlan,
		confirmed: { lines: readonly DraftLine[]; narration: string },
		by: string | null,
		context: TransactionContext,
	): Promise<void> {
		const start = Date.now();
		// One read at a time: the books' reads join this transaction's session (MC-04).
		const also: (BookEntry | null)[] = [];
		for (const voucherId of found.alsoPays ?? []) also.push(await this.entryOf(account, voucherId));
		const paid = also
			.filter((e): e is BookEntry => !!e)
			.map((e) => ({
				voucherId: e.voucherId,
				number: e.number,
				paise: e.inPaise || e.outPaise,
			}));
		const at = (n: number) => new Date(start + n).toISOString();
		await this.log(
			null,
			'voucher.drafted',
			'journalVoucher',
			voucher.id,
			{
				bankAccountId: account.id,
				bankLineId: line.id,
				bankLine: line.description,
				lineDate: line.date,
				amountPaise: plan.draft.amountPaise,
				ruleId: found.ruleId,
				why: found.why,
				entry: found.entry,
				gstPercent: found.gstPercent,
				alsoPays: paid,
				lines: plan.draft.lines,
			},
			context,
			{ at: at(0) },
		);
		const diffs = draftDiffs(plan.draft.lines, confirmed.lines, {
			before: plan.draft.narration,
			after: confirmed.narration,
		});
		if (diffs.length)
			await this.log(by, 'voucher.draft_edited', 'journalVoucher', voucher.id, { bankLineId: line.id }, context, {
				at: at(1),
				diffs,
			});
		await this.log(
			by,
			'voucher.confirmed',
			'journalVoucher',
			voucher.id,
			{
				number: voucher.number,
				bankAccountId: account.id,
				bankLineId: line.id,
				bankLine: line.description,
				matchedTo: [{ voucherId: voucher.id, number: voucher.number, paise: plan.draft.amountPaise }, ...paid],
			},
			context,
			{ at: at(2) },
		);
	}

	/** Where a counter payment came in: the location of its receipt's money line. */
	private async paidAt(voucherId: string): Promise<string | undefined> {
		const receipt = await this.books.getVoucher(voucherId);
		return receipt?.lines.find((line) => line.debitPaise > 0)?.locationId;
	}

	private async log(
		by: string | null,
		action: string,
		entityType: string,
		entityId: string,
		metadata: Record<string, unknown>,
		context?: TransactionContext,
		extra: { at?: string; diffs?: AuditFieldDiff[] } = {},
	) {
		await this.audit.append(
			{
				id: `aud_${randomUUID()}`,
				actorUserId: by,
				targetUserId: null,
				audience: 'admin',
				action,
				entityType,
				entityId,
				severity: 'info',
				retentionTier: 'books',
				diffs: extra.diffs ?? [],
				metadata,
				requestId: null,
				ipHash: null,
				userAgentHash: null,
				createdAt: extra.at ?? new Date().toISOString(),
			},
			context,
		);
	}
}

/** The ledger a draft's line posts to: by id, or the one playing its role; none when the chart has no such ledger. */
function ledgerOf(chart: ChartOfAccounts, ref: LedgerRef): ChartOfAccounts['ledgers'][number] | undefined {
	if ('id' in ref) return chart.ledgers.find((l) => l.id === ref.id);
	try {
		return resolveRole(chart.ledgers, ref.role);
	} catch {
		return undefined;
	}
}
