import { exportParts, exportRoom, type ExportPart } from '@saha-textile/contracts/values';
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
}

/** An export as the files it comes in. */
export interface ExportFiles {
	files: ExportFile[];
	/** What was asked for, and that one file doesn't take it. */
	asked: string;
	/** What all files hold together. */
	together: string;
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

/**
 * An export as the files it comes in: one where the list fits, else as many as it takes, cut by the rule the API checks by
 * (`exportParts`), each saying on itself which part it is and what it holds. A paper that is only right as a whole stays
 * one file, which the API refuses when it is too long.
 */
export function exportFiles(source: ExportSource, format: ExportFormat, t: Translate): ExportFiles {
	const whole = exportRequest(source, format, t);
	const cut = format === 'pdf' && !source.whole;
	const parts = cut ? exportParts(whole.rows, exportRoom(format, whole.columns.length), source) : [];
	if (parts.length < 2) return { files: [{ request: whole, holds: '', range: '' }], asked: '', together: '' };

	const one = t(`export_one_${format}`);
	const total = countWords(whole.rows.length);
	const place = (at: number) => ({ part: at + 1, parts: parts.length });
	const filters = source.filters ?? [];
	const period = filters.find((filter) => 'period' in filter)?.period ?? source.asked ?? {};
	const days = parts[0]?.first ? (source.days as readonly string[]) : null;

	if (!days)
		return {
			asked: t('export_cut_asked_rows', { total, one }),
			together: t('export_cut_together_rows', { total, parts: parts.length }),
			files: parts.map((part, at) => {
				const rows = { from: countWords(part.from + 1), to: countWords(part.to) };
				const range = t('export_range_rows', rows);
				const name = `-rows-${part.from + 1}-to-${part.to}-part-${at + 1}-of-${parts.length}`;
				return {
					range,
					holds: t('export_cut_holds_rows', rows),
					request: {
						...whole,
						fileName: fileNameOf(source.fileName, 80 - name.length) + name,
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
	return {
		asked: oneDay
			? t('export_cut_asked_day', { day: oneDay, total, one })
			: asked
				? t('export_cut_asked', { asked, one })
				: t('export_cut_asked_rows', { total, one }),
		together: asked
			? t('export_cut_together', { asked, parts: parts.length })
			: t('export_cut_together_rows', { total, parts: parts.length }),
		files: parts.map((part, at) => {
			const { first, last } = spans[at] as Span;
			const [from, to] = first < last ? [first, last] : [last, first];
			const entries = part.split && {
				day: dayWords(first),
				from: countWords(part.split.from),
				to: countWords(part.split.to),
				of: countWords(part.split.of),
			};
			const range = entries ? t('export_range_entries', entries) : rangeWords(first, last, t);
			const lastOne = at === parts.length - 1 ? '_last' : '';
			const name = `-${from}${part.split ? `-entries-${part.split.from}-to-${part.split.to}` : from === to ? '' : `-to-${to}`}-part-${at + 1}-of-${parts.length}`;
			// The name's own period, or the word for an open one, gives way to the days in this file.
			const base = fileNameOf(source.fileName.replace(/\d{4}-\d{2}-\d{2}/g, '')).replace(/(-(all|today))+$/, '');
			return {
				range: entries ? t('export_range_day', { day: entries.day, ...place(at) }) : range,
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
					fileName: fileNameOf(base, 80 - name.length) + name,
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
