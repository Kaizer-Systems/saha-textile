import type { DateLateKind, DateRulesSettings, KeyedLateChip, KeyedLateStatus } from '@saha-textile/contracts';

/** The company's five levels, in days (Settings › Date rules). */
export type LateLevels = DateRulesSettings['lateAfterDays'];

/** The audit row of a parcel that left before its invoice was made: always on the accountant's list, whatever the level. */
export const LEFT_BEFORE_INVOICE = 'order.shipped_before_invoice';

/** Whether an entry goes on the accountant's list: keyed more days late than its kind's level. */
export function isKeyedLate(
	entry: { action: string; keyedLate: number; kind: DateLateKind },
	levels: Readonly<LateLevels>,
): boolean {
	return entry.action === LEFT_BEFORE_INVOICE || entry.keyedLate > levels[entry.kind];
}

/** The chips' numbers: a kind counts what is still to look at; All counts the seen and the undone too. */
export function keyedLateCounts(
	groups: readonly { kind: DateLateKind; status: KeyedLateStatus; count: number }[],
): Record<KeyedLateChip, number> {
	const counts: Record<KeyedLateChip, number> = {
		to_look_at: 0,
		delivery: 0,
		money: 0,
		stock: 0,
		supplierBills: 0,
		journals: 0,
		seen: 0,
		all: 0,
	};
	for (const { kind, status, count } of groups) {
		counts.all += count;
		if (status === 'seen') counts.seen += count;
		if (status === 'to_look_at') {
			counts.to_look_at += count;
			counts[kind] += count;
		}
	}
	return counts;
}
