import { describe, expect, it } from 'vitest';

import { BanksGateway } from '@core/accounts/banks.gateway';
import { refusedScreen, refusedStep, said } from '@core/accounts/refused-screen.testing';
import { ReportsGateway } from '@core/accounts/reports.gateway';
import { CashGateway } from '@core/cash/cash.gateway';
import { CompanyGateway } from '@core/company/company.gateway';
import { LocationsGateway } from '@core/locations/locations.gateway';

import { LocationFormPage } from './location-form';
import { LocationPageView } from './location-page';

/** A refused step on a location's form or page says why, in the page's language. */

describe.each(['en', 'bn'] as const)('a refused step on a location, in %s', (lang) => {
	const words = (code: string, params?: Record<string, unknown>) => said(lang, `location_problem_${code}`, params);
	const gateways = [[LocationsGateway], [BanksGateway], [CashGateway], [CompanyGateway], [ReportsGateway]] as never;
	const permissions = ['location.edit', 'location.create'];

	it('its save, and being switched off, on the form', async () => {
		const save = async (refusal: object) => {
			const { page, notices } = refusedScreen(LocationFormPage, lang, refusal, {
				gateways,
				permissions,
				id: 'new',
			});
			await page.save();
			return notices;
		};
		expect(await save(refusedStep('location_not_found'))).toEqual([words('not_found')]);
		expect(await save(refusedStep('stale_revision'))).toEqual([said(lang, 'ship_err_stale_revision')]);
		expect(await save(refusedStep('shift_in_use', { shift: 'Evening', people: 'Priya' }))).toEqual([
			words('shift_in_use', { shift: 'Evening', people: 'Priya' }),
		]);
		expect(await save({ status: 0 })).toEqual([said(lang, 'location_save_failed')]);
	});

	it('being switched off, on its page: everything still open or held there, each with its count', async () => {
		const { page, notices } = refusedScreen(
			LocationPageView,
			lang,
			refusedStep('in_use', { open_cash_sheet: 1, stock_held: 8 }),
			{ gateways, permissions },
		);
		await page.toggleActive({ location: { id: 'loc_1', active: true } } as never);
		const list = [
			said(lang, 'location_in_use_open_cash_sheet', { count: 1 }),
			said(lang, 'location_in_use_stock_held', { count: 8 }),
		].join(', ');
		expect(notices).toEqual([words('in_use', { list })]);
	});
});
