import type {
	AccountGroup,
	BookPart,
	JournalLine,
	JournalVoucher,
	Ledger,
	AccountStatementRow,
	PeriodLock,
	PeriodState,
	VoucherKind,
	VoucherProblem,
} from '@saha-textile/contracts';
import { istDay } from '../purchasing/fiscal-year';
import { rolesOf } from './roles';
import { GST_LINE_ROLES, INPUT_TAX_HEAD_ROLES, voucherSourceRule } from './voucher-sources';
import { dayBefore, monthPlus } from '../days/days';

/**
 * Voucher rules (accounts brief Q, T; owner-approved 2026-11-23). Pure: the API refuses a post with them and the
 * journal form shows the same problems before Post.
 */

type LineAmounts = Pick<JournalLine, 'debitPaise' | 'creditPaise'>;

export function voucherTotals(lines: readonly LineAmounts[]): { debitPaise: number; creditPaise: number } {
	return lines.reduce(
		(sum, line) => ({
			debitPaise: sum.debitPaise + line.debitPaise,
			creditPaise: sum.creditPaise + line.creditPaise,
		}),
		{ debitPaise: 0, creditPaise: 0 },
	);
}

/** "2026-11-23" → "2026-11". */
export const monthOf = (day: string): string => day.slice(0, 7);

/**
 * The turn (`CashRepository.takeTurns`) of one month of the books. Every entry dated in the month takes it, and so do
 * shutting the month, marking a return that covers it filed and closing its year, each in the transaction that saves it.
 * So an entry never lands in a month just shut: of the two, one is whole first and the other starts again on it. What
 * stood before the books started stands in the month of their eve, whose turn goes with their first month's.
 */
export const booksMonthTurn = (month: string): string => `books-month:${month}`;

/**
 * The turn (`CashRepository.takeTurns`) of one role in the books. Whatever gives the role to a ledger takes it, in the
 * transaction that saves it: pointing the role at a ledger, making its ledger at the first use, and installing a chart
 * template. Of two at the same moment the second starts again and finds the first one's ledger, so a role never ends with
 * two ledgers, which every posting to it would refuse.
 */
export const ledgerRoleTurn = (role: string): string => `ledger-role:${role}`;

/** Whether a ledger sits under a group playing the cash role, or the bank or overdraft role (contras, receipts): Cash in hand, or under Bank accounts or a bank overdraft (contras, receipts). */
export function ledgerClass(
	ledger: Pick<Ledger, 'groupId'>,
	groups: readonly (Pick<AccountGroup, 'id' | 'parentId' | 'systemKey'> & { roles?: readonly string[] })[],
): 'cash' | 'bank' | 'other' {
	const byId = new Map(groups.map((group) => [group.id, group]));
	for (let group = byId.get(ledger.groupId), hops = 0; group && hops < 20; hops += 1) {
		const roles = rolesOf(group);
		if (roles.includes('cash_in_hand')) return 'cash';
		if (roles.includes('bank_accounts') || roles.includes('bank_od')) return 'bank';
		group = group.parentId ? byId.get(group.parentId) : undefined;
	}
	return 'other';
}

/**
 * The part of the books a voucher belongs to, for period locks (T1). A voucher a document or a step posted takes the
 * part the one source table gives its source (`VOUCHER_SOURCES`; audit A-15: never a pattern on the source's name, and
 * whatever the voucher's kind, so payroll's journals are payroll). A voucher typed by hand, or one of a source retired
 * since, goes by its kind and its ledgers: journals and openings are journals; a receipt, payment or contra is the
 * bank's when it touches a bank ledger, else the cash's.
 */
export function bookPartOf(
	kind: VoucherKind,
	classes: readonly ('cash' | 'bank' | 'other')[],
	sourceType?: string | null,
): BookPart {
	const placed = voucherSourceRule(sourceType);
	if (placed) return placed.part;
	if (kind === 'journal' || kind === 'opening' || kind === 'document') return 'journal';
	return classes.includes('bank') ? 'bank' : classes.includes('cash') ? 'cash' : 'journal';
}

/** A return filed for a GST registration and month, with the sides of the books it shuts (`GST_RETURN_LOCKS`). */
export interface FiledGstMonth {
	gstRegistrationId: string;
	month: string;
	parts: readonly BookPart[];
}

