import type { StatementNoteText, YearCloseMark, YearEndStock } from '@saha-textile/contracts';

import type { StatementTextNote } from './statement-view';

/**
 * What a year's close settled by a person's word instead of by the books, as notes of that year's statements (audit
 * A-27, C-19): an auditor reads there that a warehouse was not physically counted, that a stock count far from the
 * year's end was accepted, or that some months' payroll was paid outside the app, each with the reason given.
 *
 * Each fact goes with the statement whose figure it is about: the year-end stock with the balance sheet as at the
 * year's last day, a month's payroll with the profit and loss account for any period that month falls in.
 */

/** The warehouses, among those the statement covers, whose year-end stock rests on a reason. */
export function yearEndStockNote(
	settled: YearEndStock['locations'],
	locationIds: ReadonlySet<string>,
): StatementTextNote {
	const texts = settled.flatMap((row): StatementNoteText[] => {
		if (!row.mark || !locationIds.has(row.locationId)) return [];
		const said = { place: row.name, months: [], reason: row.mark.reason };
		if (row.how === 'not_counted') return [{ ...said, words: 'stockNotCounted', count: null }];
		if (!row.countedOn || !row.daysFromYearEnd) return [];
		return [
			{
				...said,
				words: row.daysFromYearEnd > 0 ? 'stockCountedAfter' : 'stockCountedBefore',
				count: {
					number: row.countNumber ?? '',
					on: row.countedOn,
					days: Math.abs(row.daysFromYearEnd),
				},
			},
		];
	});
	return { kind: 'stockCount', texts };
}

/** The period's months marked as paid outside the app: those marked with the same reason read as one line. */
export function payrollOutsideNote(
	marks: Readonly<Record<string, Pick<YearCloseMark, 'reason'>>>,
	period: { from: string; to: string },
): StatementTextNote {
	const byReason = new Map<string, string[]>();
	for (const month of Object.keys(marks).sort()) {
		if (month < period.from.slice(0, 7) || month > period.to.slice(0, 7)) continue;
		const { reason } = marks[month] as Pick<YearCloseMark, 'reason'>;
		byReason.set(reason, [...(byReason.get(reason) ?? []), month]);
	}
	return {
		kind: 'payrollOutside',
		texts: [...byReason].map(([reason, months]) => ({
			words: 'payrollOutside',
			place: null,
			count: null,
			months,
			reason,
		})),
	};
}
