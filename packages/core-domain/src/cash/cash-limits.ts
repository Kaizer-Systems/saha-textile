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

/** Who paid, as an order, a counter bill or a business account knows them. */
export interface CashBuyer {
	customerId: string | null;
	businessId: string | null;
	gstin: string | null;
	/** A business account's PAN, when it has one and no GSTIN; read from the GSTIN otherwise. */
	pan?: string | null;
	/** As an order keeps it (its country's calling code and the number), or as typed at a till. */
	mobile: string | { countryCallingCode: string; number: string } | null;
}

/** An order's buyer as the cash limit knows them. */
export function cashBuyerOf(order: {
	userId?: string | null;
	buyer?: Partial<Pick<CashBuyer, 'customerId' | 'businessId' | 'gstin' | 'mobile'>> | null;
}): CashBuyer {
	return {
		customerId: order.buyer?.customerId ?? order.userId ?? null,
		businessId: order.buyer?.businessId ?? null,
		gstin: order.buyer?.gstin ?? null,
		mobile: order.buyer?.mobile ?? null,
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
