/**
 * What may leave a cash box or any other cash ledger, and how much cash may be taken from one buyer. Pure rules: the
 * store takes a turn on the ledger, the payee or the buyer inside the transaction and reads the figures there, so two
 * payments or two receipts at once are judged one after the other.
 */
import type { OrderBuyer } from '@saha-textile/contracts';

/* ------------------------------------------------------------------ cash leaving a box */

/** What a box can still give: what should be in it, less the deposits and moves already asked for from it. */
export function freeInBox(expectedPaise: number, asked: readonly { amountPaise: number }[]): number {
	return asked.reduce((left, move) => left - move.amountPaise, expectedPaise);
}

/** One day's cash in less cash out on a ledger. */
export interface CashDay {
	date: string;
	paise: number;
}

/** A ledger's cash before a day, and each day's from it on. */
export interface CashDays {
	beforePaise: number;
	days: CashDay[];
}

type DatedLines = {
	date: string;
	lines: readonly { ledgerId: string; debitPaise: number; creditPaise: number }[];
};

const byDay = (days: readonly CashDay[]): CashDay[] => [...days].sort((a, b) => a.date.localeCompare(b.date));

/**
 * What entries posted together change on each cash ledger, day by day: one voucher, or an edited voucher's new version
 * with the reversal of the version it replaces, which alone would show cash leaving that never left. Only the ledgers
 * they take cash out of, in one fixed order: a day must end with less on it than without them.
 */
export function cashTakenOut(
	entries: readonly DatedLines[],
	cashLedgerIds: ReadonlySet<string>,
): [string, CashDay[]][] {
	const changes = new Map<string, Map<string, number>>();
	for (const entry of entries)
		for (const line of entry.lines) {
			if (!cashLedgerIds.has(line.ledgerId)) continue;
			const days = changes.get(line.ledgerId) ?? new Map<string, number>();
			changes.set(line.ledgerId, days);
			days.set(entry.date, (days.get(entry.date) ?? 0) + line.debitPaise - line.creditPaise);
		}
	return [...changes]
		.map(([ledgerId, days]): [string, CashDay[]] => [
			ledgerId,
			byDay([...days].map(([date, paise]) => ({ date, paise }))),
		])
		.filter(([, change]) => {
			let less = 0;
			return change.some((day) => (less += day.paise) < 0);
		})
		.sort(([a], [b]) => a.localeCompare(b));
}

/**
 * The first day an entry leaves short of cash, and by how much; null when none is. `days` are the ledger's days from
 * the entry's first day on, the entry among them, and `change` what the entry itself puts on each. A payment dated back
 * is judged on its own day and on every day since, because the cash it takes was in each of their counts. A day already
 * below nothing that the entry does not make worse is not its fault: an accountant can put such a day right.
 */
export function firstCashShort(
	{ beforePaise, days }: CashDays,
	change: readonly CashDay[],
): { date: string; shortPaise: number } | null {
	const changed = new Map(change.map((day) => [day.date, day.paise]));
	let held = beforePaise;
	let byEntry = 0;
	for (const day of byDay(days)) {
		held += day.paise;
		byEntry += changed.get(day.date) ?? 0;
		if (held < 0 && byEntry < 0) return { date: day.date, shortPaise: -held };
	}
	return null;
}

/** Since when a bank account has stood below what it may, and by how much now; null when it does not. */
export function belowSince(days: readonly CashDay[], floorPaise: number): { since: string; shortPaise: number } | null {
	let held = 0;
	let since: string | null = null;
	for (const day of byDay(days)) {
		held += day.paise;
		since = held < floorPaise ? (since ?? day.date) : null;
	}
	return since === null ? null : { since, shortPaise: floorPaise - held };
}

/* ------------------------------------------------------------------ cash taken from one buyer */

/** Who paid, as an order, a counter bill or a business account knows them. */
export interface CashBuyer {
	customerId: string | null;
	businessId: string | null;
	gstin: string | null;
	/** A business account's PAN, when it has one and no GSTIN; read from the GSTIN otherwise. */
	pan?: string | null;
	/** As an order keeps it: its country's calling code and the number, or a till's text that can't be read as one. */
	mobile: string | { countryCallingCode: string; number: string } | null;
}

