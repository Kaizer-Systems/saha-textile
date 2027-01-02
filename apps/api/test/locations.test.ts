import { BadRequestException, ForbiddenException } from '@nestjs/common';
import type { Location, LocationUpdate, LocationWrite, AdminUserLocations } from '@saha-textile/contracts';
import type { CompanyRepository, LocationRepository, ShopDetailsRepository } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import {
	DEFAULT_STOCK_LOCATION_MAX_AGE_MS,
	DEFAULT_STOCK_LOCATION_TOPIC,
	LocationStockMovement,
} from '../src/infra/location-stock-movement';
import { LocationsService } from '../src/locations/locations.service';
import { clusterHarness } from './cluster-harness';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('location_problem_');

class MemoryLocations implements LocationRepository {
	rows = new Map<string, Location>();
	users = new Map<string, AdminUserLocations>();
	async list() {
		return [...this.rows.values()];
	}
	async get(id: string) {
		return this.rows.get(id) ?? null;
	}
	async save(l: Location, expected: string | null) {
		if (expected === null && [...this.rows.values()].some((r) => r.shortCode === l.shortCode))
			throw new Error('short_code_taken');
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

const shop: ShopDetailsRepository = {
	get: async () =>
		({
			legalName: 'Example Proprietor',
			tradeName: 'K.R. Marketing',
			gstin: '19DBYPS6736R1ZZ',
			address: '11/1A, K.B. Bose Road',
			city: 'Barasat',
			pin: '700124',
		}) as never,
	save: async () => undefined,
	nameHome: async () => undefined,
};
const company = (regState: string | null): CompanyRepository =>
	({
		findRegistrationByGstin: async () => (regState ? { id: 'reg_wb', stateCode: regState } : null),
		getRegistration: async (id: string) =>
			id === 'reg_wb' ? { id, stateCode: '19' } : id === 'reg_tr' ? { id, stateCode: '16' } : null,
	}) as unknown as CompanyRepository;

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
	gstRegistrationId: 'reg_wb',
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
// A store manager has the coarse `admin` role too: the session guard says on every request who is an Administrator.
const person = (userId: string, administrator: boolean) =>
	({ userId, sessionId: 's', audience: 'admin', role: 'admin', permissions: [], administrator }) as never;
const admin = person('usr_owner', true);
const staff = person('usr_staff', false);
const roles = { findByKey: async (key: string) => (key === 'administrator' ? { id: 'role_admin' } : null) } as never;
const assignments = {
	findActive: async (userId: string, roleId: string) =>
		userId === 'usr_owner' && roleId === 'role_admin' ? { userId, roleId } : null,
} as never;

describe('locations (accounts brief K, L)', () => {
	it('makes only the business’s own place; Stores page entries (another company) never become locations', async () => {
		const service = new LocationsService(new MemoryLocations(), shop, company('19'), roles, assignments);
		const rows = await service.list(admin);
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({
			name: 'Barasat warehouse',
			shortCode: 'BAR',
			warehouse: true,
			store: false,
			shipsOnline: true,
			storeLocationId: null,
			showOnStoresPage: false,
			phone: '',
			openingHours: '',
			gstRegistrationId: 'reg_wb',
		});
	});

	it('adds a location, refusing another State’s GSTIN and a taken short code', async () => {
		const service = new LocationsService(new MemoryLocations(), shop, company('19'), roles, assignments);
		await service.list(admin);
		const made = await service.create(write(), 'usr_owner');
		expect(made).toMatchObject({ shortCode: 'SRP', warehouse: true });
		await expect(service.create(write({ shortCode: 'SRP' }), null)).rejects.toMatchObject({
			response: { issues: [{ code: 'short_code_taken' }] },
		});
		await expect(
			service.create(write({ shortCode: 'AGT', gstRegistrationId: 'reg_tr' }), null),
		).rejects.toBeInstanceOf(BadRequestException);
	});

	it('refuses a day that closes no later than it opens, whoever sends it; a row saved that way before stays', async () => {
		const repo = new MemoryLocations();
		const service = new LocationsService(repo, shop, company('19'), roles, assignments);
		const hours = (from: string, to: string) => [{ day: 1, open: true, from, to }];
		const refusal = { response: { issues: [{ code: 'closes_too_early' }] } };
		await expect(service.create(write({ hours: hours('20:00', '10:00') }), null)).rejects.toMatchObject(refusal);
		const made = await service.create(write({ hours: hours('10:00', '20:00') }), null);
		await expect(
			service.update(made.id, over(made, { hours: hours('10:00', '10:00') }), null),
		).rejects.toMatchObject(refusal);
		expect((await repo.get(made.id))?.hours).toEqual(hours('10:00', '20:00'));
		// Kept from the time hours were typed: another change of the location goes through, a change of the row doesn't.
		repo.rows.set(made.id, { ...made, hours: hours('20:00', '10:00') });
		const other = await service.update(
			made.id,
			over(made, { phone: '9830011111', hours: hours('20:00', '10:00') }),
			null,
		);
		expect(other).toMatchObject({ phone: '9830011111', hours: hours('20:00', '10:00') });
		await expect(
			service.update(made.id, over(made, { hours: hours('20:00', '10:15') }), null),
		).rejects.toMatchObject(refusal);
	});

	it('shows staff only where they work, with a fixed chip; owners may pick all', async () => {
		const repo = new MemoryLocations();
		const service = new LocationsService(repo, shop, company('19'), roles, assignments);
		const [first] = await service.list(admin);
		const second = await service.create(write(), null);
		await savePlaces(repo, 'usr_staff', {
			worksAt: [second.id],
			homeLocationId: null,
			maySwitch: false,
			maySeeAll: false,
		});
		expect((await service.list(staff)).map((l) => l.id)).toEqual([second.id]);
		const chip = await service.chip(staff);
		expect(chip).toMatchObject({ current: { id: second.id }, maySwitch: false, maySeeAll: false });
		await expect(service.setChip(staff, first!.id)).rejects.toBeInstanceOf(ForbiddenException);
		expect((await service.chip(admin)).allLocations).toBe(true);
		expect((await service.setChip(admin, second.id)).current?.id).toBe(second.id);
		expect((await service.setChip(admin, null)).allLocations).toBe(true);
	});
});

describe('the default stock location with many API copies (N-12)', () => {
	it('is worked out again in every copy as soon as a location is saved in one of them', async () => {
		const a = clusterHarness('copy-a');
		const b = clusterHarness('copy-b', Date.now, a.shared);
		a.signals.start();
		b.signals.start();
		try {
			const repo = new MemoryLocations();
			const service = new LocationsService(
				repo,
				shop,
				company('19'),
				roles,
				assignments,
				null,
				null,
				null,
				null,
				null,
				null,
				null,
				a.signals,
			);
			const inner = { placeUnlocatedStock: vi.fn(async () => ({})) };
			const there = new LocationStockMovement(inner as never, repo, b.signals);
			// Seeding the first place from Shop details is a save too.
			const [first] = await service.list(admin);
			expect(await there.defaultLocation()).toBe(first?.id);
			const second = await service.create(write({ shipsOnline: true }), null);
			await service.update(
				first?.id ?? '',
				over(first as Location, { shortCode: 'BAR', shipsOnline: false }),
				null,
			);
			// Copy B never saved anything: the change record drops its default at once.
			await vi.waitFor(async () => expect(await there.defaultLocation()).toBe(second.id));
			await service.setActive(second.id, false, null);
			await vi.waitFor(async () => expect(await there.defaultLocation()).toBe(first?.id));
			expect(a.records.versionsOf.get(DEFAULT_STOCK_LOCATION_TOPIC)).toBe(4);
			// Placing stock that has no location yet ran once in this copy.
			expect(inner.placeUnlocatedStock).toHaveBeenCalledTimes(1);
		} finally {
			await Promise.all([a.signals.stop(), b.signals.stop()]);
		}
	});

	it('is kept no longer than its declared age without a signal', async () => {
		vi.useFakeTimers({ toFake: ['Date'] });
		try {
			const warehouse = {
				id: 'loc_1',
				active: true,
				warehouse: true,
				shipsOnline: true,
				createdAt: '2026-11-23',
			};
			const locations = { list: vi.fn(async () => [warehouse] as Location[]) };
			const inner = { placeUnlocatedStock: async () => ({ variants: 0, ledgerRows: 0, layers: 0 }) };
			const moves = new LocationStockMovement(inner as never, locations);
			expect(await moves.defaultLocation()).toBe('loc_1');
			expect(await moves.defaultLocation()).toBe('loc_1');
			expect(locations.list).toHaveBeenCalledTimes(1);
			vi.setSystemTime(Date.now() + DEFAULT_STOCK_LOCATION_MAX_AGE_MS);
			await moves.defaultLocation();
			expect(locations.list).toHaveBeenCalledTimes(2);
		} finally {
			vi.useRealTimers();
		}
	});
});
