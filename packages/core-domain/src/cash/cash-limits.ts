/**
 * What may leave a cash box, and how much cash may be taken from one buyer. Pure rules: the store takes a turn on the
 * box, the payee or the buyer inside the transaction and reads the figures there, so two payments or two receipts at
 * once are judged one after the other.
 */

/* ------------------------------------------------------------------ cash leaving a box */

/** What a box can still give: what should be in it, less the deposits and moves already asked for from it. */
export function freeInBox(expectedPaise: number, asked: readonly { amountPaise: number }[]): number {
	return asked.reduce((left, move) => left - move.amountPaise, expectedPaise);
}

/** The boxes a voucher takes cash out of: those whose ledger it credits by more than it debits, in one fixed order. */
export function boxesPaidFrom(
	lines: readonly { ledgerId: string; debitPaise: number; creditPaise: number }[],
	boxLedgerIds: ReadonlySet<string>,
): string[] {
	const net = new Map<string, number>();
	for (const line of lines)
		if (boxLedgerIds.has(line.ledgerId))
			net.set(line.ledgerId, (net.get(line.ledgerId) ?? 0) + line.debitPaise - line.creditPaise);
	return [...net]
		.filter(([, paise]) => paise < 0)
		.map(([ledgerId]) => ledgerId)
		.sort();
}

/** One day's cash in less cash out on a ledger. */
export interface CashDay {
	date: string;
	paise: number;
}

/**
 * The first day from the one asked on that ends with less than nothing in the box; null when none does. A payment
 * dated back is judged on its own day and on every day since, because the cash it takes was in each of their counts.
 */
export function firstDayBelowZero(beforePaise: number, days: readonly CashDay[]): string | null {
	let held = beforePaise;
	for (const day of [...days].sort((a, b) => a.date.localeCompare(b.date))) {
		held += day.paise;
		if (held < 0) return day.date;
	}
	return null;
}

/* ------------------------------------------------------------------ cash taken from one buyer */

/** Who paid, as an order or a counter bill knows them. */
export interface CashBuyer {
	customerId: string | null;
	businessId: string | null;
	gstin: string | null;
	mobile: string | null;
}

/** One cash receipt, with the buyer of its order. */
export interface CashReceived {
	orderId: string;
	paise: number;
	buyer: CashBuyer;
}

/**
 * What a buyer is known by. A GSTIN is read as the PAN inside it (its third to twelfth characters), because one person
 * registered in two States has two GSTINs and one PAN; a mobile by its digits, so "+91 98300 12345" and "9830012345"
 * are one. Empty for a walk-in who gave nothing: only the bill in hand can be judged for them.
 */
export function buyerKeys(buyer: CashBuyer): string[] {
	const digits = (buyer.mobile ?? '').replace(/\D/g, '');
	return [
		...(buyer.gstin ? [`pan:${buyer.gstin.slice(2, 12).toUpperCase()}`] : []),
		...(buyer.customerId ? [`customer:${buyer.customerId}`] : []),
		...(buyer.businessId ? [`business:${buyer.businessId}`] : []),
		// The last ten digits: a mobile typed with its country code and without it is the same mobile.
		...(digits ? [`mobile:${digits.slice(-10)}`] : []),
	].sort();
}

/**
 * The cash already taken that counts beside a new receipt: this buyer's on the same day at every place, and this
 * order's on any day. A receipt that is both is counted once. Money given back does not lower it: the rule is about
 * cash received.
 */
export function cashTakenBefore(input: {
	buyer: CashBuyer;
	orderId: string | null;
	sameDay: readonly CashReceived[];
	sameOrder: readonly CashReceived[];
}): number {
	const keys = new Set(buyerKeys(input.buyer));
	const ofBuyer = input.sameDay.filter(
		(row) => row.orderId !== input.orderId && buyerKeys(row.buyer).some((key) => keys.has(key)),
	);
	return [...ofBuyer, ...input.sameOrder].reduce((sum, row) => sum + row.paise, 0);
}

/** Whether a receipt keeps the buyer's cash under the limit: the law forbids the limit itself, not only more than it. */
export function underCashReceiptLimit(beforePaise: number, paise: number, limitPaise: number | null): boolean {
	return limitPaise === null || beforePaise + paise < limitPaise;
}