type RoleLedger = Pick<Ledger, 'id' | 'systemKey' | 'roles'>;
type GstLine = Pick<JournalLine, 'ledgerId' | 'gstRegistrationId'>;

/**
 * The GST lines of a voucher (audit A-05, A-15): each line on a ledger that feeds a return (`GST_LINE_ROLES`), with
 * the registration it was stamped with and the side it feeds. A voucher with none carries no GST: a receipt, a
 * refund, a supplier payment, a gift card.
 */
export function gstLinesOf(
	lines: readonly GstLine[],
	ledgers: ReadonlyMap<string, RoleLedger>,
): { gstRegistrationId: string | null; side: 'sales' | 'purchases'; role: string }[] {
	const found: { gstRegistrationId: string | null; side: 'sales' | 'purchases'; role: string }[] = [];
	for (const line of lines) {
		const ledger = ledgers.get(line.ledgerId);
		const role = ledger ? rolesOf(ledger).find((r) => Object.hasOwn(GST_LINE_ROLES, r)) : undefined;
		if (role)
			found.push({
				gstRegistrationId: line.gstRegistrationId ?? null,
				side: GST_LINE_ROLES[role] as 'sales' | 'purchases',
				role,
			});
	}
	return found;
}

/**
 * Whether a filed return shuts a month for a voucher: one of its GST lines is stamped with a registration whose return
 * for that month is filed and covers the line's side. Decided by the lines the voucher carries, never by its part of
 * the books: money with no GST posts on its bank day in a filed month (the month lock still applies), and an expense
 * bill, a journal or a payroll entry that does carry GST is shut like a purchase. A posting that restates nothing a
 * return reported (`outsideGstFiling`: the set-off, the year's closing entries) is never shut.
 */
export function gstFiledFor(
	lines: readonly GstLine[],
	ledgers: ReadonlyMap<string, RoleLedger>,
	month: string,
	filedGst: readonly FiledGstMonth[],
	sourceType?: string | null,
): boolean {
	if (voucherSourceRule(sourceType)?.outsideGstFiling) return false;
	return gstLinesOf(lines, ledgers).some((line) =>
		filedGst.some(
			(filed) =>
				filed.gstRegistrationId === line.gstRegistrationId &&
				filed.month === month &&
				filed.parts.includes(line.side),
		),
	);
}

/** Whether a month of a part takes a posting: open, or closed for staff for someone who may post there. */
export function monthTakes(
	locks: readonly PeriodLock[],
	month: string,
	part: BookPart,
	mayPostWhenClosed: boolean,
	/** The day a reopened month is judged on; today in India when left out. */
	today?: string,
): boolean {
	const state = periodStateOf(locks, month, part, today);
	return state === 'open' || (state === 'closed_for_staff' && mayPostWhenClosed);
}

/** Where a document's voucher goes when its own month can't take all of it (`lateDocumentPlan`). */
export interface LateDocumentPlan {
	/** The day the voucher is dated: the document's true day, or the first open day when its month is shut. */
	postOn: string;
	/** The voucher moved off the document's true day (its month is shut for its part of the books). */
	moved: boolean;
	/**
	 * The return of the voucher's own month is filed, so its input tax waits on "GST input awaiting claim" until this
	 * month, the first whose return is not filed: a second voucher dated its first day moves the tax to the input
	 * ledgers there. Null when the tax posts with the voucher.
	 */
	claimMonth: string | null;
}

/**
 * The one late-document rule (owner, 23 Dec 2026; audit A-15, A-21, A-22), used by every document that posts.
 *
 * The books and the credit are two places, and each goes to its own first open month (developer, 26 Dec 2026):
 * 1. The books keep the document's TRUE day while that month is open for its part of the books. When it is shut
 *    (locked, or closed for staff for someone who may not post there), or its filed return covers output tax, the value
 *    of sales or reverse-charge tax (which can't wait on a ledger), the voucher posts on the first open day: the first
 *    day of the first later month, up to today's, that takes it. The true day stays on the document and goes into the
 *    narration.
 * 2. Input tax goes into the first unfiled return. When the return of the month the voucher stands in is filed, only
 *    that tax waits, on "GST input awaiting claim": `claimMonth` names the first month whose return is not filed (and
 *    whose purchases can still be posted), and the tax moves to the input ledgers there. So a month whose return is
 *    filed never pushes the goods and what is owed for them into a later month, or a later year, with the tax.
 *
 * Null when no month up to today's takes it: the posting is refused as before.
 */
