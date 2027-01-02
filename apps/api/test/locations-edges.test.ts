import { ForbiddenException, NotFoundException } from '@nestjs/common';
import type { AdminUserLocations, Location, LocationUpdate, LocationWrite } from '@saha-textile/contracts';
import {
	type CompanyRepository,
	type LocationRepository,
	type ShopDetailsRepository,
	StaleVersionError,
} from '@saha-textile/core-domain';
import { describe, expect, it } from 'vitest';

import { LocationsService } from '../src/locations/locations.service';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('location_problem_');

class MemoryLocations implements LocationRepository {
	rows = new Map<string, Location>();
	users = new Map<string, AdminUserLocations>();
	saveError: Error | null = null;
	listCalls = 0;
	failFirstList = false;
	async list() {
		this.listCalls += 1;
		if (this.failFirstList && this.listCalls === 1) throw new Error('database down');
		return [...this.rows.values()];
	}
	async get(id: string) {
		return this.rows.get(id) ?? null;
	}
	async save(l: Location) {
		if (this.saveError) throw this.saveError;
		this.rows.set(l.id, l);
	}
	async adminUserLocations(id: string) {
		return this.users.get(id) ?? null;
	}
	async saveAdminUserLocations(v: AdminUserLocations) {
		this.users.set(v.userId, v);
	}
	async allAdminUserLocations() {
		return [...this.users.values()];
	}
	async saveAdminUserPlaces(userId: string, places: Partial<AdminUserLocations>, options: { resetChip: boolean }) {
		const current = (await this.adminUserLocations(userId)) ?? ({ userId } as AdminUserLocations);
		await this.saveAdminUserLocations({
			...current,
			...places,
			...(options.resetChip ? { currentLocationId: null } : {}),
		} as AdminUserLocations);
	}
	async setChip(userId: string, currentLocationId: string | null) {
		const current = (await this.adminUserLocations(userId)) ?? ({ userId } as AdminUserLocations);
		await this.saveAdminUserLocations({ ...current, currentLocationId } as AdminUserLocations);
	}
}

/**
 * Setting a person's places moved to `PeoplePlacesService` with the grant rules (Users and Roles round 3); the cases
 * here only need a person's places to be there, so they write the record itself.
 */
const savePlaces = async (
	repo: { saveAdminUserLocations(value: AdminUserLocations): Promise<void> },
	userId: string,
	write: { worksAt: string[]; homeLocationId: string | null; maySwitch?: boolean; maySeeAll?: boolean },
): Promise<AdminUserLocations> => {
	const next = {
		userId,
		worksAt: write.worksAt,
		looksAt: [],
		homeLocationId: write.homeLocationId ?? write.worksAt[0] ?? null,
		maySwitch: write.maySwitch ?? false,
		maySeeAll: write.maySeeAll ?? false,
		currentLocationId: null,
		updatedAt: null,
	} as AdminUserLocations;
	await repo.saveAdminUserLocations(next);
	return next;
};

const shopWith = (details: Record<string, unknown> | null): ShopDetailsRepository => ({
	get: async () => details as never,
	save: async () => undefined,
	nameHome: async () => undefined,
});
const company = {
	findRegistrationByGstin: async () => null,
	getRegistration: async (id: string) => (id === 'reg_wb' ? { id, stateCode: '19' } : null),
} as unknown as CompanyRepository;
const write = (patch: Partial<LocationWrite> = {}): LocationWrite => ({
	name: 'Sreerampore warehouse',
	shortCode: 'SRP',
	warehouse: true,
	store: false,
	office: false,
	courierPickup: false,
	shipsOnline: false,
	showOnStoresPage: false,
	storeLocationId: null,
	address: 'Simla, Sreerampore',
	pin: '712203',
	city: 'Sreerampore',
	stateCode: '19',
	phone: '',
	openingHours: '',
	shopsEstablishmentNo: '',
	gstRegistrationId: null,
	invoiceIdentity: 'company',
	counterCashBox: false,
	pettyCashFloatINR: 0,
	active: true,
	expectedUpdatedAt: null,
	...patch,
});
/** A change over the copy the form was filled from. */
const over = ({ updatedAt }: Location, patch: Partial<LocationWrite> = {}): LocationUpdate => ({
	...write(patch),
	expectedUpdatedAt: updatedAt,
});
const staff = { userId: 'usr_staff', sessionId: 's', audience: 'admin', role: 'admin', permissions: [] } as never;
const roles = { findByKey: async () => null } as never;
const assignments = { findActive: async () => null } as never;
const service = (repo = new MemoryLocations(), shop = shopWith(null)) =>
	new LocationsService(repo, shop, company, roles, assignments);

