import { gstinCheckCharacter } from '@saha-textile/contracts';
import { of } from 'rxjs';
import { describe, expect, it } from 'vitest';

import { AccountsTemplatesGateway } from '@core/accounts/accounts-templates.gateway';
import { refusedByCode, refusedScreen, said } from '@core/accounts/refused-screen.testing';
import { CompanyGateway } from '@core/company/company.gateway';
import { limitSaid } from '@core/company/limit-said';
import { dayRules } from '@core/date-rules/day-rules.testing';
import { LocationsGateway } from '@core/locations/locations.gateway';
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
			[LocationsGateway, {}],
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
		registrations: async (code: string, params?: Record<string, string | number>) => {
			const { page, notices } = refusedScreen(GstRegistrationsSettings, lang, refusedByCode(code, params), setup);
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
		['profile', 'books_year_fixed_by_law', 'refused_books_year_fixed_by_law'],
		['features', 'company_edit_needed', 'co_problem_company_edit_needed'],
		['registrations', 'company_edit_needed', 'co_problem_company_edit_needed'],
		['registrations', 'gst_registration_not_found', 'co_problem_gst_registration_not_found'],
		['registrations', 'gstin_already_registered', 'co_problem_gstin_already_registered'],
		['firstMonth', 'company_profile_needed', 'assets_problem_company_profile_needed'],
	] as const)('%s: %s', async (page, code, key) => {
		expect(await saves[page](code)).toEqual([said(lang, key)]);
		expect(said(lang, key)).not.toBe(key);
	});

	it.each([
		['proprietor_needed'],
		['partners_two_or_more'],
		['partner_shares_total_100'],
		['llp_two_designated_partners'],
		['opc_one_shareholder'],
		['opc_nominee_needed'],
		['company_two_directors'],
		['company_one_director'],
		['cin_needed'],
		['llpin_needed'],
		['paid_up_over_authorised'],
		['deed_dates_out_of_order'],
	])('profile: %s, which the page finds itself before it sends', async (code) => {
		expect(await saves.profile(code)).toEqual([said(lang, `co_problem_${code}`)]);
		expect(said(lang, `co_problem_${code}`)).not.toBe(`co_problem_${code}`);
	});

	it.each([
		['qrmp_over_limit'],
		['composition_over_limit'],
		['composition_rate_needed'],
		['isd_monthly_only'],
		['dates_out_of_order'],
	])('registrations: %s, in the words under the form', async (code) => {
		expect(await saves.registrations(code)).toEqual([said(lang, `gst_problem_${code}`, { limit: '' })]);
		expect(said(lang, `gst_problem_${code}`)).not.toBe(`gst_problem_${code}`);
	});

	it('registrations: a quarterly return names the turnover the API allows', async () => {
		const [notice] = await saves.registrations('qrmp_over_limit', { limitINR: 50_000_000 });
		const limit = limitSaid(50_000_000, (key, params) => said(lang, key, params));
		expect(notice).toBe(said(lang, 'gst_problem_qrmp_over_limit', { limit }));
		expect(notice).toContain(limit);
	});

	it('features: a switch in use, and one that waits for another, are named', async () => {
		const its = (en: string, bn: string) => [lang === 'en' ? en : bn];
		expect(await saves.features('feature_in_use:payroll')).toEqual(
			its(
				'“Payroll” is in use, so it can’t be switched off. Open this page again to see by how many records.',
				'“পে-রোল” ব্যবহারে আছে, তাই বন্ধ করা যায় না। কতগুলো রেকর্ডে আছে দেখতে পেজটা আবার খুলুন।',
			),
		);
		expect(await saves.features('feature_needs:stores:locations')).toEqual(
			its(
				'Switch on “More than one location” first: “Stores and counter sales” needs it.',
				'আগে “একাধিক লোকেশন” চালু করুন: “দোকান আর কাউন্টারে বিক্রি”-এর জন্য সেটা লাগে।',
			),
		);
	});

	it.each(['profile', 'features'] as const)('%s: a reason it has no words for is said in general', async (page) => {
		expect(await saves[page]('unheard_of')).toEqual([said(lang, FAILED[page] as string)]);
	});
});
