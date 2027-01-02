import { EXPORT_ROWS_MAX, exportParts, exportRoom, type ExportPart } from '@saha-textile/contracts/values';
import { dayAfter, dayBefore } from '@saha-textile/core-domain/days';

import { exportRequest, fileNameOf, type Cell, type ExportSource } from './export-source';
import { countWords, dayWords, periodWords, rangeWords, type Translate } from './export-words';

import type { ExportFormat, ExportRequestInput } from '@saha-textile/contracts';

/** One file of an export, with what the pop-up says of it when it is one of several. */
export interface ExportFile {
	request: ExportRequestInput;
	/** "It holds every entry from 1 April 2026 to 14 September 2026, and nothing after that day." */
	holds: string;
	/** What the button for it names: "15 September 2026 to 14 February 2027". */
	range: string;
	/** What is said while it is made: "Now part 4 of 9: 29 October 2026 back to 1 October 2026." */
	now: string;
	/** What it holds together with every file before it. */
	ready: string;
	/** The name of a zip with it and every file before it. */
	zip: string;
}

/** The name a file is saved by. */
export const fileOf = ({ request }: ExportFile): string => `${request.fileName}.${request.format}`;

/** An export as the files it comes in. */
export interface ExportFiles {
	files: ExportFile[];
	/** What was asked for, and that one file doesn't take it. */
	asked: string;
	/** What all files hold together, for a person who got them one by one, */
	together: string;
	/** and for one who got them all in a zip. */
	zipped: string;
}

/** The first and the last day a file answers for, in the list's own order. */
interface Span {
	first: string;
	last: string;
}

/**
 * The days each file answers for, without a gap between them: a day without an entry belongs to a file too, so no reader
 * looks for it. A file begins the day after the one before it ends (the first with the period asked for), and it ends with
 * its own last day, or right before a day that has files of its own.
 */
function spansOf(parts: readonly ExportPart[], asked: { from?: string | null; to?: string | null }): Span[] {
	const newestFirst = (parts[0]?.first as string) > (parts.at(-1)?.last as string);
	const [next, previous] = newestFirst ? [dayBefore, dayAfter] : [dayAfter, dayBefore];
	const [start, end] = newestFirst ? [asked.to, asked.from] : [asked.from, asked.to];
	const spans: Span[] = [];
	parts.forEach((part, at) => {
		const own = { first: part.first as string, last: part.last as string };
		const before = spans[at - 1];
		const after = parts[at + 1];
		if (part.split) return spans.push(own);
		return spans.push({
			first: before ? next(before.last) : start || own.first,
			last: after ? (after.split ? previous(after.first as string) : own.last) : end || own.last,
		});
	});
	return spans;
}

/**
 * The balance a statement's file begins with and the one it ends with, each with its day in words. The balance stands after
 * every entry, so the one brought forward is that of the entry just before the oldest here, wherever its file is; within a
 * day that is split it names the entry.
 */
function balancesOf(
	{ rows, balance }: ExportSource,
	days: readonly (string | null)[],
	part: ExportPart,
	t: Translate,
): Pick<ExportRequestInput, 'opening' | 'totals'> {
	if (!balance) return {};
	const { newestFirst } = balance;
	const line = (at: number, words: 'brought' | 'carried') => {
		const row = rows[at];
		if (!row) return null;
		const day = days[at] as string;
		const place = at - days.indexOf(day) + 1;
		const entries = days.lastIndexOf(day) - days.indexOf(day) + 1;
		const dayDone = place === (newestFirst ? 1 : entries);
		return {
			[`c${balance.words}`]: t(dayDone ? `export_${words}` : `export_${words}_entry`, {
				day: dayWords(day),
				entry: countWords(place),
			}),
			[`c${balance.column}`]: row[balance.column] as Cell,
		};
	};
	const oldest = line(newestFirst ? part.to : part.from - 1, 'brought');
	const newest = line(newestFirst ? part.from : part.to - 1, 'carried');
	return newestFirst ? { opening: newest, totals: oldest } : { opening: oldest, totals: newest };
}

