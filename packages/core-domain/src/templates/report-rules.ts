import type {
	AccountGroup,
	AccountsTemplate,
	Ledger,
	ReportLine,
	ReportPreviewRow,
	ReportSource,
	ReportTemplateContent,
} from '@saha-textile/contracts';

import { rolesOf } from '../ledger/roles';
import { withProfitCarried } from '../ledger/year-close';
import { FIRST_USE_ROLES } from './first-use-roles';
import { chartFor, kindsOf } from './rules';

/** The lines in tree order with their depth: a line whose parent is missing sits at the top; a loop is left out. */
export function reportOrder(lines: readonly ReportLine[]): { line: ReportLine; depth: number }[] {
	const keys = new Set(lines.map((line) => line.key));
	const order: { line: ReportLine; depth: number }[] = [];
	const seen = new Set<string>();
	const walk = (parent: string | null, depth: number): void => {
		const under = lines.filter((line) =>
			parent === null ? line.parentKey === null || !keys.has(line.parentKey) : line.parentKey === parent,
		);
		for (const line of under) {
			if (seen.has(line.key)) continue;
			seen.add(line.key);
			order.push({ line, depth });
			walk(line.key, depth + 1);
		}
	};
	walk(null, 0);
	return order;
}

/**
 * AT6's publishing checks: line keys are unique, every parent exists and no line sits under itself; for each kind the
 * report applies to, every source is in the chart that kind opens (a role someone plays, a group or a ledger by key).
 */
export function reportProblems(
	template: Pick<AccountsTemplate, 'code' | 'appliesTo'>,
	content: ReportTemplateContent,
	library: readonly AccountsTemplate[],
): string[] {
	const problems = new Set<string>();
	const keys = new Set<string>();
	for (const line of content.lines) {
		if (keys.has(line.key)) problems.add(`template_duplicate_key:${line.key}`);
		keys.add(line.key);
	}
	for (const line of content.lines)
		if (line.parentKey !== null && !keys.has(line.parentKey)) problems.add(`template_unknown_parent:${line.key}`);
	const placed = new Set(reportOrder(content.lines).map((row) => row.line.key));
	for (const line of content.lines) if (!placed.has(line.key)) problems.add(`template_report_cycle:${line.key}`);
	const sources = content.lines.flatMap((line) => [...line.sources, ...(line.except ?? [])]);
	if (!sources.length) return [...problems];
	for (const kind of kindsOf(template)) {
		let chart: ReturnType<typeof chartFor>;
		try {
			chart = chartFor(kind, [...library], template.code, []);
		} catch (error) {
			problems.add((error as Error).message);
			continue;
		}
		const groups = new Set(chart.groups.map((group) => group.id));
		const ledgers = new Set(chart.ledgers.map((ledger) => ledger.id));
		const roles = new Set([
			...FIRST_USE_ROLES,
			...[...chart.groups, ...chart.ledgers].flatMap((holder) => rolesOf(holder)),
		]);
		// A catch-all names the group whose unread ledgers it takes.
		const known = { role: roles, group: groups, ledger: ledgers, rest: groups };
		for (const source of sources)
			if (!known[source.kind].has(source.key)) problems.add(`template_report_source:${source.key}:${kind}`);
	}
	return [...problems];
}

/** The company's books as a report reads them. */
export interface ReportBooks {
	groups: readonly AccountGroup[];
	ledgers: readonly Ledger[];
}

/** One column's balances (paise, debit positive): on its last day, and on the day before its year began. */
export interface ReportColumn {
	closing: Readonly<Record<string, number>>;
	opening: Readonly<Record<string, number>>;
}

const PERIOD = new Set(['income', 'expense']);
const CREDIT = new Set(['liability', 'equity', 'income']);
/** What a balance sheet holds: every ledger of these natures belongs on one of its lines. */
const BALANCE_SHEET = new Set(['asset', 'liability', 'equity']);

/** The groups given and every group under them, by id. */
function groupsUnder(roots: readonly AccountGroup[], books: ReportBooks): Set<string> {
	const ids = new Set(roots.map((group) => group.id));
	for (let grown = true; grown;) {
		grown = false;
		for (const group of books.groups)
			if (group.parentId !== null && ids.has(group.parentId) && !ids.has(group.id)) {
				ids.add(group.id);
				grown = true;
			}
	}
	return ids;
}

/** The groups a source names: a group by its key, or every group playing a role. */
function sourceGroups(source: ReportSource, books: ReportBooks): AccountGroup[] {
	if (source.kind === 'group') return books.groups.filter((group) => group.systemKey === source.key);
	return source.kind === 'role' ? books.groups.filter((group) => rolesOf(group).includes(source.key)) : [];
}

