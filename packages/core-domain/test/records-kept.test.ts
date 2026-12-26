import type { TaxRuleEntry } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { recordsKeptFrom } from '../src/gst/records-kept';
import { GST_LAW, LAW_YEARS } from '../src/templates/law-packs';
import { DUE_DATES_V2 } from '../src/templates/starter-packs';

/** The three rule sets it reads, as shipped. */
const law: readonly TaxRuleEntry[] = [...GST_LAW.entries, ...LAW_YEARS.entries, ...DUE_DATES_V2.entries];

describe('the first day whose papers are still kept (CGST s.36)', () => {
	it('is a whole financial year’s, and moves on the day after its annual return’s due day and six years', () => {
		// 2019-20's annual return fell due on 31 December 2020; its records are kept to 31 December 2026.
		expect(recordsKeptFrom('2026-12-26', law)).toBe('2019-04-01');
		expect(recordsKeptFrom('2026-12-31', law)).toBe('2019-04-01');
		expect(recordsKeptFrom('2027-01-01', law)).toBe('2020-04-01');
		expect(recordsKeptFrom('2027-12-31', law)).toBe('2020-04-01');
	});

	it('never reaches before GST began, and follows an extension entered for one year', () => {
		expect(recordsKeptFrom('2021-05-08', law)).toBe('2017-04-01');
		const standing = law.find((entry) => entry.key === 'gstr9_annual') as TaxRuleEntry;
		const extended: TaxRuleEntry = {
			...standing,
			from: '2020-12-30',
			due: { ...(standing.due as NonNullable<TaxRuleEntry['due']>), monthsAfter: 11, day: 28, period: '2020-03' },
		};
		expect(recordsKeptFrom('2027-01-15', [...law, extended])).toBe('2019-04-01');
		expect(recordsKeptFrom('2027-03-01', [...law, extended])).toBe('2020-04-01');
	});

	it('is nothing when the data names no year, no due day or no time to keep', () => {
		expect(recordsKeptFrom('2026-12-26', [])).toBeNull();
		for (const key of ['gstr9_annual', 'records_keep_months'])
			expect(
				recordsKeptFrom(
					'2026-12-26',
					law.filter((entry) => entry.key !== key),
				),
			).toBeNull();
	});
});
