import { ConflictException } from '@nestjs/common';
import {
	CompanyProfile,
	FeatureSwitches,
	gstinCheckCharacter,
	type CompanyProfileWrite,
	type GstRegistrationWrite,
} from '@saha-textile/contracts';
import { StaleVersionError } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { CompanyService } from '../src/company/company.service';
import type { OpeningStockDays } from '../src/purchasing/opening-stock-days';
import { dayChecks } from './day-checks';

/**
 * Settings › Company, its yearly turnover, the first-month policy, the registrations and the switches: a page read before
 * somebody else saved is refused with a conflict and its code, never a server fault, and leaves no line in the edit log.
 */

const READ_AT = '2026-12-01T04:30:00.000Z';
const profile = CompanyProfile.parse({
	kind: 'proprietorship',
	legalName: 'K.R. Marketing',
	tradeName: 'Saha Textile',
	pan: 'AAPFU0939F',
	financialYearStartMonth: 4,
	proprietor: { name: 'A. Owner', pan: 'AAPFU0939F', openingCapitalINR: 0 },
	booksStartOn: '2025-04-01',
	updatedAt: '2026-12-26T04:30:00.000Z',
});
const GSTIN = `19AAPFU0939F1Z${gstinCheckCharacter('19AAPFU0939F1Z')}`;
const registration = {
	gstin: GSTIN,
	legalName: 'K.R. Marketing',
	tradeName: 'Saha Textile',
	active: true,
	terms: {
		from: '2026-04-01',
		kind: 'regular',
		scheme: 'monthly',
		compositionRatePercent: null,
		lastYearTurnoverINR: 1_000_000,
		eInvoice: false,
		eInvoiceThirtyDays: false,
		annualReturn: false,
		reconciliationStatement: false,
		hsnDigits: 4,
	},
} satisfies GstRegistrationWrite;

/** What the store says when somebody saved since the page was read. */
const newer = new StaleVersionError('company_profile', 'company', {
	version: 0,
	updatedAt: profile.updatedAt ?? '',
	updatedBy: 'usr_b',
});

/** A store that answers every save with `failure`, as the real one does when the copy read is no longer the last. */
function setup(failure: Error, openingStock: Pick<OpeningStockDays, 'refuseMove' | 'moveWith'> | null = null) {
	const refuse = () => Promise.reject(failure);
	const audit = { append: vi.fn() };
	const store = {
		getProfile: async () => profile,
		saveProfile: refuse,
		listRegistrations: async () => [],
		getRegistration: async () => null,
		findRegistrationByGstin: async () => null,
		saveRegistration: refuse,
		getFeatures: async () => FeatureSwitches.parse({}),
		saveFeatures: refuse,
	};
	const templates = { booksSetUp: async () => false, ruleSetEntries: async () => [] };
	const service = new CompanyService(
		store as never,
		{ get: async () => null } as never,
		templates as never,
		audit as never,
		null,
		null,
		null,
		null,
		null,
		dayChecks(),
		null,
		openingStock,
	);
	const saves: [string, () => Promise<unknown>][] = [
		['company_profile_changed', () => service.saveProfile(profile as CompanyProfileWrite, 'usr_a', true, READ_AT)],
		['company_profile_changed', () => service.confirmBooksStart('2025-04-01', 'usr_a', true, READ_AT)],
		[
			'company_profile_changed',
			() =>
				service.saveAssetFirstMonth(
					{ from: '2027-01-01', basis: 'by_days', expectedUpdatedAt: READ_AT },
					'usr_a',
					true,
					new Date('2026-12-26T04:30:00.000Z'),
				),
		],
		[
			'company_profile_changed',
			() =>
				service.confirmTurnover(
					{
						financialYear: '2025-26',
						businessINR: 5_000_000,
						professionINR: 0,
						note: '',
						expectedUpdatedAt: READ_AT,
					},
					'usr_a',
					true,
				),
		],
		['gst_registration_changed', () => service.saveRegistration(null, registration, true, () => 'gst_1', 'usr_a')],
		['features_changed', () => service.saveFeatures({ locations: true }, 'usr_a', true, READ_AT)],
	];
	return { audit, saves, service };
}

describe('a company page saved over a newer copy', () => {
	it('is a conflict with its code on every save, and writes nothing in the edit log', async () => {
		const { audit, saves } = setup(newer);
		for (const [code, save] of saves) {
			const refused = await save().catch((error: unknown) => error);
			expect(refused).toBeInstanceOf(ConflictException);
			expect(refused).toMatchObject({ response: { message: code, issues: [{ code }] } });
		}
		expect(audit.append).not.toHaveBeenCalled();
	});

	it('is the same conflict when the books start moves, and the opening stock keeps its day', async () => {
		const asked: unknown[] = [];
		const moved = vi.fn();
		const { audit, service } = setup(newer, {
			refuseMove: async () => undefined,
			// As the real one does: the loads take the new day after the profile is saved, in one transaction.
			moveWith: async (start, save) => {
				asked.push(start);
				await save({} as never);
				moved();
			},
		});
		const later = { ...profile, booksStartOn: '2025-07-01' } as CompanyProfileWrite;
		for (const save of [
			() => service.confirmBooksStart('2025-07-01', 'usr_a', true, READ_AT),
			() => service.saveProfile(later, 'usr_a', true, READ_AT),
		]) {
			const refused = await save().catch((error: unknown) => error);
			expect(refused).toBeInstanceOf(ConflictException);
			expect(refused).toMatchObject({ response: { issues: [{ code: 'company_profile_changed' }] } });
		}
		const move = { from: '2025-04-01', to: '2025-07-01' };
		expect(asked).toEqual([move, move]);
		expect(moved).not.toHaveBeenCalled();
		expect(audit.append).not.toHaveBeenCalled();
	});

	it('keeps any other failure of the store as it is', async () => {
		const down = new Error('the store is down');
		for (const [, save] of setup(down).saves) await expect(save()).rejects.toBe(down);
	});
});