export function lateDocumentPlan(input: {
	/** The document's true day. */
	day: string;
	today: string;
	part: BookPart;
	lines: readonly GstLine[];
	ledgers: ReadonlyMap<string, RoleLedger>;
	locks: readonly PeriodLock[];
	filedGst: readonly FiledGstMonth[];
	mayPostWhenClosed: boolean;
	sourceType?: string | null;
	/** Another voucher of the same moment has to carry the same day: its part of the books must take the month too. */
	alongside?: BookPart | null;
}): LateDocumentPlan | null {
	const { day, today, part, lines, ledgers, locks, filedGst, mayPostWhenClosed, sourceType, alongside } = input;
	const month = monthOf(day);
	// Only the input tax head ledgers can wait: the rest of the voucher restates nothing the filed return holds.
	const heads = lines.filter((line) => {
		const ledger = ledgers.get(line.ledgerId);
		return !!ledger && rolesOf(ledger).some((role) => INPUT_TAX_HEAD_ROLES.includes(role));
	});
	const rest = lines.filter((line) => !heads.includes(line));
	/** A month open for the part and the one beside it, whose return, when it is filed, holds none of these lines. */
	const takes = (m: string, of: readonly GstLine[]) =>
		[part, alongside ?? part].every((one) => monthTakes(locks, m, one, mayPostWhenClosed, today)) &&
		!gstFiledFor(of, ledgers, m, filedGst, sourceType);
	const nextTaking = (after: string, of: readonly GstLine[]): string | undefined =>
		monthsBetween(monthPlus(after, 1), monthOf(today)).find((m) => takes(m, of));
	const books = takes(month, rest) ? month : nextTaking(month, rest);
	if (!books) return null;
	const claims = takes(books, heads) ? books : nextTaking(books, heads);
	if (!claims) return null;
	const moved = books !== month;
	return { postOn: moved ? `${books}-01` : day, moved, claimMonth: claims === books ? null : claims };
}

/**
 * A month's state for one part: its lock row's; no row means open. A locked month the Administrator reopened locks
 * itself again at the end of the day it was reopened (owner, 23 Dec 2026): from the day after `reopenedOn` the row
 * reads as locked whatever state it was given.
 */
export function periodStateOf(
	locks: readonly PeriodLock[],
	month: string,
	part: BookPart,
	today: string = istDay(new Date()),
): PeriodState {
	const lock = locks.find((row) => row.month === month && row.part === part);
	if (!lock) return 'open';
	return lock.reopenedOn && today > lock.reopenedOn ? 'locked' : lock.state;
}

/**
 * Why a month and part can't be given a state, or null when it can (audit A-14; owner, 23 Dec 2026).
 * - Leaving `locked` (to open or to closed for staff) is the Administrator's alone: `reopen_super_admin_only`.
 * - So is opening a month closed for staff, as before.
 * - A month whose GST return is filed never reopens for the sides that return shuts, not even for the Administrator:
 *   `reopen_gst_filed`.
 * - C-10: a month of a finalised year never loosens (`year_finalised`), and a month of a closed year only once the
 *   year itself was reopened (`year_closed_reopen_year_first`); after that it follows the rules above.
 */
export function lockChangeRefusal(input: {
	from: PeriodState;
	to: PeriodState;
	part: BookPart;
	month: string;
	administrator: boolean;
	filedGst: readonly FiledGstMonth[];
	/** C-10: how the month's financial year stands (core `yearStanding`); left out, the year is open. */
	year?: 'open' | 'closed' | 'finalised';
}): 'reopen_super_admin_only' | 'reopen_gst_filed' | 'year_finalised' | 'year_closed_reopen_year_first' | null {
	const leavesLocked = input.from === 'locked' && input.to !== 'locked';
	const loosens = leavesLocked || (input.to === 'open' && input.from !== 'open');
	if (loosens && input.year === 'finalised') return 'year_finalised';
	if (loosens && input.year === 'closed') return 'year_closed_reopen_year_first';
	if (leavesLocked && input.filedGst.some((f) => f.month === input.month && f.parts.includes(input.part)))
		return 'reopen_gst_filed';
	if ((leavesLocked || (input.to === 'open' && input.from !== 'open')) && !input.administrator)
		return 'reopen_super_admin_only';
	return null;
}