/**
 * The ledgers a source adds up in this company's books, or null when the books have nothing by that key. A catch-all
 * (`rest`) adds up nothing by itself: what it takes depends on every other line (`restOf`).
 */
function ledgersOf(source: ReportSource, books: ReportBooks): Ledger[] | null {
	if (source.kind === 'rest') return null;
	const under = (roots: readonly AccountGroup[]): Ledger[] => {
		const ids = groupsUnder(roots, books);
		return books.ledgers.filter((ledger) => ids.has(ledger.groupId));
	};
	if (source.kind === 'ledger') {
		const found = books.ledgers.filter((ledger) => ledger.systemKey === source.key);
		return found.length ? found : null;
	}
	const groups = sourceGroups(source, books);
	if (source.kind === 'group') return groups.length ? under(groups) : null;
	const direct = books.ledgers.filter((ledger) => rolesOf(ledger).includes(source.key));
	return direct.length || groups.length ? [...direct, ...under(groups)] : null;
}

/** A ledger's figure in a column: the year's movement for income and expense, the closing balance for the rest. */
function figure(ledger: Ledger, column: ReportColumn): number {
	const closing = column.closing[ledger.id] ?? 0;
	return PERIOD.has(ledger.nature) ? closing - (column.opening[ledger.id] ?? 0) : closing;
}

/** The top group a ledger sits under (Indirect expenses for a petty expense head, say). */
function topGroupOf(ledger: Ledger, groups: readonly AccountGroup[]): string {
	const byId = new Map(groups.map((group) => [group.id, group]));
	const seen = new Set<string>();
	let at = ledger.groupId;
	// Up through the parents while there is one in the books; a chart that loops stops where it would come round.
	for (let up = byId.get(at); up?.parentId && byId.has(up.parentId) && !seen.has(up.parentId); up = byId.get(at)) {
		seen.add(at);
		at = up.parentId;
	}
	return at;
}

/**
 * Owner, 29 Nov 2026: a statement that adds up the year's profit on one line (a line reading every income and expense
 * ledger the report reads) lists each income and expense ledger on another of its lines whenever it lists any ledger of
 * that ledger's top group there. The company profit and loss names its other expenses one by one, so a ledger someone
 * adds under Indirect expenses would be in the profit and on no line above it: one that moved this year is named.
 */
function notItemised(own: Map<string, Map<string, Ledger>>, books: ReportBooks, column: ReportColumn): string[] {
	const period = (ledger: Ledger) => PERIOD.has(ledger.nature);
	const lines = [...own.values()];
	const read = new Set(lines.flatMap((found) => [...found.values()].filter(period).map((ledger) => ledger.id)));
	const total = (found: Map<string, Ledger>) => read.size > 0 && [...read].every((id) => found.has(id));
	if (!lines.some(total)) return [];
	const listed = new Set(
		lines
			.filter((found) => !total(found))
			.flatMap((found) => [...found.values()].filter(period).map((ledger) => ledger.id)),
	);
	const itemised = new Set(
		books.ledgers.filter((ledger) => listed.has(ledger.id)).map((ledger) => topGroupOf(ledger, books.groups)),
	);
	return books.ledgers
		.filter(
			(ledger) =>
				period(ledger) &&
				!listed.has(ledger.id) &&
				itemised.has(topGroupOf(ledger, books.groups)) &&
				figure(ledger, column) !== 0,
		)
		.map((ledger) => `report_ledger_not_itemised:${ledger.name}`);
}

/** Money ledgers: cash in hand and bank accounts, by the roles their groups (or they) play. */
const MONEY_ROLES = ['cash_in_hand', 'bank_accounts'] as const;

/**
 * Statements brief v2 (owner, 7 Dec 2026): a cash or bank ledger with a credit balance on a column's day is money
 * owed to the bank, never negative money. It leaves the line that reads it and is counted on the first line that reads
 * the bank overdraft group (Borrowings, Short-term borrowings), as a bank overdraft; in a layout with no such line it
 * stays where it is. The layout itself is untouched: this is how any layout's lines are added up.
 */
function overdraftLine(order: readonly { line: ReportLine }[], books: ReportBooks): ReportLine | null {
	const overdraft = groupsUnder(
		books.groups.filter((group) => rolesOf(group).includes('bank_od')),
		books,
	);
	if (!overdraft.size) return null;
	const reaches = (source: ReportSource) =>
		[...groupsUnder(sourceGroups(source, books), books)].some((id) => overdraft.has(id));
	return order.find(({ line }) => line.sources.some(reaches))?.line ?? null;
}

