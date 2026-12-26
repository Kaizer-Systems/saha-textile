import { describe, expect, it } from 'vitest';

import {
	DATE_FIELD_IDS,
	DateBoundsQuery,
	DateRulesSettings,
	DateRulesWrite,
	SITE_SETTING_SCHEMAS,
	type SiteSettingKey,
} from '../src/index';

describe('date rules', () => {
	it('start from the approved numbers until somebody saves others', () => {
		expect(DateRulesSettings.parse({})).toEqual({
			lateAfterDays: { delivery: 2, money: 7, stock: 7, supplierBills: 30, journals: 7 },
			horizonMonths: 12,
			claimBackDays: 90,
			staffBackDays: 7,
			attendanceStaffBackDays: 7,
			attendanceManagerBackDays: 30,
			youngestAge: null,
			revision: 0,
			updatedAt: null,
			updatedBy: null,
		});
		expect(SITE_SETTING_SCHEMAS['company.dateRules' satisfies SiteSettingKey]).toBe(DateRulesSettings);
	});

	it('a save names the settings it read and nothing it may not set', () => {
		const { updatedAt: _at, updatedBy: _by, ...settings } = DateRulesSettings.parse({});
		const write = { ...settings, countRollDays: null };
		expect(DateRulesWrite.parse(write)).toEqual(write);
		const { revision: _revision, ...unread } = write;
		expect(DateRulesWrite.safeParse(unread).success).toBe(false);
		expect(DateRulesWrite.safeParse({ ...write, updatedBy: 'usr_1' }).success).toBe(false);
		expect(DateRulesWrite.safeParse({ ...write, horizonMonths: 0 }).success).toBe(false);
		expect(DateRulesWrite.safeParse({ ...write, staffBackDays: 366 }).success).toBe(false);
	});

	it('limits are asked for a field that has rules', () => {
		expect(new Set(DATE_FIELD_IDS).size).toBe(DATE_FIELD_IDS.length);
		expect(DateBoundsQuery.parse({ field: 'order.shippedOn', record: 'ord_1' })).toEqual({
			field: 'order.shippedOn',
			record: 'ord_1',
		});
		expect(DateBoundsQuery.safeParse({ field: 'order.somethingElse' }).success).toBe(false);
	});
});