export interface VoucherCheckContext {
	ledgers: ReadonlyMap<string, Ledger>;
	groups: readonly AccountGroup[];
	locationIds: ReadonlySet<string>;
	locks: readonly PeriodLock[];
	/** A person typing the voucher (control ledgers refused) rather than a document posting it. */
	byHand: boolean;
	/**
	 * B6-ED3: tax ledgers an edit's tax lines post to, worked out by the API from the entry's charge line (never typed),
	 * so typed by hand is no refusal for them.
	 */
	workedOutLedgers?: ReadonlySet<string>;
	/** May post into a month closed for staff (holds accounts.lock); nobody posts into a locked month. */
	mayPostWhenClosed: boolean;
	sourceType?: string;
	/** Returns filed for a GSTIN and month, and the sides of the books each shuts (G8). */
	filedGst?: readonly FiledGstMonth[];
	/** The company's books start (Settings › Company); nothing is dated before it but the opening on its eve (V-14). */
	booksStartOn?: string | null;
	/**
	 * A-27 (second-pass review): a year-end adjustment (a count's differences booked to the closing year) dated the
	 * year's last day, posted by a holder of the year-close permission while the year is open: it may go into a month
	 * locked or closed for ordinary entries. It never carries GST (the input tax goes into the first open GST month as
	 * a voucher of its own), so the GST filing check still applies to everything else.
	 */
	yearEndAdjustment?: boolean;
}

/** The day before the books start, on which the earlier books closed: "2025-04-01" → "2025-03-31". */
export const booksEve = (booksStartOn: string): string => dayBefore(booksStartOn);

/**
 * V-18 (side point): whether a voucher's lines cancel out on every ledger at every location (cash debited and credited
 * the same ₹1 at the same place), so it moves nothing. A move between locations on one ledger does move something.
 */
export function movesNothing(
	lines: readonly Pick<JournalLine, 'ledgerId' | 'locationId' | 'debitPaise' | 'creditPaise'>[],
): boolean {
	const net = new Map<string, number>();
	for (const line of lines) {
		const key = `${line.ledgerId}@${line.locationId}`;
		net.set(key, (net.get(key) ?? 0) + line.debitPaise - line.creditPaise);
	}
	return lines.length > 0 && [...net.values()].every((paise) => paise === 0);
}

/**
 * V-14: whether a voucher's date lies before the books start. The books' eve, the day the earlier books closed, takes
 * two kinds: the opening balances (an import, or an opening entry), and the reversal of an entry older than the books,
 * so what it undoes never counts in a year of these books. Without a start day set, every date is inside the books.
 */
export function beforeBooksStart(
	voucher: {
		kind: VoucherKind;
		date: string;
		/** For a reversal, the date of the voucher it undoes. */
		undoes?: string | null;
	},
	booksStartOn: string | null | undefined,
	sourceType?: string,
): boolean {
	if (!booksStartOn || voucher.date >= booksStartOn) return false;
	const undoesOlder = !!voucher.undoes && voucher.undoes < booksStartOn;
	const onTheEve = voucher.kind === 'opening' || sourceType === 'import' || undoesOlder;
	return !(onTheEve && voucher.date === booksEve(booksStartOn));
}

