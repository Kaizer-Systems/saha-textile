import type {
	BroughtInBalance,
	JournalVoucher,
	LedgerSide,
	PartyOpening,
	PartyOpeningKind,
} from '@saha-textile/contracts';

import { fromPaise, toPaise } from '../purchasing/money';
import type { MoneyRow } from './money-postings';
import { rolesOf } from './roles';

/**
 * The opening balances of customers and suppliers, bill by bill: what was unpaid, either way, on the day before the
 * company's books start. Pure rules: when one can be entered, what enters the books, and how much of a balance an
 * import brought in still has no bill entered for it. Money is worked in whole paise.
 */

export type PartyOpeningRefusal =
	/** The day the books start isn't set, so there is no day to stand the balance on. */
	| 'opening_needs_books_start'
	/** Dated on or after the books start: it belongs in these books as an ordinary bill or payment. */
	| 'opening_in_these_books'
	/** The first year's books are closed: its opening figures are final. */
	| 'opening_year_closed';

/** Why no opening balance can be entered or undone now, whatever it says; null when it can. */
export function openingsClosed(books: {
	booksStartOn: string | null;
	firstYearClosed: boolean;
}): Exclude<PartyOpeningRefusal, 'opening_in_these_books'> | null {
	if (!books.booksStartOn) return 'opening_needs_books_start';
	return books.firstYearClosed ? 'opening_year_closed' : null;
}

/** The control ledger each side's bills stand in. */
const CONTROL: Readonly<Record<LedgerSide, string>> = { payable: 'creditors_control', receivable: 'debtors_control' };

/** Whether a side's bill, or advance, stands on the debit of its control ledger. */
const standsInDebit = (side: LedgerSide, kind: PartyOpeningKind): boolean =>
	(side === 'receivable') === (kind === 'bill');

/**
 * What entering an opening balance posts, on the day before the books start:
 * - a supplier's bill: Suppliers credited; their advance: Advances to suppliers debited;
 * - a customer's bill: Customers debited; their advance: Customers credited, where money of theirs lies until it is
 *   put on an order;
 * the other side is Opening balance difference, which comes to nothing once every opening balance is in.
 *
 * `broughtIn`: the party's balance already stands in the control ledger (an import brought it in), so a bill posts
 * nothing. Only a supplier's advance still moves, out of Suppliers into the ledger advances are set off from.
 */
export function partyOpeningPosting(
	opening: Pick<PartyOpening, 'side' | 'kind' | 'amountINR'>,
	broughtIn: boolean,
	advancesLedgerId: string | null,
): MoneyRow[] {
	const paise = toPaise(opening.amountINR);
	const held = advancesLedgerId ? { id: advancesLedgerId } : { role: CONTROL[opening.side] };
	const from = broughtIn ? CONTROL[opening.side] : 'opening_balance_difference';
	if (broughtIn && !advancesLedgerId) return [];
	return standsInDebit(opening.side, opening.kind)
		? [
				{ ledger: held, debitPaise: paise },
				{ ledger: { role: from }, creditPaise: paise },
			]
		: [
				{ ledger: { role: from }, debitPaise: paise },
				{ ledger: held, creditPaise: paise },
			];
}

/** What is still to settle on an opening bill. */
export const openingLeft = (opening: Pick<PartyOpening, 'amountINR' | 'paidINR'>): number =>
	fromPaise(toPaise(opening.amountINR) - toPaise(opening.paidINR));

/** The day an opening bill is due: its own day when it was kept without one. */
export const openingDueOn = (opening: Pick<PartyOpening, 'date' | 'dueOn'>): string => opening.dueOn ?? opening.date;

/** Why an opening balance can't be undone: something was settled on it since; null when nothing was. */
export function openingUsed(opening: Pick<PartyOpening, 'paidINR'>): boolean {
	return toPaise(opening.paidINR) > 0;
}

/**
 * A customer's money that lies on their account and is on no order or bill: what their orders on account and opening
 * bills still ask for, above what the account says they owe. An advance from before the books, or what a receipt left
 * over. Anything else they owe on the account (a bank's charge passed on) is taken from it first.
 */
export function unspentOnAccount(papers: readonly { dueINR: number }[], balanceINR: number): number {
	const asked = papers.reduce((sum, paper) => sum + toPaise(paper.dueINR), 0);
	return fromPaise(Math.max(0, asked - toPaise(balanceINR)));
}

/** The name an import wrote on a party's line of its opening entry (core `openingLines`). */
const PARTY_LINE = /^Opening balance · (.+)$/;

/**
 * The parties' balances that imports brought into Customers and Suppliers, line by line, with what each still has no
 * opening bill or advance entered for. Entering one against a line breaks the balance up; it never adds to it.
 */
export function broughtInBalances(
	entries: readonly Pick<JournalVoucher, 'id' | 'lines'>[],
	ledgers: readonly { id: string; systemKey?: string | null | undefined; roles?: readonly string[] | undefined }[],
	openings: readonly Pick<PartyOpening, 'status' | 'broughtIn' | 'amountINR'>[],
): BroughtInBalance[] {
	const sideOf = new Map(
		ledgers.flatMap((ledger) => {
			const roles = rolesOf(ledger as never);
			const side = (Object.keys(CONTROL) as LedgerSide[]).find((each) => roles.includes(CONTROL[each]));
			return side ? [[ledger.id, side] as const] : [];
		}),
	);
	const entered = new Map<string, number>();
	for (const { status, broughtIn, amountINR } of openings) {
		if (status !== 'standing' || !broughtIn) continue;
		const key = `${broughtIn.voucherId}:${broughtIn.line}`;
		entered.set(key, (entered.get(key) ?? 0) + toPaise(amountINR));
	}
	return entries.flatMap((entry) =>
		entry.lines.flatMap((line, index) => {
			const side = sideOf.get(line.ledgerId);
			const name = PARTY_LINE.exec(line.narration)?.[1];
			if (!side || !name) return [];
			const paise = line.debitPaise || line.creditPaise;
			return [
				{
					voucherId: entry.id,
					line: index,
					name,
					side,
					kind:
						standsInDebit(side, 'bill') === line.debitPaise > 0 ? ('bill' as const) : ('advance' as const),
					amountINR: fromPaise(paise),
					leftINR: fromPaise(paise - (entered.get(`${entry.id}:${index}`) ?? 0)),
					locationId: line.locationId,
				},
			];
		}),
	);
}
