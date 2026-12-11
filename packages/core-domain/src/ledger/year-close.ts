/**
 * Closing a financial year (accounts brief T3). Pure: the ten checks from facts gathered across the books, whether the
 * closing entries or the close itself may go ahead, and the closing voucher's lines: each income and expense ledger's
 * movement for the year taken back to nothing at each location, the difference (the year's profit or loss) to the
 * Profit and loss account. Year-closing lines never count in balances, so every report reads the year as it was.
 */

import { appropriationLedgerIds } from './profit-share';
import { rolesOf } from './roles';

export const YEAR_CLOSE_KEYS = [
	'cash',
	'banks',
	'stock_count',
	'transfers',
	'depreciation',
	'payroll',
	'gst',
	'suspense',
	'accruals',
	'closing',
] as const;
export type YearCloseKey = (typeof YEAR_CLOSE_KEYS)[number];
export type YearCloseState = 'ok' | 'attention' | 'warning' | 'not_in_use';

export interface YearCloseCheck {
	key: YearCloseKey;
	state: YearCloseState;
	/** What is still open (or done, for "n of m" checks). */
	count: number;
	of: number | null;
	amountPaise: number | null;
}

/** What the books say at the year's end; null where that part of the software isn't in use. */
export interface YearCloseFacts {
	cashOpen: number | null;
	banks: { total: number; reconciled: number } | null;
	/** Year-end counts posted and still open, and (SC2) warehouse locations no posted count covers. */
	stockCount: { posted: number; open: number; uncounted?: number } | null;
	transfersOpen: number | null;
	depreciationDue: number | null;
	/**
	 * Null when payroll isn't in use or nobody was on the rolls; otherwise the months someone was on the rolls whose run
	 * isn't posted (C-19: every month, not only March).
	 */
	payrollOpen: number | null;
	gst: { needed: number; filed: number } | null;
	suspensePaise: number;
	suspenseCarried: boolean;
	accrualsConfirmed: boolean;
	closing: 'none' | 'posted' | 'stale';
}

const open = (key: YearCloseKey, count: number | null): YearCloseCheck =>
	count === null
		? { key, state: 'not_in_use', count: 0, of: null, amountPaise: null }
		: { key, state: count ? 'attention' : 'ok', count, of: null, amountPaise: null };

const outOf = (key: YearCloseKey, part: { done: number; of: number } | null): YearCloseCheck =>
	part === null
		? { key, state: 'not_in_use', count: 0, of: null, amountPaise: null }
		: { key, state: part.done >= part.of ? 'ok' : 'attention', count: part.done, of: part.of, amountPaise: null };

/** T3: the ten checks, as drawn. Suspense left over is a warning to settle or carry with a note, never a block. */
export function yearCloseChecks(f: YearCloseFacts): YearCloseCheck[] {
	const stock = f.stockCount;
	return [
		open('cash', f.cashOpen),
		outOf('banks', f.banks && { done: f.banks.reconciled, of: f.banks.total }),
		stock === null
			? open('stock_count', null)
			: {
					// Counts still open, out of the year-end counts posted.
					key: 'stock_count',
					state: stock.posted > 0 && stock.open + (stock.uncounted ?? 0) === 0 ? 'ok' : 'attention',
					count: stock.open + (stock.uncounted ?? 0),
					of: stock.posted,
					amountPaise: null,
				},
		open('transfers', f.transfersOpen),
		open('depreciation', f.depreciationDue),
		open('payroll', f.payrollOpen),
		outOf('gst', f.gst && { done: f.gst.filed, of: f.gst.needed }),
		{
			key: 'suspense',
			state: f.suspensePaise === 0 || f.suspenseCarried ? 'ok' : 'warning',
			count: 0,
			of: null,
			amountPaise: f.suspensePaise,
		},
		open('accruals', f.accrualsConfirmed ? 0 : 1),
		{
			key: 'closing',
			state: f.closing === 'posted' ? 'ok' : 'attention',
			count: f.closing === 'stale' ? 1 : 0,
			of: null,
			amountPaise: null,
		},
	];
}

