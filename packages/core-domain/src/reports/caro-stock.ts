/**
 * CARO 2020 clause 3(ii)(a) (accounts brief R1): physical verification of stock, with discrepancies at or above the
 * line in aggregate for a class of inventory reported. Pure: each posted count's lines grouped by class (pieces, and
 * fabric by the metre, kept in tenths: they never add up together), book quantity against counted, the net difference,
 * its share of the book quantity, and whether it reaches the line. The line (10% today) and whether CARO applies at all
 * are dated rule data (RS-CARO, owner lock 12 Dec 2026), read by the caller on the year's last day.
 */

export interface CaroCountLine {
	soldBy: 'piece' | 'metre';
	expected: number | null;
	counted: number | null;
	valueINR: number | null;
}

export interface CaroClassRow {
	soldBy: 'piece' | 'metre';
	bookQty: number;
	countedQty: number;
	differenceQty: number;
	/** The net difference's share of the book quantity, % to one decimal; null when the book quantity is nothing. */
	percent: number | null;
	differenceINR: number;
	reportable: boolean;
}

/** One count's classes, each with its aggregate discrepancy against the line (`linePercent`; null: none in force). */
export function caroClasses(lines: readonly CaroCountLine[], linePercent: number | null): CaroClassRow[] {
	const out: CaroClassRow[] = [];
	for (const soldBy of ['piece', 'metre'] as const) {
		const mine = lines.filter((l) => l.soldBy === soldBy && l.expected !== null && l.counted !== null);
		if (!mine.length) continue;
		const bookQty = mine.reduce((sum, l) => sum + (l.expected as number), 0);
		const countedQty = mine.reduce((sum, l) => sum + (l.counted as number), 0);
		const differenceQty = countedQty - bookQty;
		// Compared unrounded: 9.96% rounds to 10.0% for the screen but is below the 10% line.
		const share = bookQty ? (Math.abs(differenceQty) / bookQty) * 100 : null;
		const percent = share === null ? null : Math.round(share * 10) / 10;
		out.push({
			soldBy,
			bookQty,
			countedQty,
			differenceQty,
			percent,
			differenceINR: Math.round(mine.reduce((sum, l) => sum + (l.valueINR ?? 0), 0) * 100) / 100,
			reportable: linePercent !== null && (share === null ? differenceQty !== 0 : share >= linePercent),
		});
	}
	return out;
}

/** The ledgers under groups with these system keys, however deep (by the chart's keys, never names). */
export function ledgersUnderGroups(
	chart: {
		groups: readonly { id: string; parentId: string | null; systemKey?: string | null }[];
		ledgers: readonly { id: string; groupId: string }[];
	},
	systemKeys: readonly string[],
): string[] {
	const groups = new Map(chart.groups.map((g) => [g.id, g]));
	const under = (groupId: string | null | undefined, hops = 0): boolean => {
		const group = groupId ? groups.get(groupId) : undefined;
		if (!group || hops > 20) return false;
		return (!!group.systemKey && systemKeys.includes(group.systemKey)) || under(group.parentId, hops + 1);
	};
	return chart.ledgers.filter((l) => under(l.groupId)).map((l) => l.id);
}

/**
 * The most a set of liability ledgers owed at the end of any day of a period (CARO para 1(2)(v): borrowings "at any
 * point of time during the financial year"), from their balance before it (credit negative, as the books keep it)
 * and the period's lines; paise owed, never below nought.
 */
export function mostOwed(
	openingPaise: number,
	lines: readonly { date: string; debitPaise: number; creditPaise: number }[],
): number {
	const byDay = new Map<string, number>();
	for (const line of lines) byDay.set(line.date, (byDay.get(line.date) ?? 0) + line.debitPaise - line.creditPaise);
	let balance = openingPaise;
	let most = Math.max(0, -balance);
	for (const day of [...byDay.keys()].sort()) {
		balance += byDay.get(day) as number;
		most = Math.max(most, -balance);
	}
	return most;
}
