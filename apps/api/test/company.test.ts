import { ForbiddenException } from '@nestjs/common';
import {
	type AuditLog,
	CompanyProfile,
	gstinCheckCharacter,
	type CompanyProfileWrite,
	type FeatureSwitches,
	type GstRegistration,
} from '@saha-textile/contracts';
import type { CompanyRepository, ShopDetailsRepository } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { CompanyModule } from '../src/company/company.module';
import { CompanyService } from '../src/company/company.service';
import { dayChecks, dayRefusal } from './day-checks';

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
const shop = (gstin: string | null): ShopDetailsRepository => ({
	get: async () => ({ legalName: 'Shop Legal', tradeName: 'Shop', gstin }) as never,
	save: async () => undefined,
	nameHome: async () => undefined,
});
/** Whether the books are set up. */
const books = (setUp: boolean) => ({ booksSetUp: async () => setUp, ruleSetEntries: async () => [] }) as never;
/** The audit log the Features switch writes to (wallet brief W24: the switch is edit-logged). */
const edits = (rows: AuditLog[] = []) => ({
	append: async (row: AuditLog) => {
		rows.push(row);
		return row;
	},
});
const DAY = '2026-04-10';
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

describe('Settings › Company (accounts brief J, CT, G1–G2)', () => {
	it('starts from Shop details until a profile is saved', async () => {
		const service = new CompanyService(new MemoryCompany(), shop(GSTIN), books(false), edits());
		const profile = await service.profile();
		expect(profile).toMatchObject({ legalName: 'Shop Legal', tradeName: 'Shop', pan: 'AAPFU0939F' });
	});

	it('saves a profile only with company.edit, and refuses one that misses what its kind needs', async () => {
		const repo = new MemoryCompany();
		const service = new CompanyService(repo, shop(null), books(false), edits());
		const write = CompanyProfile.parse({
			kind: 'proprietorship',
			booksStartOn: '2026-04-01',
		}) as CompanyProfileWrite;
		await expect(service.saveProfile(write, 'u1', false, null)).rejects.toBeInstanceOf(ForbiddenException);
		await expect(service.saveProfile(write, 'u1', true, null)).rejects.toMatchObject({
			response: { message: 'proprietor_needed' },
		});
		const ok = { ...write, proprietor: { name: 'Owner', pan: 'ABCPS1234D', openingCapitalINR: 0 } };
		const saved = await service.saveProfile(ok, 'u1', true, null);
		expect(saved).toMatchObject({ revision: 1, updatedBy: 'u1' });
		expect(repo.profile?.proprietor?.name).toBe('Owner');
	});

	it('adds a GSTIN once, keeps dated terms, and refuses terms that break the scheme rules', async () => {
		const repo = new MemoryCompany();
		const service = new CompanyService(repo, shop(null), books(false), edits());
		const added = await service.saveRegistration(
			null,
			{ gstin: GSTIN, legalName: '', tradeName: '', terms, active: true },
			true,
			() => 'gst_1',
		);
		await expect(
			service.saveRegistration(
				null,
				{ gstin: GSTIN, legalName: '', tradeName: '', terms, active: true },
				true,
				() => 'gst_2',
			),
		).rejects.toMatchObject({
			response: { message: 'gstin_already_registered', issues: [{ code: 'gstin_already_registered' }] },
		});
		const later = await service.saveRegistration(
			added.id,
			{
				gstin: GSTIN,
				legalName: '',
				tradeName: '',
				terms: { ...terms, from: '2026-10-01', scheme: 'qrmp' },
				active: true,
			},
			true,
			() => added.id,
			null,
			added.updatedAt,
		);
		expect(later.terms.map((t) => [t.from, t.scheme])).toEqual([
			['2026-10-01', 'qrmp'],
			['2026-04-01', 'monthly'],
		]);
		await expect(
			service.saveRegistration(
				added.id,
				{
					gstin: GSTIN,
					legalName: '',
					tradeName: '',
					terms: { ...terms, scheme: 'qrmp', lastYearTurnoverINR: 60_000_000 },
					active: true,
				},
				true,
				() => added.id,
			),
		).rejects.toMatchObject({
			response: {
				message: 'qrmp_over_limit',
				issues: [{ code: 'qrmp_over_limit', params: { limitINR: 50_000_000 } }],
			},
		});
		// Before quarterly returns began no limit is in force, so the refusal names none.
		const early = { ...terms, from: '2020-12-01', scheme: 'qrmp' } as const;
		await expect(
			service.saveRegistration(
				null,
				{ gstin: GSTIN, legalName: '', tradeName: '', terms: early, active: true },
				true,
				() => 'gst_2',
			),
		).rejects.toMatchObject({ response: { issues: [{ code: 'qrmp_over_limit', params: {} }] } });
	});

	it('starts no terms inside a month whose return the GSTIN filed, and keeps the same terms sent again', async () => {
		const filings = [{ gstRegistrationId: 'gst_1', returnType: 'GSTR-1', month: '2026-04', months: [] }];
		const repo = new MemoryCompany();
		const over = [null, null, null, null, null, dayChecks(), { list: async () => filings as never }] as const;
		const service = new CompanyService(repo, shop(null), books(false), edits(), ...over);
		const save = (id: string | null, change: object = {}, tradeName = '') =>
			service.saveRegistration(
				id,
				{ gstin: GSTIN, legalName: '', tradeName, terms: { ...terms, ...change }, active: true },
				true,
				() => 'gst_1',
				null,
				id && (repo.regs.get(id)?.updatedAt ?? null),
			);
		// A new GSTIN filed nothing here, whatever another one did.
		await save(null);
		for (const change of [{ scheme: 'qrmp' }, { from: '2026-04-30' }])
			await expect(save('gst_1', change)).rejects.toMatchObject(dayRefusal('date_gst_filed'));
		await expect(save('gst_1', { from: '2031-04-01' })).rejects.toMatchObject(dayRefusal('date_beyond_horizon'));
		expect(await save('gst_1', {}, 'Saha Textile')).toMatchObject({ tradeName: 'Saha Textile' });
		expect((await save('gst_1', { from: '2026-05-01', scheme: 'qrmp' })).terms.map((t) => t.from)).toEqual([
			'2026-05-01',
			'2026-04-01',
		]);
	});

	it('switches features with their needs, and refuses switching off one in use', async () => {
		const repo = new MemoryCompany();
		const service = new CompanyService(repo, shop(null), books(false), edits());
		await expect(service.saveFeatures({ stores: true }, 'u1', true, null)).rejects.toMatchObject({
			response: { message: 'feature_needs:stores:locations' },
		});
		await service.saveFeatures({ stores: true, locations: true }, 'u1', true, null);
		expect((await service.features()).rows.find((row) => row.key === 'stores')).toMatchObject({
			on: true,
			needs: ['locations'],
		});
		await expect(
			service.saveFeatures({ locations: false }, 'u1', true, null, { locations: 3 }),
		).rejects.toMatchObject({ response: { message: 'feature_in_use:locations' } });
		// The page opened again is given the same count the refusal went by.
		expect((await service.features({ locations: 3 })).rows.find((row) => row.key === 'locations')).toMatchObject({
			on: true,
			inUse: 3,
		});
	});

	it('logs who turned a switch from what to what, and logs nothing when nothing changed (W24)', async () => {
		const rows: AuditLog[] = [];
		const service = new CompanyService(new MemoryCompany(), shop(null), books(false), edits(rows));
		await service.saveFeatures({ paypal: true, business_accounts: true }, 'adm_owner', true, null);
		await service.saveFeatures({ paypal_set_off: true, paypal: true }, 'adm_owner', true, null);
		await service.saveFeatures({ paypal_set_off: true }, 'adm_owner', true, null);
		await service.saveFeatures({ paypal_set_off: false }, null, true, null);
		expect(
			rows.map((row) => [row.actorUserId, row.action, row.entityType, row.entityId, row.retentionTier]),
		).toEqual([
			['adm_owner', 'company.features.save', 'featureSwitches', 'features', 'books'],
			['adm_owner', 'company.features.save', 'featureSwitches', 'features', 'books'],
			[null, 'company.features.save', 'featureSwitches', 'features', 'books'],
		]);
		expect(rows.map((row) => row.diffs)).toEqual([
			[
				{ field: 'business_accounts', before: false, after: true },
				{ field: 'paypal', before: false, after: true },
			],
			[{ field: 'paypal_set_off', before: false, after: true }],
			[{ field: 'paypal_set_off', before: true, after: false }],
		]);
	});

	const owner = { proprietor: { name: 'Owner', pan: 'ABCPS1234D', openingCapitalINR: 0 } };
	const prop = {
		...(CompanyProfile.parse({ kind: 'proprietorship', booksStartOn: '2026-04-01' }) as CompanyProfileWrite),
		...owner,
	};
	const firm = CompanyProfile.parse({
		kind: 'partnership',
		booksStartOn: '2026-04-01',
		partners: [
			{ id: 'p1', name: 'Rina Das', pan: 'AAAPD1234K', profitSharePercent: 50 },
			{ id: 'p2', name: 'Amit Sen', pan: 'AAAPS1234L', profitSharePercent: 50 },
		],
	}) as CompanyProfileWrite;
	const kindLocked = { response: { message: 'kind_locked_books_exist' } };

	it('keeps the kind once the books are set up: another kind starts in a new system', async () => {
		const locked = new CompanyService(new MemoryCompany(), shop(null), books(true), edits());
		expect((await locked.saveProfile(prop, 'u1', true, null)).kind).toBe('proprietorship');
		await expect(locked.saveProfile(firm, 'u1', true, null)).rejects.toMatchObject(kindLocked);
		// No books yet: the kind is chosen, and a slip put right.
		const free = new CompanyService(new MemoryCompany(), shop(null), books(false), edits());
		for (const write of [firm, prop, firm])
			expect((await free.saveProfile(write, 'u1', true, null)).kind).toBe(write.kind);
	});

	it('keeps the kind once a saved company holds entries, set up or not; the first choice is free', async () => {
		const posted = { postedDays: async () => [{ kind: 'journal', sourceType: null, first: DAY, last: DAY }] };
		const service = new CompanyService(new MemoryCompany(), shop(null), books(false), edits(), posted);
		expect((await service.saveProfile(prop, 'u1', true, null)).kind).toBe('proprietorship');
		await expect(service.saveProfile(firm, 'u1', true, null)).rejects.toMatchObject(kindLocked);
		const first = new CompanyService(new MemoryCompany(), shop(null), books(false), edits(), posted);
		expect((await first.saveProfile(firm, 'u1', true, null)).kind).toBe('partnership');
	});

	it('saves another kind in its turn, and refuses it when the books were set up since it was judged', async () => {
		const TX = { session: 'tx' };
		const build = (setUpSince: boolean) => {
			const repo = new MemoryCompany();
			const taken: unknown[][] = [];
			const service = new CompanyService(
				repo,
				shop(null),
				{
					booksSetUp: async (context?: unknown) => !!context && setUpSince,
					ruleSetEntries: async () => [],
				} as never,
				edits(),
				...([null, null, null, null, null, null, null, null] as const),
				{ takeTurns: async (...turn) => void taken.push(turn) },
				{ withTransaction: (work) => work(TX) },
			);
			return { repo, taken, service };
		};
		const free = build(false);
		await free.service.saveProfile(prop, 'u1', true, null);
		// The books read a company nobody saved as a proprietorship, so that save takes no turn.
		expect(free.taken).toEqual([]);
		await free.service.saveProfile(firm, 'u1', true, null);
		expect([free.taken, free.repo.profile?.kind]).toEqual([[[['companyKind'], null, TX]], 'partnership']);
		const late = build(true);
		await late.service.saveProfile(prop, 'u1', true, null);
		await expect(late.service.saveProfile(firm, 'u1', true, null)).rejects.toMatchObject(kindLocked);
		expect(late.repo.profile?.kind).toBe('proprietorship');
	});

	it('judges a profile before it writes it, and writes it with its line in one step', async () => {
		const repo = new MemoryCompany();
		const append = vi.fn(async (row: AuditLog, _context?: unknown) => row);
		const step = { session: 'tx' };
		const service = new CompanyService(
			repo,
			shop(null),
			books(false),
			{ append },
			...([null, null, null, null, null, null, null, null, null] as const),
			{ withTransaction: (work) => work(step) },
		);
		const refused = service.profileToSave({ ...prop, proprietor: null }, 'u1', true, null);
		await expect(refused).rejects.toMatchObject({ response: { message: 'proprietor_needed' } });
		const { profile, save } = await service.profileToSave(prop, 'u1', true, null);
		expect([profile.kind, repo.profile, append.mock.calls]).toEqual(['proprietorship', null, []]);
		await save();
		expect(repo.profile).toEqual(profile);
		expect(append.mock.calls.map(([row, context]) => [row.action, context])).toEqual([
			['company.profile.save', step],
		]);
	});

	it('lists registrations, refuses edits without company.edit or to an unknown id, and reads features before any save', async () => {
		const repo = new MemoryCompany();
		const service = new CompanyService(repo, shop(null), books(false), edits());
		expect(await service.registrations()).toEqual([]);
		const write = { gstin: GSTIN, legalName: '', tradeName: '', terms, active: true };
		const refused = (code: string) => ({ response: { issues: [{ code }] } });
		const unasked = await service.saveRegistration(null, write, false, () => 'x').catch((error: unknown) => error);
		expect(unasked).toBeInstanceOf(ForbiddenException);
		expect(unasked).toMatchObject(refused('company_edit_needed'));
		await expect(service.saveRegistration('gst_none', write, true, () => 'x')).rejects.toMatchObject(
			refused('gst_registration_not_found'),
		);
		const added = await service.saveRegistration(null, write, true, () => 'gst_1');
		const now = () => repo.regs.get(added.id)?.updatedAt ?? null;
		const save = (body: Parameters<CompanyService['saveRegistration']>[1], copy = now()) =>
			service.saveRegistration(added.id, body, true, () => added.id, null, copy);
		for (const from of ['2026-07-01', '2026-01-01']) await save({ ...write, terms: { ...terms, from } });
		expect((await service.registrations())[0]?.terms.map((t) => t.from)).toEqual([
			'2026-07-01',
			'2026-04-01',
			'2026-01-01',
		]);
		// Audit V-01: the credit brought forward is recorded from the GST returns, and a save here keeps it.
		const openingCredit = { month: '2026-03', cgstINR: 100, sgstINR: 100, igstINR: 0 } as never;
		repo.regs.set(added.id, { ...(repo.regs.get(added.id) as GstRegistration), openingCredit });
		expect((await save(write)).openingCredit).toEqual(openingCredit);
		// A form filled from an older copy is refused, and the refusal tells nothing of the registration.
		for (const copy of ['2026-04-01T00:00:00.000Z', null]) {
			const error = await save({ ...write, tradeName: 'Old' }, copy).catch((refused: unknown) => refused);
			expect(error).toMatchObject(refused('stale_revision'));
			expect(JSON.stringify((error as { response: unknown }).response)).not.toContain(GSTIN);
		}
		expect((await service.registrations())[0]?.tradeName).toBe('');
		expect((await service.features()).updatedAt).toBeNull();
		await expect(service.saveFeatures({}, 'u1', false, null)).rejects.toBeInstanceOf(ForbiddenException);
	});

	it('reads the saved profile, and an empty one when there are no shop details either', async () => {
		const repo = new MemoryCompany();
		repo.profile = CompanyProfile.parse({ kind: 'llp', legalName: 'Saved' });
		expect((await new CompanyService(repo, shop(null), books(false), edits()).profile()).legalName).toBe('Saved');
		const none = { get: async () => null, save: async () => undefined } as never;
		expect(await new CompanyService(new MemoryCompany(), none, books(false), edits()).profile()).toMatchObject({
			legalName: '',
			tradeName: '',
			pan: null,
		});
		expect(
			(await new CompanyService(new MemoryCompany(), shop(null), books(false), edits()).profile()).pan,
		).toBeNull();
		expect(new CompanyModule()).toBeInstanceOf(CompanyModule);
	});
});
