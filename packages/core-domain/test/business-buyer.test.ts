import { describe, expect, it } from 'vitest';

import { businessBuyer, businessLine, invoiceBuyerName, PERSONAL_BUYER } from '../src/orders/business-buyer';

/** Buying as a business at the shop checkout (owner OD7, 27 Nov). */

const kolkata = { countryCode: 'IN', gstStateCode: '19' };
const london = { countryCode: 'GB', gstStateCode: null };

describe('business buyer (OD7)', () => {
	it('keeps nothing for a personal order', () => {
		expect(businessBuyer({ kind: 'personal', gstin: '19AAAAA0000A1ZZ' }, kolkata, 'IN')).toEqual({
			details: PERSONAL_BUYER,
		});
	});

	it('keeps an Indian business with a GSTIN of its billing State, or with none', () => {
		expect(
			businessBuyer({ kind: 'business', businessName: ' Rang Mahal ', gstin: '19aaaaa0000a1zz' }, kolkata, 'in'),
		).toEqual({ details: { businessName: 'Rang Mahal', gstin: '19AAAAA0000A1ZZ', taxId: null } });
		expect(businessBuyer({ kind: 'business', businessName: 'Rang Mahal', gstin: '  ' }, kolkata, 'IN')).toEqual({
			details: { businessName: 'Rang Mahal', gstin: null, taxId: null },
		});
	});

	it('refuses a GSTIN of another State, a GSTIN abroad and a foreign tax ID at home', () => {
		expect(businessBuyer({ kind: 'business', businessName: 'A', gstin: '27AAAAA0000A1Z5' }, kolkata, 'IN')).toEqual(
			{
				problem: 'gstin_state_mismatch',
			},
		);
		expect(
			businessBuyer(
				{ kind: 'business', businessName: 'A', gstin: '19AAAAA0000A1ZZ' },
				{ countryCode: 'IN', gstStateCode: null },
				'IN',
			),
		).toEqual({ problem: 'gstin_state_mismatch' });
		expect(businessBuyer({ kind: 'business', businessName: 'A', gstin: '19AAAAA0000A1ZZ' }, london, 'IN')).toEqual({
			problem: 'gstin_abroad',
		});
		expect(businessBuyer({ kind: 'business', businessName: 'A', taxId: 'GB123' }, kolkata, 'IN')).toEqual({
			problem: 'tax_id_in_home_country',
		});
	});

	it('keeps a business abroad with its own tax ID, or with none and no name given', () => {
		expect(
			businessBuyer({ kind: 'business', businessName: 'Loom Ltd', taxId: ' GB 123 456 789 ' }, london, 'IN'),
		).toEqual({
			details: { businessName: 'Loom Ltd', gstin: null, taxId: 'GB 123 456 789' },
		});
		expect(businessBuyer({ kind: 'business' }, london, 'IN')).toEqual({
			details: { businessName: null, gstin: null, taxId: null },
		});
	});

	it('bills the business by name when there is one', () => {
		expect(invoiceBuyerName({ name: 'Kavya Sharma', businessName: 'Rang Mahal' })).toBe('Rang Mahal');
		expect(invoiceBuyerName({ name: 'Kavya Sharma', businessName: null })).toBe('Kavya Sharma');
		expect(invoiceBuyerName({ name: 'Kavya Sharma' })).toBe('Kavya Sharma');
	});
});

describe('the business in one line (OD7 B5)', () => {
	it('names the business with its GSTIN, else its tax ID, else alone; nothing for a personal order', () => {
		expect(businessLine({ businessName: 'Rang Mahal', gstin: '29AAKFR1234M1ZU', taxId: null })).toBe(
			'Rang Mahal · GSTIN 29AAKFR1234M1ZU',
		);
		expect(businessLine({ businessName: 'Thames Silks', taxId: 'GB123456789' })).toBe(
			'Thames Silks · Tax ID GB123456789',
		);
		expect(businessLine({ businessName: 'Rang Mahal' })).toBe('Rang Mahal');
		expect(businessLine({})).toBeNull();
		expect(businessLine(undefined)).toBeNull();
	});
});
