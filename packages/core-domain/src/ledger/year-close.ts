/**
 * Closing a financial year (accounts brief T3). Pure: the ten checks from facts gathered across the books, whether the
 * closing entries or the close itself may go ahead, and the closing voucher's lines: each income and expense ledger's
 * movement for the year taken back to nothing at each location, the difference (the year's profit or loss) to the
 * Profit and loss account. Year-closing lines never count in balances, so every report reads the year as it was.
 */

import { placeIn, type PlaceSet } from '../locations/location-rules';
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
	/**
	 * Full counts that settle the year, counts around its end still open, and (SC2, A-27) warehouses whose year-end
	 * stock nothing settles yet (no full count near enough or accepted, no cycle counts covering them, no not-counted
	 * note). Null where no warehouse keeps stock.
	 */
	stockCount: { posted: number; open: number; uncounted: number } | null;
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
					// Counts still open and warehouses not settled, beside the full counts that settle the year.
					key: 'stock_count',
					state: stock.open + stock.uncounted === 0 ? 'ok' : 'attention',
					count: stock.open + stock.uncounted,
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
 * the books start, or it hasn't reached its last day (`yearEnd`, from the company's financial-year setting) yet. Null
 * when it may.
 */
export function yearRefusal(yearEnd: string, booksStartOn: string | null, today: string): string | null {
	if (booksStartOn && yearEnd < booksStartOn) return 'year_before_books';
	if (today < yearEnd) return 'year_not_over';
	return null;
}

/**
 * A financial year's first and last day and its months (`2026-27` …), for a year that starts on the 1st of
 * `startMonth`: the company's own setting (Settings › Company, "Financial year starts in"), never assumed here.
 */
export function financialYearSpan(label: string, startMonth: number): { from: string; to: string; months: string[] } {
	const start = Number(label.slice(0, 4));
	const months = Array.from({ length: 12 }, (_, i) => {
		const index = startMonth - 1 + i;
		return `${start + Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}`;
	});
	const [y, m] = (months[11] as string).split('-').map(Number) as [number, number];
	return { from: `${months[0]}-01`, to: new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10), months };
}

/**
 * V-18: balances with a voucher's lines taken back out (debit positive), at the locations read (every location, or
 * exactly these: the same two-way set the balances were read with), so the year's last day reads as before its
 * profit was moved.
 */
export function withoutVoucher(
	balances: Readonly<Record<string, number>>,
	lines: readonly { ledgerId: string; locationId: string; debitPaise: number; creditPaise: number }[],
	locations: PlaceSet,
): Record<string, number> {
	const out: Record<string, number> = { ...balances };
	for (const line of lines)
		if (placeIn(locations, line.locationId))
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