describe('locations: the remaining cases', () => {
	it('makes no first location when the shop has no GSTIN and address, and tries again after a failed start', async () => {
		const repo = new MemoryLocations();
		repo.failFirstList = true;
		const svc = service(repo, shopWith({ gstin: null, address: '' }));
		await expect(svc.list(undefined)).rejects.toThrow('database down');
		expect(await svc.list(undefined)).toEqual([]);
	});

	it('reads a location that was added as it is now, and says of one that is gone that it was saved', async () => {
		const svc = service();
		const { id } = await svc.create(write(), 'usr_1');
		expect(await svc.added(id)).toMatchObject({ id, name: write().name, updatedBy: 'usr_1' });
		await expect(svc.added('loc_gone')).rejects.toMatchObject({
			response: { issues: [{ code: 'once_saved_removed' }] },
		});
	});

	it('seeds a first location without a known registration', async () => {
		const repo = new MemoryLocations();
		const svc = service(
			repo,
			shopWith({
				legalName: 'X',
				tradeName: 'Y',
				gstin: '19DBYPS6736R1ZZ',
				address: 'A road',
				city: 'Barasat',
				pin: '700124',
			}),
		);
		const scope = await svc.scope(undefined);
		expect(scope.all).toBe(false);
		// Someone signed out sees no place; the seeded one is in the store.
		await svc.list(undefined);
		const rows = await repo.list();
		expect(rows).toHaveLength(1);
		expect(rows[0]?.gstRegistrationId).toBeNull();
	});

	it('keeps the first location another API copy made at the same moment, and passes any other failure on', async () => {
		const details = shopWith({
			legalName: 'X',
			tradeName: 'Y',
			gstin: '19DBYPS6736R1ZZ',
			address: 'A road',
			city: 'Barasat',
			pin: '700124',
		});
		// Both copies read an empty list; the other one saves first, so this one's short code is refused.
		const repo = new MemoryLocations();
		repo.saveError = new Error('short_code_taken');
		await expect(service(repo, details).list(undefined)).resolves.toEqual([]);
		const broken = new MemoryLocations();
		broken.saveError = new Error('database down');
		await expect(service(broken, details).list(undefined)).rejects.toThrow('database down');
	});

	it('updates a location over the copy read, and switches it off; unknown ones are refused', async () => {
		const repo = new MemoryLocations();
		const svc = service(repo);
		const made = await svc.create(write(), 'adm');
		const renamed = await svc.update(made.id, over(made, { name: 'Renamed' }), 'adm');
		expect(renamed.name).toBe('Renamed');
		expect((await svc.update(made.id, over(renamed, { name: 'Again' }), null)).name).toBe('Again');
		expect((await svc.setActive(made.id, false, 'adm')).active).toBe(false);
		for (const step of [
			() => svc.update('loc_none', over(made), null),
			() => svc.setActive('loc_none', true, null),
		]) {
			const refused = await step().catch((error: unknown) => error);
			expect(refused).toBeInstanceOf(NotFoundException);
			expect(refused).toMatchObject({ response: { issues: [{ code: 'location_not_found' }] } });
		}
	});

	it('names a short code another place took while a change was saved, and passes any other failure on', async () => {
		const repo = new MemoryLocations();
		const svc = service(repo);
		const made = await svc.create(write(), 'adm');
		repo.saveError = new Error('short_code_taken');
		await expect(svc.update(made.id, over(made, { shortCode: 'XYZ' }), 'adm')).rejects.toMatchObject({
			status: 400,
			response: { issues: [{ code: 'short_code_taken' }] },
		});
		// Opened in two tabs: the second save is told that the first one went through, never "something went wrong".
		repo.saveError = new StaleVersionError('location', made.id, { version: 0, updatedAt: '', updatedBy: null });
		await expect(svc.update(made.id, over(made, { name: 'Second tab' }), 'adm')).rejects.toMatchObject({
			status: 409,
			response: { issues: [{ code: 'stale_revision' }] },
		});
		repo.saveError = new Error('database down');
		await expect(svc.update(made.id, over(made, { shortCode: 'XYZ' }), 'adm')).rejects.toThrow('database down');
	});

	it('refuses an unknown registration, and lets a save failure other than a taken code through', async () => {
		const repo = new MemoryLocations();
		const svc = service(repo);
		await expect(svc.create(write({ gstRegistrationId: 'reg_none' }), null)).rejects.toMatchObject({
			status: 400,
			response: { issues: [{ code: 'gst_registration_unknown' }] },
		});
		repo.saveError = new Error('database down');
		await expect(svc.create(write(), null)).rejects.toThrow('database down');
		repo.saveError = 'not an error' as never;
		await expect(svc.create(write({ shortCode: 'XYZ' }), null)).rejects.toBe('not an error');
	});

	it('moves the pill among a person’s own locations and “All my locations”, for nobody else and nowhere else', async () => {
		const repo = new MemoryLocations();
		const svc = service(repo);
		const made = await svc.create(write(), null);
		const other = await svc.create(write({ shortCode: 'GRH' }), null);
		await expect(svc.setChip(undefined, made.id)).rejects.toBeInstanceOf(ForbiddenException);
		await savePlaces(repo, 'usr_staff', { worksAt: [made.id], homeLocationId: null });
		await expect(svc.setChip(staff, other.id)).rejects.toBeInstanceOf(ForbiddenException);
		await expect(svc.setChip(staff, 'loc_none')).rejects.toBeInstanceOf(ForbiddenException);
		// Someone with one location is simply at it, whichever way the pill is put.
		expect(await svc.setChip(staff, null)).toMatchObject({ current: { id: made.id }, maySwitch: false });
		await savePlaces(repo, 'usr_staff', { worksAt: [made.id, other.id], homeLocationId: null });
		expect(await svc.setChip(staff, other.id)).toMatchObject({ current: { id: other.id }, maySwitch: true });
		expect(await svc.setChip(staff, null)).toMatchObject({ current: null, allLocations: true, maySeeAll: false });
		expect(await svc.chip(undefined)).toMatchObject({ current: null, maySwitch: false, maySeeAll: false });
	});
});