/** A part's own totals, of the columns that simply add up; none where nothing does. */
function totalsOf({ rows, total }: ExportSource, part: ExportPart, t: Translate): Pick<ExportRequestInput, 'totals'> {
	if (!total?.sums.length) return {};
	// Added up in ten-thousandths, so that no paisa and no centimetre is lost on the way.
	const sum = (column: number) =>
		rows.slice(part.from, part.to).reduce((sum, row) => sum + Math.round(Number(row[column]) * 10_000), 0) / 10_000;
	return {
		totals: { c0: t('export_part_total'), ...Object.fromEntries(total.sums.map((i) => [`c${i}`, sum(i)])) },
	};
}

/** A day's entries in a file, as the words count them; `from` where the files before it are meant too. */
const entriesOf = (day: string, split: NonNullable<ExportPart['split']>, from = split.from) => ({
	day: dayWords(day),
	from: countWords(from),
	to: countWords(split.to),
	of: countWords(split.of),
});

/**
 * An export as the files it comes in: one where the list fits, else as many as it takes, cut by the rule the API checks by
 * (`exportParts`), each saying on itself which part it is and what it holds. All of them are cut from the rows handed over
 * here, so together they are the list at that one moment, whenever each is made. A paper that is only right as a whole
 * stays one file, which is refused when it is too long.
 */
