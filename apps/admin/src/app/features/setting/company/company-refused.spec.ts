import { gstinCheckCharacter } from '@saha-textile/contracts';
import { of } from 'rxjs';
import { describe, expect, it } from 'vitest';

import { AccountsTemplatesGateway } from '@core/accounts/accounts-templates.gateway';
import { refusedByCode, refusedScreen, said } from '@core/accounts/refused-screen.testing';
import { CompanyGateway } from '@core/company/company.gateway';
import { dayRules } from '@core/date-rules/day-rules.testing';
import { StockGateway } from '@core/purchasing/stock.gateway';

import { CompanyProfileSettings } from './company-profile';
import { FeatureSwitchesSettings } from './feature-switches';
import { GstRegistrationsSettings } from './gst-registrations';
import { checksAnswer } from './registration-checks.testing';
import { FirstMonthPolicy } from '../../accounts/assets/first-month-policy';

import type { CompanyProfile, RegistrationChecksQuery } from '@saha-textile/contracts';

/** A refused save of the company's settings says why, in the reader's language and in the shipped words. */

const DAY = '2026-12-26';
const FAILED: Record<string, string> = { profile: 'company_save_failed', features: 'features_save_failed' };
const COMPANY = {
	kind: 'proprietorship',
	legalName: 'K.R. Marketing',
	tradeName: 'Saha Textile',
	pan: 'DBYPS6736R',
	booksStartOn: '2026-04-01',
	proprietor: { name: 'Meera Dey', pan: 'DBYPS6736R', openingCapitalINR: 0 },
	otherBusinesses: [],
	partners: [],
	earlierDeeds: [],
	directors: [],
	shareholders: [],
	updatedAt: '2026-11-23T10:00:00.000Z',
	updatedBy: null,
} as unknown as CompanyProfile;

describe.each(['en', 'bn'] as const)('a refused save of the company’s settings, in %s', (lang) => {
	const answers = {
		registrations: () => of([]),
		registrationChecks: (asked: RegistrationChecksQuery) => of(checksAnswer(asked)),
		features: () => of({ rows: [], updatedAt: null }),
	};
	const setup = {
		gateways: [
			[CompanyGateway, answers],
			[StockGateway, { shopDetails: () => of({ gstin: null, registrationId: null }) }],
			[AccountsTemplatesGateway, {}],
		] as [never, never][],
		providers: [dayRules(DAY).provider],
		permissions: ['setting.index', 'company.edit'],
	};
	/** Each page with one change made and Save pressed, its save refused with this code: what its notice says. */
	const saves = {
		profile: async (code: string) => {
			const { page, notices } = refusedScreen(CompanyProfileSettings, lang, refusedByCode(code), setup);
			page.form.set(COMPANY);
			await page.save();
			return notices;
		},
		features: async (code: string) => {
			const { page, notices } = refusedScreen(FeatureSwitchesSettings, lang, refusedByCode(code), setup);
			page.toggle('budgets', true);
			await page.save();
			return notices;
		},
		registrations: async (code: string) => {
			const { page, notices } = refusedScreen(GstRegistrationsSettings, lang, refusedByCode(code), setup);
			const body = '19AAPFU0939F1Z';
			page.add();
			page.patch({
				gstin: `${body}${gstinCheckCharacter(body)}`,
				legalName: 'K.R. Marketing',
				tradeName: 'Saha Textile',
				from: DAY,
			});
			await page.save();
			return notices;
		},
		firstMonth: async (code: string) => {
			const { page, notices } = refusedScreen(FirstMonthPolicy, lang, refusedByCode(code), setup);
			page.from.set(DAY);
			await page.save();
			return notices;
		},
	};

	it.each([
		['profile', 'company_edit_needed', 'co_problem_company_edit_needed'],
		['profile', 'company_profile_needed', 'co_problem_company_profile_needed'],
		['profile', 'kind_locked_books_exist', 'co_problem_kind_locked_books_exist'],
		['features', 'company_edit_needed', 'co_problem_company_edit_needed'],
		['registrations', 'company_edit_needed', 'co_problem_company_edit_needed'],
		['registrations', 'gst_registration_not_found', 'co_problem_gst_registration_not_found'],
		['registrations', 'gstin_already_registered', 'co_problem_gstin_already_registered'],
		['firstMonth', 'company_profile_needed', 'assets_problem_company_profile_needed'],
	] as const)('%s: %s', async (page, code, key) => {
		expect(await saves[page](code)).toEqual([said(lang, key)]);
		expect(said(lang, key)).not.toBe(key);
	});

	it.each(['profile', 'features'] as const)('%s: a reason it has no words for is said in general', async (page) => {
		expect(await saves[page]('unheard_of')).toEqual([said(lang, FAILED[page] as string)]);
	});
});