/** An order's buyer as the cash limit knows them. */
export function cashBuyerOf(order: {
	userId?: string | null;
	buyer?: Partial<Pick<OrderBuyer, 'customerId' | 'businessId' | 'gstin' | 'mobile' | 'mobileAsTyped'>> | null;
}): CashBuyer {
	return {
		customerId: order.buyer?.customerId ?? order.userId ?? null,
		businessId: order.buyer?.businessId ?? null,
		gstin: order.buyer?.gstin ?? null,
		mobile: order.buyer?.mobile ?? order.buyer?.mobileAsTyped ?? null,
	};
}

/** One cash receipt; no order for a receipt on a business's account, which may settle several. */
export interface CashReceived {
	orderId: string | null;
	paise: number;
	buyer: CashBuyer;
}

/**
 * What a buyer is known by. A GSTIN is read as the PAN inside it (its third to twelfth characters), because one person
 * registered in two States has two GSTINs and one PAN; a mobile by its digits, so "+91 98300 12345" and "9830012345"
 * are one. Empty for a walk-in who gave nothing: only the bill in hand can be judged for them.
 */
export function buyerKeys(buyer: CashBuyer): string[] {
	const mobile = buyer.mobile ?? '';
	const typed = typeof mobile === 'string' ? mobile : `${mobile.countryCallingCode}${mobile.number}`;
	const digits = typed.replace(/\D/g, '');
	const pan = buyer.gstin ? buyer.gstin.slice(2, 12) : buyer.pan;
	return [
		...(pan ? [`pan:${pan.toUpperCase()}`] : []),
		...(buyer.customerId ? [`customer:${buyer.customerId}`] : []),
		...(buyer.businessId ? [`business:${buyer.businessId}`] : []),
		// The last ten digits: a mobile typed with its country code and without it is the same mobile.
		...(digits ? [`mobile:${digits.slice(-10)}`] : []),
	].sort();
}

/** The cash in one order's share of a receipt on account, when the buyer deducted TDS beside the cash they gave. */
export function cashInShare(sharePaise: number, receiptPaise: number, tdsPaise: number): number {
	const settles = receiptPaise + tdsPaise;
	return settles > 0 ? Math.round((sharePaise * receiptPaise) / settles) : 0;
}

/** Which of the rule's tests a receipt fails, and what had been taken before it on that test. */
export interface CashReceiptProblem {
	test: 'day' | 'order';
	takenPaise: number;
	/** The order that reaches the limit, for the order test. */
	orderId: string | null;
}

/**
 * The limit on cash from one person, on the two tests that can be worked out: one day (this buyer's cash of the day at
 * every place) and one transaction (one order's cash on any day). Each is judged by itself, as the law puts them; cash
 * for another order on another day belongs to neither. The limit itself is refused, not only more than it. Money given
 * back does not lower what was received. Null when the receipt may be taken.
 */
export function cashReceiptProblem(input: {
	limitPaise: number;
	buyer: CashBuyer;
	/** The receipt's cash. */
	paise: number;
	/** The receipt's cash for each order it is for. */
	orders: readonly { orderId: string; paise: number }[];
	/** Cash taken on the receipt's day, from anyone. */
	sameDay: readonly CashReceived[];
	/** Cash taken for those orders, on any day. */
	sameOrders: readonly CashReceived[];
}): CashReceiptProblem | null {
	const keys = new Set(buyerKeys(input.buyer));
	const ofDay = input.sameDay
		.filter((row) => buyerKeys(row.buyer).some((key) => keys.has(key)))
		.reduce((sum, row) => sum + row.paise, 0);
	if (ofDay + input.paise >= input.limitPaise) return { test: 'day', takenPaise: ofDay, orderId: null };
	for (const order of input.orders) {
		const before = input.sameOrders
			.filter((row) => row.orderId === order.orderId)
			.reduce((sum, row) => sum + row.paise, 0);
		if (before + order.paise >= input.limitPaise)
			return { test: 'order', takenPaise: before, orderId: order.orderId };
	}
	return null;
}