/**
 * AT6 "Preview with this company": every line in tree order with its figure for this year and, when the report shows
 * it, the year before. A line adds up its own sources and the lines under it (each ledger once) and reads credit
 * balances as positive when it holds any liability, equity or income. With a note per line, each line lists its own
 * ledgers. Sources the books don't have are named, never guessed. An overdrawn cash or bank ledger is counted on the
 * bank overdraft line for that column (see `overdraftLine`).
 */
export function reportRows(
	content: ReportTemplateContent,
	books: ReportBooks,
	thisYearBalances: ReportColumn,
	lastYearBalances: ReportColumn | null,
): { rows: ReportPreviewRow[]; problems: string[] } {
	// Earlier years' profit, never moved in balances by the closing entries, sits in the profit and loss account.
	const carry = (column: ReportColumn): ReportColumn => ({
		closing: withProfitCarried(books.ledgers, column.closing, column.opening),
		opening: column.opening,
	});
	const thisYear = carry(thisYearBalances);
	const lastYear = lastYearBalances && carry(lastYearBalances);
	const problems = new Set<string>();
	const own = new Map<string, Map<string, Ledger>>();
	for (const line of content.lines) {
		const found = own.get(line.key) ?? new Map<string, Ledger>();
		for (const source of line.sources) {
			if (source.kind === 'rest') continue;
			const ledgers = ledgersOf(source, books);
			// A role made at first use (FIRST_USE_ROLES) that no ledger plays yet holds nothing: it is not missing.
			if (!ledgers && !(source.kind === 'role' && FIRST_USE_ROLES.has(source.key)))
				problems.add(`report_source_unknown:${source.kind}:${source.key}`);
			for (const ledger of ledgers ?? []) found.set(ledger.id, ledger);
		}
		// E9: what the line leaves to another line (Other expenses leaves Prior-period items to their own).
		for (const source of line.except ?? [])
			for (const ledger of ledgersOf(source, books) ?? []) found.delete(ledger.id);
		own.set(line.key, found);
	}
	// A-25: each heading's catch-all takes the ledgers under its group that no line reads by name, role or group, in
	// the layout's order (a ledger two catch-alls reach goes to the first). They are named in the line's note.
	// A line that adds up the whole year's profit (it reads every income and expense ledger the report reads) is a
	// total, not a place a ledger is shown: what only it reads is still the catch-all's to take.
	const caught = new Set<string>();
	const inProfit = new Set(
		[...own.values()].flatMap((found) =>
			[...found.values()].filter((ledger) => PERIOD.has(ledger.nature)).map((ledger) => ledger.id),
		),
	);
	const addsUpProfit = (found: Map<string, Ledger>) =>
		inProfit.size > 0 && [...inProfit].every((id) => found.has(id));
	const claimed = new Set(
		[...own.values()].filter((found) => !addsUpProfit(found)).flatMap((found) => [...found.keys()]),
	);
	for (const line of content.lines)
		for (const source of line.sources) {
			if (source.kind !== 'rest') continue;
			const roots = books.groups.filter((group) => group.systemKey === source.key);
			if (!roots.length) {
				problems.add(`report_source_unknown:${source.kind}:${source.key}`);
				continue;
			}
			const under = groupsUnder(roots, books);
			const left = new Set((line.except ?? []).flatMap((s) => (ledgersOf(s, books) ?? []).map((l) => l.id)));
			for (const ledger of books.ledgers)
				if (under.has(ledger.groupId) && !claimed.has(ledger.id) && !left.has(ledger.id)) {
					(own.get(line.key) as Map<string, Ledger>).set(ledger.id, ledger);
					claimed.add(ledger.id);
					caught.add(ledger.id);
				}
		}
	// Brief 26 B13: a report that holds balance-sheet ledgers holds them all. One with a balance that no line reads (a
	// ledger made straight under Current liabilities, say) is named, so the statement never silently fails to balance.
	const read = new Set([...own.values()].flatMap((found) => [...found.keys()]));
	if (books.ledgers.some((ledger) => read.has(ledger.id) && BALANCE_SHEET.has(ledger.nature)))
		for (const ledger of books.ledgers)
			if (BALANCE_SHEET.has(ledger.nature) && !read.has(ledger.id) && figure(ledger, thisYear) !== 0)
				problems.add(`report_ledger_left_out:${ledger.name}`);
	for (const problem of notItemised(own, books, thisYear)) problems.add(problem);
	const order = reportOrder(content.lines);
	const target = overdraftLine(order, books);
	const money = new Set(
		MONEY_ROLES.flatMap((role) => (ledgersOf({ kind: 'role', key: role }, books) ?? []).map((ledger) => ledger.id)),
	);
	// The money ledgers overdrawn on a column's day that some other line reads: counted on the overdraft line instead.
	const overdrawn = (column: ReportColumn): Set<string> =>
		target
			? new Set(
					books.ledgers
						.filter(
							(ledger) =>
								money.has(ledger.id) &&
								read.has(ledger.id) &&
								!(own.get(target.key) as Map<string, Ledger>).has(ledger.id) &&
								figure(ledger, column) < 0,
						)
						.map((ledger) => ledger.id),
				)
			: new Set();
	const away = { thisYear: overdrawn(thisYear), lastYear: lastYear ? overdrawn(lastYear) : new Set<string>() };
	const byId = new Map(books.ledgers.map((ledger) => [ledger.id, ledger]));
	/** A line's own ledgers in a column: less what is overdrawn elsewhere, plus, on the overdraft line, what is. */
	const ownIn = (key: string, moved: ReadonlySet<string>): Map<string, Ledger> => {
		const found = new Map([...(own.get(key) as Map<string, Ledger>)].filter(([id]) => !moved.has(id)));
		if (key === target?.key) for (const id of moved) found.set(id, byId.get(id) as Ledger);
		return found;
	};
	const all = (key: string, moved: ReadonlySet<string>): Map<string, Ledger> => {
		const ledgers = ownIn(key, moved);
		for (const row of order)
			if (row.line.parentKey === key) for (const [id, l] of all(row.line.key, moved)) ledgers.set(id, l);
		return ledgers;
	};
	// The overdraft line and the lines above it read credit as positive, whatever their ledgers are today.
	const holdsOverdraft = new Set<string>();
	for (let at: ReportLine | undefined = target ?? undefined; at;) {
		holdsOverdraft.add(at.key);
		const parentKey: string | null = at.parentKey;
		at = content.lines.find((l) => l.key === parentKey && !holdsOverdraft.has(l.key));
	}
	const rows = order.map(({ line, depth }) => {
		const ledgers = [...all(line.key, new Set()).values()];
		const side: 'debit' | 'credit' =
			holdsOverdraft.has(line.key) || ledgers.some((ledger) => CREDIT.has(ledger.nature)) ? 'credit' : 'debit';
		const shown = (paise: number): number => (side === 'credit' ? 0 - paise : paise);
		const sum = (column: ReportColumn, moved: ReadonlySet<string>) =>
			[...all(line.key, moved).values()].reduce((total, ledger) => total + figure(ledger, column), 0);
		const listed = new Map(own.get(line.key));
		const overdrafts = line.key === target?.key ? [...away.thisYear, ...away.lastYear] : [];
		const noted = [
			...overdrafts.filter((id, at) => overdrafts.indexOf(id) === at).map((id) => byId.get(id) as Ledger),
			...listed.values(),
		];
		// Worked out once for the line: a chart of thousands of ledgers has thousands on one.
		const [heldNow, heldBefore] = [ownIn(line.key, away.thisYear), ownIn(line.key, away.lastYear)];
		const inLine = (ledger: Ledger, column: ReportColumn, held: ReadonlyMap<string, Ledger>) =>
			held.has(ledger.id) ? shown(figure(ledger, column)) : 0;
		return {
			key: line.key,
			label: line.label,
			depth,
			side,
			thisYearPaise: shown(sum(thisYear, away.thisYear)),
			lastYearPaise: lastYear ? shown(sum(lastYear, away.lastYear)) : null,
			// A-25: what a catch-all caught is always named, one ledger a row, so a misplaced ledger is seen; a debit
			// balance caught under liabilities (or a credit one under assets) shows there with its sign, never netted.
			ledgers: noted
				.filter((ledger) => content.notes || caught.has(ledger.id))
				.map((ledger) => ({
					id: ledger.id,
					name: ledger.name,
					overdraft: overdrafts.includes(ledger.id),
					...(caught.has(ledger.id) ? { caught: true } : {}),
					thisYearPaise: inLine(ledger, thisYear, heldNow),
					lastYearPaise: lastYear ? inLine(ledger, lastYear, heldBefore) : null,
				})),
		};
	});
	return { rows, problems: [...problems] };
}
