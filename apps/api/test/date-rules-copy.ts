import { DateRulesSettings } from '@saha-textile/contracts';

import { DateFactsReader } from '../src/date-rules/date-facts';
import { DateRulesService } from '../src/date-rules/date-rules.service';

/**
 * The date rules as a route calls them, on a company whose books start on 1 April 2025 with nothing locked or filed.
 * `settings` may change between two calls, as Settings › Date rules does.
 */
export const dateRulesCopy = (settings: { now: Partial<DateRulesSettings> } = { now: {} }): DateRulesService =>
	new DateRulesService(
		new DateFactsReader(
			{ get: async () => DateRulesSettings.parse(settings.now) },
			{ getProfile: async () => ({ financialYearStartMonth: 4, booksStartOn: '2025-04-01' }) as never },
			...(Array(4).fill({}) as [never, never, never, never]),
			// No rule data: papers are kept from no day on.
			{ ruleSetEntries: async () => [] },
		),
		...(Array(4).fill({}) as [never, never, never, never]),
	);
