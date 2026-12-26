import { CountryNotOfferedModel } from '../models/index';

/**
 * The 19 countries with no row on MSG91's allowed SMS list on 24 Dec 2026, checked against the shop's 245 countries
 * by country, not by calling code (owner, 24 Dec 2026: "19 of our countries have no code on MSG91's list … keep a list
 * of these 19 countries as an editable record screen in admin stored in DB"). Names and calling codes are the shop's
 * country data's own.
 */
export const COUNTRIES_NOT_ON_MSG91: readonly (readonly [code: string, name: string, callingCode: string])[] = [
	['AC', 'Ascension Island', '247'],
	['IO', 'British Indian Ocean Territory', '246'],
	['BQ', 'Caribbean Netherlands', '599'],
	['CW', 'Curaçao', '599'],
	['ER', 'Eritrea', '291'],
	['KI', 'Kiribati', '686'],
	['LA', 'Laos', '856'],
	['MH', 'Marshall Islands', '692'],
	['FM', 'Micronesia', '691'],
	['NU', 'Niue', '683'],
	['KP', 'North Korea', '850'],
	['SM', 'San Marino', '378'],
	['SH', 'St. Helena', '290'],
	['PM', 'St. Pierre & Miquelon', '508'],
	['ST', 'São Tomé & Príncipe', '239'],
	['TK', 'Tokelau', '690'],
	['TA', 'Tristan da Cunha', '290'],
	['TV', 'Tuvalu', '688'],
	['WF', 'Wallis & Futuna', '681'],
];

export const NOT_ON_MSG91_NOTE = 'Not on MSG91’s SMS country list';

/**
 * Migration 0109 (24 Dec 2026): the first rows of Settings › Countries we don't offer.
 *
 * Safe to run twice: a row is written only where the country has none. A country taken off the list on that page keeps
 * its row, marked removed, so a second run never puts it back; a note staff changed stays as they wrote it.
 */
export async function listCountriesNotOnMsg91(now: () => Date = () => new Date()): Promise<string> {
	const at = now();
	const added: string[] = [];
	for (const [code, name, callingCode] of COUNTRIES_NOT_ON_MSG91) {
		const result = await CountryNotOfferedModel.updateOne(
			{ _id: code },
			{
				$setOnInsert: {
					name,
					callingCode,
					note: NOT_ON_MSG91_NOTE,
					addedAt: at,
					addedBy: null,
					changedAt: null,
					changedBy: null,
					removedAt: null,
					removedBy: null,
				},
			},
			{ upsert: true },
		).exec();
		if (result.upsertedCount) added.push(name);
	}
	return added.length
		? `listed ${added.length} countries we don’t offer: ${added.join(', ')}`
		: 'every one of these countries has its row already';
}
