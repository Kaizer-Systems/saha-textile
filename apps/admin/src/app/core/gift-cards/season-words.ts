import { dateWords } from '@core/i18n/date-language';

import type { GiftCardSeason } from '@saha-textile/contracts';

type Translate = (key: string, params?: Record<string, unknown>) => string;

/*
 * Days and an occasion's season in words, apart from the rest of the gift card words: the shop has its own
 * `core/gift-cards/gift-card-words`, and the season picker (a shared component Storybook renders for both apps) must
 * reach this one by a name only the admin has.
 */

/** "15 Sep" (no year) or "15 Sep 2026", in India's calendar and the admin's language. */
export function dayMonth(day: string, withYear = false): string {
	const date = new Date(`${day}T12:00:00+05:30`);
	return dateWords(
		date.toLocaleDateString('en-IN', {
			timeZone: 'Asia/Kolkata',
			day: 'numeric',
			month: 'short',
			...(withYear ? { year: 'numeric' } : {}),
		}),
	);
}

/** "15 Sep – 25 Oct, every year", "15 Sep – 25 Oct 2026", or "All year" with no window. */
export function seasonText(season: GiftCardSeason | null, t: Translate): string {
	if (!season) return t('gc_season_all_year');
	const from = dayMonth(season.from);
	if (season.everyYear) return t('gc_season_every_year', { from, to: dayMonth(season.to) });
	return t('gc_season_once', { from, to: dayMonth(season.to, true) });
}
