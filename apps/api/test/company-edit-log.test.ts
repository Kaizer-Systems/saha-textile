import {
	type AuditLog,
	CompanyProfile,
	gstinCheckCharacter,
	type CompanyProfileWrite,
	type FeatureSwitches,
	type GstRegistration,
} from '@saha-textile/contracts';
import type { CompanyRepository } from '@saha-textile/core-domain';
import { describe, expect, it } from 'vitest';

import { CompanyController } from '../src/company/company.controller';
import { CompanyService } from '../src/company/company.service';

/**
 * Settings › Company (accounts brief F1, J3): saving the profile or a GSTIN writes an edit log row with each changed
 * field, and Features counts how many records use each switch, refusing to switch one off while it is in use.
 */

class MemoryCompany implements CompanyRepository {
	profile: CompanyProfile | null = null;
	features: FeatureSwitches | null = null;
	regs = new Map<string, GstRegistration>();
	async getProfile() {
		return this.profile;
	}
	async saveProfile(p: CompanyProfile) {
		this.profile = p;
	}
	async listRegistrations() {
		return [...this.regs.values()];
	}
	async getRegistration(id: string) {
		return this.regs.get(id) ?? null;
	}
	async findRegistrationByGstin(gstin: string) {
		return [...this.regs.values()].find((r) => r.gstin === gstin) ?? null;
	}
	async saveRegistration(r: GstRegistration) {
		this.regs.set(r.id, r);
	}
	async getFeatures() {
		return this.features;
	}
	async saveFeatures(f: FeatureSwitches) {
		this.features = f;
	}
}

const shop = { get: async () => null, save: async () => undefined, nameHome: async () => undefined } as never;
const books = { booksSetUp: async () => false, ruleSetEntries: async () => [] } as never;
const GSTIN = `19AAPFU0939F1Z${gstinCheckCharacter('19AAPFU0939F1Z')}`;
const terms = {
	from: '2026-04-01',
	kind: 'regular',
	scheme: 'monthly',
	compositionRatePercent: null,
	lastYearTurnoverINR: 24_860_000,
	eInvoice: false,
	eInvoiceThirtyDays: false,
	annualReturn: true,
	reconciliationStatement: false,
	hsnDigits: 4,
} as const;
const setup = () => {
	const repo = new MemoryCompany();
	const rows: AuditLog[] = [];
	const audit = { append: async (row: AuditLog) => (rows.push(row), row) };
	return { repo, rows, service: new CompanyService(repo, shop, books, audit) };
};
const owner = { userId: 'usr_owner', permissions: ['setting.index', 'company.edit'] } as never;

describe('the company’s own edit log (F1)', () => {
	it('logs each changed field of the profile, and nothing for a save that changed nothing', async () => {
		const { service, rows } = setup();
		const write = {
			...CompanyProfile.parse({
				kind: 'proprietorship',
				legalName: 'K.R. Marketing',
				booksStartOn: '2026-04-01',
			}),
			proprietor: { name: 'Owner', pan: 'ABCPS1234D', openingCapitalINR: 0 },
		} as CompanyProfileWrite;
		const first = await service.saveProfile(write, 'usr_owner', true, null);
		expect(rows[0]).toMatchObject({
			action: 'company.profile.save',
			entityType: 'companyProfile',
			entityId: 'profile',
			actorUserId: 'usr_owner',
			retentionTier: 'books',
		});
		// The first save names every field it set; the counters and stamps are left out.
		expect(rows[0]?.diffs.map((d) => d.field)).toEqual(expect.arrayContaining(['kind', 'legalName', 'proprietor']));
		expect(rows[0]?.diffs.some((d) => ['revision', 'updatedAt', 'updatedBy'].includes(d.field))).toBe(false);
		const second = await service.saveProfile({ ...first, tradeName: 'Saha Textile' }, 'usr_owner', true, null);
		expect(rows[1]?.diffs).toEqual([{ field: 'tradeName', before: first.tradeName, after: 'Saha Textile' }]);
		await service.saveProfile(second, 'usr_owner', true, null);
		expect(rows).toHaveLength(2);
	});

	it('logs a GSTIN added and its later change, with who made it when they are known', async () => {
		const { service, rows } = setup();
		const write = { gstin: GSTIN, legalName: '', tradeName: '', terms, active: true };
		const added = await service.saveRegistration(null, write, true, () => 'gst_1');
		expect(rows[0]).toMatchObject({
			action: 'company.registration.save',
			entityType: 'gstRegistration',
			entityId: 'gst_1',
			actorUserId: null,
		});
		await service.saveRegistration(
			added.id,
			{ ...write, tradeName: 'Saha Textile' },
			true,
			() => added.id,
			'usr_ca',
			added.updatedAt,
		);
		expect(rows[1]).toMatchObject({ actorUserId: 'usr_ca' });
		expect(rows[1]?.diffs.map((d) => d.field)).toEqual(['tradeName']);
	});
});

describe('Settings › Features: what uses each switch (J3)', () => {
	it('shows each switch with its count, and refuses switching one off while it is in use', async () => {
		const { service } = setup();
		const counts = { payroll: 14, locations: 4 };
		const routes = new CompanyController(service, { counts: async () => counts });
		await service.saveFeatures({ payroll: true }, 'usr_owner', true, null);
		expect((await routes.features()).rows.find((r) => r.key === 'payroll')).toMatchObject({ on: true, inUse: 14 });
		await expect(
			routes.saveFeatures({ on: { payroll: false }, expectedUpdatedAt: null }, owner),
		).rejects.toMatchObject({ response: { message: 'feature_in_use:payroll' } });
		expect(
			(await routes.saveFeatures({ on: { fixed_assets: true }, expectedUpdatedAt: null }, owner)).on,
		).toMatchObject({
			payroll: true,
			fixed_assets: true,
		});
	});

	it('counts nothing without the count reads, and the GSTIN routes pass who saved', async () => {
		const { service, rows } = setup();
		const routes = new CompanyController(service);
		expect((await routes.features()).rows.every((r) => r.inUse === 0)).toBe(true);
		const write = { gstin: GSTIN, legalName: '', tradeName: '', terms, active: true };
		const added = await routes.addRegistration(write, owner);
		const change = { ...write, legalName: 'Saha Textile', expectedUpdatedAt: added.updatedAt };
		await routes.saveRegistration(added.id, change, owner);
		expect(rows.map((r) => [r.action, r.actorUserId])).toEqual([
			['company.registration.save', 'usr_owner'],
			['company.registration.save', 'usr_owner'],
		]);
	});
});
