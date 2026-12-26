import type { DateBounds, PageSection } from '@saha-textile/contracts';

import { type DateRange, rangeProblem } from '../date-rules/check';
import { istDay } from '../days/days';
import type { LayoutProblem } from './checks';

/** A section's "show from" and "show until", and those of each picture in it. */
function shownDays(section: PageSection): { at: { piece?: string; picture?: number }; range: DateRange }[] {
	const pieces = 'pieces' in section ? section.pieces : [];
	return [
		{ at: {}, range: { from: section.from, to: section.until } },
		...pieces.flatMap(({ name, pictures }) =>
			pictures.map(({ from, until }, picture) => ({ at: { piece: name, picture }, range: { from, to: until } })),
		),
	];
}

/**
 * The days on which a layout's sections and pictures show, judged when it goes live: a draft may hold any day, since it
 * may wait for weeks. From now on, the end after the start, no further ahead than plans go. A day this section already
 * had when the layout was last live (`live`) is no new plan and stays, also when its picture moved.
 */
export function showDayProblems(
	sections: readonly PageSection[],
	live: readonly PageSection[],
	limits: { from: DateBounds; to: DateBounds },
	now: Date,
): LayoutProblem[] {
	return sections
		.filter((section) => !section.hidden)
		.flatMap((section) => {
			const before = live.filter(({ id }) => id === section.id).flatMap(shownDays);
			return shownDays(section).flatMap(({ at, range }): LayoutProblem[] => {
				const kept = (end: keyof DateRange) =>
					before.some((was) => was.range[end] === range[end]) ? range[end] : null;
				const saved = { from: kept('from'), to: kept('to') };
				if (saved.from === range.from && saved.to === range.to) return [];
				const found = rangeProblem(range, limits, { saved });
				if (!found) return [];
				return [
					{
						kind: 'show_days',
						sectionId: section.id,
						type: section.type,
						...at,
						field: found.end === 'from' ? 'from' : 'until',
						day: { ...found.problem, today: istDay(now) },
					},
				];
			});
		});
}