export function exportFiles(source: ExportSource, format: ExportFormat, t: Translate): ExportFiles {
	const whole = exportRequest(source, format, t);
	const parts = source.whole ? [] : exportParts(whole.rows, exportRoom(format, whole.columns.length), source);
	if (parts.length < 2)
		return {
			files: [{ request: whole, holds: '', range: '', now: '', ready: '', zip: '' }],
			asked: '',
			together: '',
			zipped: '',
		};

	const total = countWords(whole.rows.length);
	/** That one file doesn't take it, and in how many it comes: a CSV and an Excel file also say how many rows they take. */
	const over = format !== 'pdf' && whole.rows.length > EXPORT_ROWS_MAX;
	const tooLong = {
		one: t(`export_one_${format}`),
		takes: over ? t(`export_takes_${format}`, { max: countWords(EXPORT_ROWS_MAX) }) : '',
		comes: t(`export_comes_${format}`, { parts: parts.length }),
		total,
	};
	const cut = over ? 'export_over' : 'export_cut_asked';
	const all = { parts: parts.length, many: t(`export_many_${format}`) };
	const place = (at: number) => ({ part: at + 1, parts: parts.length });
	/** How the files up to one of them are counted in the name of their zip. */
	const counted = (at: number) =>
		at === parts.length - 1 ? `-${parts.length}-parts` : `-parts-1-to-${at + 1}-of-${parts.length}`;
	const named = (base: string, name: string) => fileNameOf(base, 80 - name.length) + name;
	const filters = source.filters ?? [];
	const period = filters.find((filter) => 'period' in filter)?.period ?? source.asked ?? {};
	const days = parts[0]?.first ? (source.days as readonly string[]) : null;

	if (!days)
		return {
			asked: t(`${cut}_rows`, tooLong),
			together: t('export_cut_together_rows', { total, parts: parts.length }),
			zipped: t('export_all_together_rows', { total, ...all }),
			files: parts.map((part, at) => {
				const rows = { from: countWords(part.from + 1), to: countWords(part.to) };
				const range = t('export_range_rows', rows);
				const name = `-rows-${part.from + 1}-to-${part.to}-part-${at + 1}-of-${parts.length}`;
				return {
					range,
					holds: t('export_cut_holds_rows', rows),
					now: t('export_all_now', { ...place(at), range }),
					ready: t('export_all_ready', {
						ready: at + 1,
						range: t('export_range_rows', { ...rows, from: '1' }),
					}),
					zip: `${named(source.fileName, counted(at))}.zip`,
					request: {
						...whole,
						fileName: named(source.fileName, name),
						rows: whole.rows.slice(part.from, part.to),
						totals: null,
						...totalsOf(source, part, t),
						part: {
							number: at + 1,
							of: parts.length,
							line: t('export_part_rows', { ...place(at), range, total }),
						},
					},
				};
			}),
		};

	const spans = spansOf(parts, period);
	const newestFirst = (days[0] as string) > (days.at(-1) as string);
	const oneDay = days[0] === days.at(-1) ? dayWords(days[0] as string) : null;
	const asked = period.from || period.to ? periodWords(period.from, period.to, t) : oneDay;
	// The name's own period, or the word for an open one, gives way to the days in a file.
	const base = fileNameOf(source.fileName.replace(/\d{4}-\d{2}-\d{2}/g, '')).replace(/(-(all|today))+$/, '');
	/** Days as a name writes them, the earlier first. */
	const daysNamed = (first: string, last: string) =>
		first === last ? `-${first}` : first < last ? `-${first}-to-${last}` : `-${last}-to-${first}`;
	const start = (spans[0] as Span).first;
	/** What the files up to one of them hold: whole days, and of a day that goes on in the next file its entries so far. */
	const readyUpTo = ({ split }: ExportPart, at: number): string => {
		const { first, last } = spans[at] as Span;
		const ready = at + 1;
		if (!split || split.to === split.of)
			return start === last
				? t('export_all_ready', { ready, range: dayWords(start) })
				: t(`export_all_ready_days${newestFirst ? '_back' : ''}`, {
						ready,
						from: dayWords(start),
						to: dayWords(last),
					});
		const before = spans[spans.findIndex((span) => span.first === first) - 1];
		const entries = t('export_range_entries', entriesOf(first, split, 1));
		return t('export_all_ready', {
			ready,
			range: before ? `${rangeWords(start, before.last, t)}; ${entries}` : entries,
		});
	};
	return {
		asked: oneDay
			? t(`${cut}_day`, { ...tooLong, day: oneDay })
			: asked
				? t(cut, { ...tooLong, asked })
				: t(`${cut}_rows`, tooLong),
		together: asked
			? t('export_cut_together', { asked, parts: parts.length })
			: t('export_cut_together_rows', { total, parts: parts.length }),
		zipped: asked ? t('export_all_together', { asked, ...all }) : t('export_all_together_rows', { total, ...all }),
		files: parts.map((part, at) => {
			const { first, last } = spans[at] as Span;
			const entries = part.split && entriesOf(first, part.split);
			const range = entries ? t('export_range_entries', entries) : rangeWords(first, last, t);
			const lastOne = at === parts.length - 1 ? '_last' : '';
			const holding = part.split
				? `-${first}-entries-${part.split.from}-to-${part.split.to}`
				: daysNamed(first, last);
			return {
				range: entries ? t('export_range_day', { day: entries.day, ...place(at) }) : range,
				now: t('export_all_now', { ...place(at), range }),
				ready: readyUpTo(part, at),
				zip: `${named(base, daysNamed(start, last) + counted(at))}.zip`,
				holds: entries
					? t(oneDay ? 'export_cut_holds_day' : 'export_cut_holds_entries', entries)
					: first === last
						? t('export_cut_holds_one', { day: dayWords(first) })
						: t(`export_cut_holds${newestFirst ? '_back' : ''}${lastOne}`, {
								from: dayWords(first),
								to: dayWords(last),
							}),
				request: {
					...whole,
					fileName: named(base, `${holding}-part-${at + 1}-of-${parts.length}`),
					// The part's own line names the period asked for.
					filters: whole.filters?.filter((_, i) => !('period' in (filters[i] as object))),
					rows: whole.rows.slice(part.from, part.to),
					totals: null,
					...totalsOf(source, part, t),
					...balancesOf(source, days, part, t),
					part: {
						number: at + 1,
						of: parts.length,
						line: asked
							? t('export_part', { ...place(at), range, asked })
							: t('export_part_own', { ...place(at), range }),
					},
				},
			};
		}),
	};
}