/**
 * C-19: the months of a year (`2026-04` …) in which someone was on the rolls: joined by the month's last day and not
 * gone before its first.
 */
export function payrollMonths(
	months: readonly string[],
	staff: readonly { joinedOn: string; leftOn: string | null }[],
): string[] {
	// Any real day of a month sorts at or before its "31st".
	return months.filter((month) =>
		staff.some((e) => e.joinedOn <= `${month}-31` && (!e.leftOn || e.leftOn >= `${month}-01`)),
	);
}

/**
 * V-17: a count the year-end tick takes: of everything (not a list of items, categories or last time's differences),
 * with every line that held stock at the start counted. A stocked line left uncounted was taken as no difference, so
 * the location was not counted in full; a line that held nothing needs no counting (no one types 0 for every empty
 * item of the catalogue). Without its lines read (`lines` empty), only a count with every line counted is full.
 */
export function fullCount(count: {
	scope: { kind: string };
	totals: { skus: number; counted: number };
	lines: readonly { atStart: number | null; counted: number | null }[];
}): boolean {
	if (count.scope.kind !== 'all') return false;
	if (count.totals.counted >= count.totals.skus) return true;
	return count.lines.length > 0 && count.lines.every((line) => line.counted !== null || !line.atStart);
}

/** The year-end count window: from this day of the year's last month to this many days after the year ends. */
export interface YearEndCountWindow {
	fromDayOfLastMonth: number;
	daysAfterYearEnd: number;
}

/**
 * The year-end count window's default as dated data (owner lock, 12 Dec 2026: company practice with a professional
 * default is a company setting whose default is data). A change is a new entry, never a code change.
 */
export const YEAR_END_COUNT_DEFAULTS: readonly (YearEndCountWindow & {
	from: string;
	to: string | null;
	source: string;
})[] = [
	{
		from: '2000-04-01',
		to: null,
		fromDayOfLastMonth: 1,
		daysAfterYearEnd: 15,
		source:
			'ICAI SA 501 (attendance at the physical count at or near the year end; a count at another date with the ' +
			'movements worked back) and the company’s practice. To be confirmed by the CA.',
	},
];

/**
 * A year's (`2026-27`) count window: the company's own setting (Settings › Inventory) when it has one, else the
 * default in force on the year's last day.
 */
export function yearEndCountWindow(
	label: string,
	setting: YearEndCountWindow | null | undefined,
	defaults: readonly (YearEndCountWindow & { from: string; to: string | null })[] = YEAR_END_COUNT_DEFAULTS,
): { from: string; to: string } {
	const { to, months } = yearSpan(label);
	const sorted = [...defaults].sort((a, b) => a.from.localeCompare(b.from));
	const rule =
		setting ??
		sorted.find((d) => d.from <= to && (d.to === null || to <= d.to)) ??
		(sorted[0] as YearEndCountWindow);
	const after = new Date(Date.parse(`${to}T00:00:00Z`) + rule.daysAfterYearEnd * 86_400_000);
	return {
		from: `${months[11] as string}-${String(rule.fromDayOfLastMonth).padStart(2, '0')}`,
		to: after.toISOString().slice(0, 10),
	};
}

/** V-15: how a bank account stands at a year's end. */
export type BankYearState = 'left_out' | 'reconciled' | 'confirmed' | 'open';

/**
 * V-15, B-07: a bank account at a year's end. An account switched off with nothing in it is left out. It is
 * reconciled when its statement has lines inside the year, reaches the year's last day, and every line of the year is
 * accepted; or confirmed when the accountant's statement balance on that day agrees with the books (an idle account,
 * a fixed deposit, an unused overdraft) and every line of the year it has is accepted. Otherwise it is open.
 */
