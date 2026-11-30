import { describe, expect, it } from 'vitest';

import { BusinessWrite, OUTSIDE_INDIA_STATE, SupplierWrite, supplierPlaceIssues } from '../src';

/** Brief 26 revision 10, H1: a supplier outside India, on the supplier form and the business form. */

const india = {
	legalName: 'Bharat Weaves',
	kind: 'unregistered' as const,
	stateCode: '19',
	address: { line: '12 Lake Road', city: 'Kolkata', pin: '700029' },
	paymentTermsDays: 30,
};
const abroad = {
	...india,
	legalName: 'DigitalOcean LLC',
	stateCode: OUTSIDE_INDIA_STATE,
	address: { line: '101 Avenue of the Americas', city: 'New York', pin: 'NY 10013' },
	abroad: { countryCode: 'US', currency: 'USD' },
};
const problems = (input: unknown) =>
	SupplierWrite.safeParse(input).error?.issues.map((issue) => `${issue.path.join('.')}:${issue.message}`) ?? [];

describe('a supplier outside India (H1)', () => {
	it('takes a country, a currency and a foreign postal code, with no GSTIN or State', () => {
		expect(SupplierWrite.parse(abroad)).toMatchObject({
			stateCode: '96',
			abroad: { countryCode: 'US', currency: 'USD' },
		});
		expect(problems({ ...abroad, address: { ...abroad.address, pin: '' } })).toEqual([]);
	});

	it('refuses a GSTIN, a registered kind or an Indian State abroad, and "96" in India', () => {
		expect(problems({ ...abroad, stateCode: '19' })).toEqual(['stateCode:abroad_state']);
		expect(problems({ ...abroad, kind: 'composition', gstin: '19ABCDE1234F1Z5' })).toContain(
			'kind:abroad_has_no_gstin',
		);
		expect(problems({ ...india, stateCode: OUTSIDE_INDIA_STATE })).toEqual(['abroad:abroad_needs_country']);
		expect(problems({ ...abroad, abroad: { countryCode: 'usa', currency: 'US$' } })).toEqual([
			'abroad.countryCode:country_shape',
			'abroad.currency:currency_shape',
		]);
	});

	it('keeps a six-digit PIN in India', () => {
		expect(problems(india)).toEqual([]);
		expect(problems({ ...india, address: { ...india.address, pin: '7000' } })).toEqual(['address.pin:pin_shape']);
		expect(problems({ ...india, address: { ...india.address, pin: 'not a pin code!' } })).toContain(
			'address.pin:pin_shape',
		);
		expect(supplierPlaceIssues({ ...india, gstin: null, abroad: undefined })).toEqual([]);
	});

	it('is kept by the business form, whose PIN problem names the registered address', () => {
		const business = {
			...abroad,
			businessType: 'other',
			registeredAddress: abroad.address,
			sellsToUs: true,
			customer: null,
			supplier: { paymentTermsDays: 30 },
		};
		expect(BusinessWrite.parse(business).abroad).toEqual({ countryCode: 'US', currency: 'USD' });
		const local = {
			...business,
			stateCode: '19',
			abroad: null,
			registeredAddress: { ...india.address, pin: '12' },
		};
		expect(BusinessWrite.safeParse(local).error?.issues.map((i) => `${i.path.join('.')}:${i.message}`)).toEqual([
			'registeredAddress.pin:pin_shape',
		]);
		expect(BusinessWrite.safeParse({ ...business, stateCode: '19' }).error?.issues.map((i) => i.message)).toEqual([
			'abroad_state',
		]);
	});
});
