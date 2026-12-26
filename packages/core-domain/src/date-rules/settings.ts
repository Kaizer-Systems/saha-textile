import type { DateRulesSettings } from '@saha-textile/contracts';

/**
 * The youngest age on a joining day: the company's own, never below the law's in force on that day (dated labour data),
 * so a law that rises later holds even over a number saved before it. Null when neither says one.
 */
export function youngestAgeFor(settings: Pick<DateRulesSettings, 'youngestAge'>, lawAge: number | null): number | null {
	const { youngestAge } = settings;
	if (youngestAge === null || lawAge === null) return youngestAge ?? lawAge;
	return Math.max(youngestAge, lawAge);
}