export function bankYearState(input: {
	active: boolean;
	/** The bank's ledger on the year's last day, debit positive. */
	booksPaise: number;
	/** The statement's last day, and its lines inside the year (read only when they count). */
	lastStatementOn: string | null;
	lines: readonly { status: string }[];
	yearEnd: string;
	/** The statement balance on the year's last day as the accountant confirmed it (money in the account positive). */
	confirmedPaise: number | null;
}): BankYearState {
	if (!input.active && input.booksPaise === 0) return 'left_out';
	const accepted = input.lines.every((line) => line.status === 'accepted');
	if (accepted && input.lines.length > 0 && (input.lastStatementOn ?? '') >= input.yearEnd) return 'reconciled';
	if (accepted && input.confirmedPaise === input.booksPaise) return 'confirmed';
	return 'open';
}

/**
 * DT-06: why a year can't be worked on (its checks confirmed, its closing entries posted, closed): it ended before
 * the books start, or it hasn't reached its last day yet. Null when it may.
 */
export function yearRefusal(label: string, booksStartOn: string | null, today: string): string | null {
	const { to } = yearSpan(label);
	if (booksStartOn && to < booksStartOn) return 'year_before_books';
	if (today < to) return 'year_not_over';
	return null;
}

/**
 * V-18: balances with a voucher's lines taken back out (debit positive), at the locations read (all when none are
 * named), so the year's last day reads as before its profit was moved.
 */
export function withoutVoucher(
	balances: Readonly<Record<string, number>>,
	lines: readonly { ledgerId: string; locationId: string; debitPaise: number; creditPaise: number }[],
	locationIds: readonly string[],
): Record<string, number> {
	const out: Record<string, number> = { ...balances };
	for (const line of lines)
		if (!locationIds.length || locationIds.includes(line.locationId))
			out[line.ledgerId] = (out[line.ledgerId] ?? 0) - line.debitPaise + line.creditPaise;
	return out;
}

/** How many of the ten are done: ok, or not in use. */
export function yearCloseDone(checks: readonly YearCloseCheck[]): number {
	return checks.filter((c) => c.state === 'ok' || c.state === 'not_in_use').length;
}

/**
 * The closing entries may be posted once every other check is done (a suspense warning may stand); the year may be
 * closed and locked once the closing entries are posted and up to date too.
 */
export function yearCloseReady(checks: readonly YearCloseCheck[], step: 'closing_entries' | 'close'): boolean {
	return checks.filter((c) => step === 'close' || c.key !== 'closing').every((c) => c.state !== 'attention');
}

interface ChartLike {
	groups: readonly {
		id: string;
		parentId: string | null;
		nature: string;
		systemKey?: string | null;
		roles?: readonly string[];
	}[];
	ledgers: readonly { id: string; groupId: string }[];
}

export interface ClosingLine {
	ledgerId: string;
	locationId: string;
	debitPaise?: number;
	creditPaise?: number;
}

/**
 * The closing voucher's lines from each location's balances at the year's end and the year before (debit positive):
 * every income and expense ledger's movement for the year reversed, the net to the Profit and loss account.
 * Returns the lines and the year's profit (positive) or loss (negative).
 */
export function closingLines(
	chart: ChartLike,
	byLocation: Readonly<
		Record<string, { closing: Readonly<Record<string, number>>; opening: Readonly<Record<string, number>> }>
	>,
	profitAndLossLedgerId: string,
): { lines: ClosingLine[]; profitPaise: number } {
	const groups = new Map(chart.groups.map((g) => [g.id, g]));
	const nominal = chart.ledgers.filter((l) => {
		const nature = groups.get(l.groupId)?.nature;
		return nature === 'income' || nature === 'expense';
	});
	const lines: ClosingLine[] = [];
	let profitPaise = 0;
	for (const [locationId, at] of Object.entries(byLocation)) {
		let net = 0;
		for (const ledger of nominal) {
			const moved = (at.closing[ledger.id] ?? 0) - (at.opening[ledger.id] ?? 0);
			if (!moved) continue;
			net += moved;
			lines.push(
				moved > 0
					? { ledgerId: ledger.id, locationId, creditPaise: moved }
					: { ledgerId: ledger.id, locationId, debitPaise: -moved },
			);
		}
		if (!net) continue;
		// Expenses above income (net debit) is a loss: the Profit and loss account takes the debit.
		lines.push(
			net > 0
				? { ledgerId: profitAndLossLedgerId, locationId, debitPaise: net }
				: { ledgerId: profitAndLossLedgerId, locationId, creditPaise: -net },
		);
		profitPaise -= net;
	}
	return { lines, profitPaise };
}