export function voucherProblems(
	voucher: {
		kind: VoucherKind;
		date: string;
		reverseOn?: string | null;
		lines: readonly JournalLine[];
		/** Undoes another voucher: its sides are swapped on purpose, so the cash-side rules don't apply. */
		reversal?: boolean;
		/** The date of the voucher a reversal undoes. */
		undoes?: string | null;
	},
	context: VoucherCheckContext,
): VoucherProblem[] {
	const problems = new Set<VoucherProblem>();
	if (voucher.lines.length < 2) problems.add('empty');
	const classes: ('cash' | 'bank' | 'other')[] = [];
	for (const line of voucher.lines) {
		if (line.debitPaise > 0 && line.creditPaise > 0) problems.add('line_both_sides');
		if (line.debitPaise === 0 && line.creditPaise === 0) problems.add('line_zero');
		const ledger = context.ledgers.get(line.ledgerId);
		if (!ledger) {
			problems.add('ledger_unknown');
			continue;
		}
		if (!ledger.active) problems.add('ledger_inactive');
		if (context.byHand && !ledger.handPosting && !context.workedOutLedgers?.has(line.ledgerId))
			problems.add('ledger_not_by_hand');
		if (!context.locationIds.has(line.locationId)) problems.add('location_unknown');
		classes.push(ledgerClass(ledger, context.groups));
	}
	const totals = voucherTotals(voucher.lines);
	if (totals.debitPaise !== totals.creditPaise || totals.debitPaise === 0) problems.add('unbalanced');
	const classOf = (line: JournalLine) => {
		const ledger = context.ledgers.get(line.ledgerId);
		return ledger ? ledgerClass(ledger, context.groups) : 'other';
	};
	if (!voucher.reversal && voucher.kind === 'contra' && voucher.lines.some((line) => classOf(line) === 'other'))
		problems.add('contra_needs_cash_or_bank');
	if (
		!voucher.reversal &&
		voucher.kind === 'receipt' &&
		!voucher.lines.some((line) => line.debitPaise > 0 && classOf(line) !== 'other')
	)
		problems.add('receipt_needs_cash_or_bank_debit');
	if (
		!voucher.reversal &&
		voucher.kind === 'payment' &&
		!voucher.lines.some((line) => line.creditPaise > 0 && classOf(line) !== 'other')
	)
		problems.add('payment_needs_cash_or_bank_credit');
	if (voucher.reverseOn && voucher.reverseOn <= voucher.date) problems.add('reverse_on_before_date');
	if (beforeBooksStart(voucher, context.booksStartOn, context.sourceType)) problems.add('before_books_start');
	if (context.byHand && movesNothing(voucher.lines)) problems.add('moves_nothing');
	const part = bookPartOf(voucher.kind, classes, context.sourceType);
	const month = monthOf(voucher.date);
	const state = periodStateOf(context.locks, month, part);
	if (state === 'locked' && !context.yearEndAdjustment) problems.add('period_locked');
	// A-05, A-15: a filed return shuts the vouchers that carry its GST lines, whatever their part of the books.
	if (gstFiledFor(voucher.lines, context.ledgers, month, context.filedGst ?? [], context.sourceType))
		problems.add('gst_filed');
	if (state === 'closed_for_staff' && !context.mayPostWhenClosed && !context.yearEndAdjustment)
		problems.add('period_closed_for_staff');
	return [...problems];
}

/** The lines that undo a voucher: every debit becomes a credit and back (a reversal is its own voucher). */
export function reversalLines(voucher: Pick<JournalVoucher, 'lines'>): JournalLine[] {
	return voucher.lines.map((line) => ({ ...line, debitPaise: line.creditPaise, creditPaise: line.debitPaise }));
}

export interface StatementLine {
	voucherId: string;
	number: string;
	kind: VoucherKind;
	date: string;
	narration: string;
	locationId: string;
	debitPaise: number;
	creditPaise: number;
}

/** Q2: the opening balance, each entry with its running balance (debit positive), and the closing. */
export function ledgerStatement(
	openingPaise: number,
	lines: readonly StatementLine[],
): { rows: AccountStatementRow[]; debitPaise: number; creditPaise: number; closingPaise: number } {
	const sorted = [...lines].sort((a, b) => a.date.localeCompare(b.date) || a.number.localeCompare(b.number));
	let balance = openingPaise;
	const rows = sorted.map((line) => {
		balance += line.debitPaise - line.creditPaise;
		return { ...line, balancePaise: balance };
	});
	const totals = voucherTotals(sorted);
	return { rows, ...totals, closingPaise: balance };
}

/** Months from one to another inclusive ("2026-04" … "2027-03"). */
export function monthsBetween(from: string, to: string): string[] {
	const months: string[] = [];
	let [year, month] = from.split('-').map(Number) as [number, number];
	const [endYear, endMonth] = to.split('-').map(Number) as [number, number];
	while (year < endYear || (year === endYear && month <= endMonth)) {
		months.push(`${year}-${String(month).padStart(2, '0')}`);
		month += 1;
		if (month > 12) {
			month = 1;
			year += 1;
		}
		if (months.length > 240) break;
	}
	return months;
}
