import type { CashExplained, CashSettlement, CashSettlementHow, CashSheet } from '@saha-textile/contracts';

import { istDay } from '../days/days';
import type { CashLedgerRef, CashPostingLine } from './cash-rules';

/**
 * Cash entered for a day whose cash sheet is closed already (developer, 26 Dec 2026). A sheet knows only what was short
 * or over when it was counted, never why. An entry of that day made later explains a part of it: a receipt what was
 * over, a payment what was short. What the entry explains needs no settling any more, and where a manager had only
 * absorbed it (written off, held in suspense) that much is turned back. The counted cash never changes.
 *
 * Amounts are signed paise throughout: below nothing is short, above it over, and an entry counts as cash in less out.
 */

/** Settlements that only took the difference in; the others name what had happened, and stand. */
const ABSORBS: ReadonlySet<CashSettlementHow> = new Set([
	'write_off',
	'theft',
	'counterfeit',
	'excess_suspense',
	'auto_accepted',
]);

type Closed = Pick<CashSheet, 'differencePaise' | 'explained' | 'settlement' | 'earlierSettlements'>;

/** A closed sheet's settlements, oldest first. */
export const settlementsOf = (sheet: Pick<CashSheet, 'settlement' | 'earlierSettlements'>): CashSettlement[] => [
	...(sheet.earlierSettlements ?? []),
	...(sheet.settlement ? [sheet.settlement] : []),
];

/** What of the sheet's difference a settlement answers for: all of it, unless it says how much. */
export const settlementAnswers = (sheet: Pick<CashSheet, 'differencePaise'>, settlement: CashSettlement): number =>
	settlement.answersPaise ?? (sheet.differencePaise as number);

const cashInLessOut = (rows: readonly Pick<CashExplained, 'inPaise' | 'outPaise'>[]): number =>
	rows.reduce((sum, row) => sum + row.inPaise - row.outPaise, 0);

/** What of a closed sheet's difference is still to be settled. */
export function cashLeft(sheet: Closed): number {
	return settlementsOf(sheet).reduce(
		(left, settlement) => left - settlementAnswers(sheet, settlement),
		(sheet.differencePaise as number) - cashInLessOut(sheet.explained ?? []),
	);
}

/** What was counted at the close and nothing has explained or settled yet: a recount that finds it matches this. */
export function expectedWithLate(sheet: Closed & Pick<CashSheet, 'expectedAtClosePaise'>): number {
	return (sheet.expectedAtClosePaise as number) + (sheet.differencePaise as number) - cashLeft(sheet);
}

/**
 * Whether a day's cash was counted on this closed sheet: the sheet of that day, or one of an earlier day that was left
 * open past it. What comes in after the day's sheet was closed waits for the next, and isn't late.
 */
export function countedOn(sheet: Pick<CashSheet, 'status' | 'date' | 'closedAt'>, day: string): boolean {
	if (sheet.status === 'open' || sheet.date > day) return false;
	return sheet.date === day || istDay(new Date(sheet.closedAt as string)) > day;
}

/** The part of one settlement a late entry explains: a shortage's cash comes in again, an excess goes out. */
export interface TurnedBack {
	settlement: CashSettlement;
	/** With the settlement's own sign. */
	paise: number;
}

export interface LateCash {
	/** What the sheet was short or over by before the entry, with all a manager had only absorbed. */
	before: number;
	/** The same with the entry. */
	after: number;
	/** The entry explains what was there, and no more. */
	fits: boolean;
	turnedBack: TurnedBack[];
	/** The sheet's status and settlements once the entry is in. */
	next: Pick<CashSheet, 'status' | 'settlement' | 'earlierSettlements'>;
}

/** Nothing more is short or over than before, nor on the other side. */
const explains = (before: number, after: number): boolean =>
	Math.abs(after) <= Math.abs(before) && (after === 0 || after > 0 === before > 0);

/** What of an amount one settlement still answers for: up to its own, and only on the same side. */
function kept(own: number, open: number): number {
	if (own > 0 !== open > 0) return 0;
	return Math.abs(own) < Math.abs(open) ? own : open;
}

/**
 * What an entry does to a closed sheet's difference. `netPaise` is its cash in less out (an undone entry's the other way
 * round, an edited one's the change). `reversed` holds the vouchers of settlements a person turned round on their own
 * page: such a one holds nothing that could be turned back.
 */