/** Whether a posted closing voucher still matches the year: the same amount on every ledger at every location. */
export function closingStale(posted: readonly ClosingLine[], wanted: readonly ClosingLine[]): boolean {
	const key = (l: ClosingLine) => `${l.ledgerId}@${l.locationId}`;
	const sum = (lines: readonly ClosingLine[]) => {
		const out = new Map<string, number>();
		for (const l of lines) out.set(key(l), (out.get(key(l)) ?? 0) + (l.debitPaise ?? 0) - (l.creditPaise ?? 0));
		return out;
	};
	const a = sum(posted);
	const b = sum(wanted);
	if (a.size !== b.size) return true;
	for (const [k, v] of a) if (b.get(k) !== v) return true;
	return false;
}

/** The financial year a label names: its first and last day and its twelve months (`2026-27`). */
export function yearSpan(label: string): { from: string; to: string; months: string[] } {
	const start = Number(label.slice(0, 4));
	const months = Array.from({ length: 12 }, (_, i) => {
		const month = ((3 + i) % 12) + 1;
		return `${month >= 4 ? start : start + 1}-${String(month).padStart(2, '0')}`;
	});
	return { from: `${start}-04-01`, to: `${start + 1}-03-31`, months };
}

/**
 * Each location's profit for the year before any sharing (YC1): what the closing entries would take to the profit and
 * loss account with the appropriation ledgers left out, so a posted sharing never changes the profit it shared.
 */
export function profitByLocation(
	chart: ChartLike,
	byLocation: Readonly<
		Record<string, { closing: Readonly<Record<string, number>>; opening: Readonly<Record<string, number>> }>
	>,
	profitAndLossLedgerId: string,
): Record<string, number> {
	const shared = appropriationLedgerIds(chart);
	const { lines } = closingLines(
		{ groups: chart.groups, ledgers: chart.ledgers.filter((l) => !shared.has(l.id)) },
		byLocation,
		profitAndLossLedgerId,
	);
	const out: Record<string, number> = {};
	for (const line of lines)
		if (line.ledgerId === profitAndLossLedgerId)
			out[line.locationId] = (line.creditPaise ?? 0) - (line.debitPaise ?? 0);
	return out;
}

interface FigureLedger {
	id: string;
	nature: string;
	systemKey: string | null;
	roles?: readonly string[];
}

const nominal = (ledger: FigureLedger): boolean => ledger.nature === 'income' || ledger.nature === 'expense';

/**
 * Balances as a year's reports read them (debit positive): every earlier year's profit, which the closing entries never
 * move in balances, carried into the profit and loss account. `opening` is the balances on the year's eve.
 */
export function withProfitCarried(
	ledgers: readonly FigureLedger[],
	closing: Readonly<Record<string, number>>,
	opening: Readonly<Record<string, number>>,
): Record<string, number> {
	const pl = ledgers.find((l) => rolesOf(l).includes('profit_and_loss'));
	const carried = ledgers.filter(nominal).reduce((sum, l) => sum + (opening[l.id] ?? 0), 0);
	if (!pl || !carried) return { ...closing };
	return { ...closing, [pl.id]: (closing[pl.id] ?? 0) + carried };
}

/** A trial balance's figures for a day in a year: income and expense for the year so far, earlier profit carried. */
export function yearFigures(
	ledgers: readonly FigureLedger[],
	closing: Readonly<Record<string, number>>,
	opening: Readonly<Record<string, number>>,
): Record<string, number> {
	const out = withProfitCarried(ledgers, closing, opening);
	for (const ledger of ledgers.filter(nominal))
		out[ledger.id] = (closing[ledger.id] ?? 0) - (opening[ledger.id] ?? 0);
	return out;
}