export function lateCash(sheet: Closed, netPaise: number, reversed: ReadonlySet<string> = new Set()): LateCash {
	const all = settlementsOf(sheet);
	const absorbing = all.filter((settlement) => ABSORBS.has(settlement.how));
	const before = absorbing.reduce((sum, settlement) => sum + settlementAnswers(sheet, settlement), cashLeft(sheet));
	const after = before - netPaise;
	let open = after;
	const turnedBack: TurnedBack[] = [];
	const standing: CashSettlement[] = [];
	for (const settlement of all) {
		if (!ABSORBS.has(settlement.how)) {
			standing.push(settlement);
			continue;
		}
		const own = settlementAnswers(sheet, settlement);
		const gone = settlement.voucherId !== null && reversed.has(settlement.voucherId);
		const stays = gone ? 0 : kept(own, open);
		open -= stays;
		if (!gone && stays !== own) turnedBack.push({ settlement, paise: own - stays });
		if (stays) standing.push(stays === own ? settlement : { ...settlement, answersPaise: stays });
	}
	return {
		before,
		after,
		fits: explains(before, after),
		turnedBack,
		next: {
			status: open === 0 ? 'settled' : 'difference',
			settlement: standing.at(-1) ?? null,
			earlierSettlements: standing.slice(0, -1),
		},
	};
}

/** What one voucher (with the version it replaces, for an edited one) does to the late entries of one closed sheet. */
export interface LateChange {
	/** The entry whose row goes: undone, or replaced by a new version. */
	undoes: string | null;
	/** The entries made now. */
	adds: readonly CashExplained[];
}

export interface LateTaken<S> {
	sheet: S;
	/** What was short or over without the entries made now, and with them (signed paise). */
	before: number;
	after: number;
	/** They explain what was there and no more, or only an entry was undone, or its amount stayed as it was. */
	fits: boolean;
	turnedBack: TurnedBack[];
}

/**
 * The closed sheet once those entries are in: its rows, its status and its settlements. An edited entry takes its old
 * version's place, and is judged as if that one had never been there; what is turned back goes by the change alone, so
 * a new narration turns nothing. Null when the sheet stays as it is: an entry not on it, moved nowhere.
 */
export function takeLate<S extends Closed>(
	sheet: S,
	change: LateChange,
	reversed?: ReadonlySet<string>,
): LateTaken<S> | null {
	const rows = sheet.explained ?? [];
	const off = rows.filter((row) => row.voucherId === change.undoes);
	const net = cashInLessOut(change.adds) - cashInLessOut(off);
	if (!off.length && !net) return null;
	const done = lateCash(sheet, net, reversed);
	const before = done.before + cashInLessOut(off);
	// The amount as it was, so its reason still holds.
	const adds = net ? change.adds : change.adds.map((row) => ({ ...row, reason: off[0]?.reason ?? null }));
	const at = off[0] ? rows.indexOf(off[0]) : rows.length;
	return {
		sheet: { ...sheet, ...done.next, explained: [...rows.slice(0, at), ...adds, ...rows.slice(at + off.length)] },
		before,
		after: done.after,
		fits: !net || !adds.length || explains(before, done.after),
		turnedBack: done.turnedBack,
	};
}

/**
 * What a settlement's own entry is kept under: its sheet, and once a late entry changed the sheet the version settled
 * too, since a sheet can then be settled more than once.
 */
export const settledAs = (sheet: Pick<CashSheet, 'id' | 'version' | 'explained'>): string =>
	sheet.explained ? `${sheet.id}:${sheet.version}` : sheet.id;

/** Excess held in suspense whose days are up by a day, and not let go to other income yet. */
export const suspenseEnded = (settlement: CashSettlement, today: string): boolean =>
	settlement.how === 'excess_suspense' &&
	!settlement.releaseVoucherId &&
	!!settlement.suspenseUntil &&
	settlement.suspenseUntil <= today;

/** Where a settlement had taken the difference: the ledger it is turned back out of. */
function absorbedInto(settlement: CashSettlement): CashLedgerRef {
	switch (settlement.how) {
		case 'theft':
			return { role: settlement.insured ? 'insurance_claim_receivable' : 'loss_by_theft' };
		case 'counterfeit':
			return { role: 'counterfeit_loss' };
		case 'excess_suspense':
			return { role: settlement.releaseVoucherId ? 'other_income' : 'cash_over_suspense' };
		default:
			return { role: 'cash_short_over' };
	}
}

/** The entry that turns those parts back, before the late entry itself takes its cash. */
export function turnBackLines(turnedBack: readonly TurnedBack[], boxLedgerId: string): CashPostingLine[] {
	return turnedBack.flatMap(({ settlement, paise }) => {
		const amount = Math.abs(paise);
		const box: CashLedgerRef = { id: boxLedgerId };
		const [debit, credit] = paise < 0 ? [box, absorbedInto(settlement)] : [absorbedInto(settlement), box];
		return [
			{ ledger: debit, debitPaise: amount, creditPaise: 0 },
			{ ledger: credit, debitPaise: 0, creditPaise: amount },
		];
	});
}
