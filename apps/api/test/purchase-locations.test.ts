import { InventorySettings } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { InventorySettingsService } from '../src/purchasing/inventory-settings.service';
import { AGARTALA, HOME, MAIN, TRIPURA, purchasePlaces } from './purchase-places-memory';

/** Purchases tied to a location (brief "Locations, refunds and money from abroad" §1, approved 7 Dec 2026). */
const person = { userId: 'adm_1', permissions: [] } as never;
const office = { ...MAIN, id: 'loc_office', name: 'Head office', warehouse: false, office: true };
const closed = { ...MAIN, id: 'loc_closed', name: 'Old godown', active: false };

describe('PurchaseLocations', () => {
	it('names the default stock location and the reader’s reach for lists', async () => {
		expect(await purchasePlaces({ locations: [AGARTALA, MAIN] }).defaultId()).toBe('loc_main');
		expect(await purchasePlaces({ locations: [] }).defaultId()).toBeNull();
		expect(await purchasePlaces().listReach(person)).toBeNull();
		expect(await purchasePlaces({ scope: { all: false, ids: ['loc_aga'] } }).listReach(person)).toEqual([
			'loc_aga',
		]);
	});

	it('offers the reader their active locations that hold stock, with no stock value or settings', async () => {
		const offered = await purchasePlaces({
			locations: [MAIN, AGARTALA, office, closed],
			scope: { all: false, ids: ['loc_aga', 'loc_office'] },
		}).forReader(person);
		expect(offered).toEqual([
			{
				id: 'loc_aga',
				name: 'Agartala store',
				shortCode: 'AGA',
				address: 'Colonel Chowmuhani, Agartala',
				city: 'Agartala',
				stateCode: '16',
				pin: '799001',
				ownGstin: true,
				isDefault: false,
			},
		]);
		const all = await purchasePlaces({ locations: [MAIN, AGARTALA, closed] }).forReader(undefined);
		expect(all.map((place) => [place.id, place.isDefault, place.ownGstin])).toEqual([
			['loc_main', true, false],
			['loc_aga', false, true],
		]);
	});

	it('takes only an active location that holds stock, and one in reach of the person choosing it', async () => {
		const places = purchasePlaces({
			locations: [MAIN, AGARTALA, office, closed],
			scope: { all: false, ids: ['loc_main', 'loc_office'] },
		});
		expect((await places.place('loc_main', person, 'locationId')).name).toBe('Main warehouse');
		for (const id of ['loc_office', 'loc_closed', 'loc_gone'])
			await expect(places.place(id, person, 'locationId')).rejects.toMatchObject({
				response: { message: 'location_unknown' },
			});
		await expect(places.place('loc_aga', person, 'locationId')).rejects.toMatchObject({
			response: { message: 'location_out_of_reach' },
		});
		// A step the system takes (a copy, the reorder list) has no person to check.
		expect((await places.place('loc_aga', null, 'locationId')).id).toBe('loc_aga');
	});

	it('puts a person’s change at the header’s location, else their first that holds stock, else the default', async () => {
		const at = (scope: NonNullable<Parameters<typeof purchasePlaces>[0]>['scope']) =>
			purchasePlaces({ locations: [MAIN, AGARTALA, office], scope }).forPerson(person);
		expect(await at({ current: 'loc_aga' })).toBe('loc_aga');
		expect(await at({ all: false, ids: ['loc_office', 'loc_aga'], current: 'loc_office' })).toBe('loc_aga');
		expect(await at({ all: true, current: null })).toBe('loc_main');
		expect(await at({ all: false, ids: ['loc_office'], current: null })).toBe('loc_main');
	});

	it('reads the State of a location’s own GST registration, and composition on it or on the company’s', async () => {
		const both = [MAIN, AGARTALA];
		const places = purchasePlaces({ locations: both });
		expect(await places.ownState(AGARTALA)).toBe('16');
		// No home registration yet (no GSTIN on Shop details): the bill waits for it (MC-05).
		expect(await places.ownState(MAIN)).toBeNull();
		expect(await purchasePlaces({ locations: both, registrations: [] }).ownState(AGARTALA)).toBeNull();
		expect(await places.underComposition(AGARTALA, '2026-11-20')).toBe(false);
		const composition = { ...TRIPURA, terms: [{ kind: 'composition', from: '2017-07-01' }] } as typeof TRIPURA;
		expect(
			await purchasePlaces({ locations: both, registrations: [composition] }).underComposition(
				AGARTALA,
				'2026-11-20',
			),
		).toBe(true);
		expect(
			await purchasePlaces({ locations: both, registrations: [] }).underComposition(AGARTALA, '2026-11-20'),
		).toBe(false);
		expect(await purchasePlaces({ companyComposition: true }).underComposition(MAIN, '2026-11-20')).toBe(true);
	});

	it('follows the books’ one rule for a store with no registration of its own (audit V-02, review P2)', async () => {
		const kanchrapara = { ...MAIN, id: 'loc_kan', name: 'Kanchrapara store', gstRegistrationId: null };
		const guwahati = { ...MAIN, id: 'loc_ghy', name: 'Guwahati store', stateCode: '18', gstRegistrationId: null };
		const places = purchasePlaces({ locations: [MAIN, AGARTALA, kanchrapara, guwahati], home: HOME });
		// In the home registration's State: under the home registration, the GSTIN on Shop details.
		expect(await places.ownState(kanchrapara)).toBe('19');
		// In another State with no registration: under none by the rule; its purchases still follow the home
		// registration until the owner decides V-02, so nothing new is refused.
		expect(await places.ownState(guwahati)).toBe('19');
		// A store with its own registration keeps it.
		expect(await places.ownState(AGARTALA)).toBe('16');
		const composition = purchasePlaces({ locations: [MAIN, kanchrapara], companyComposition: true });
		expect(await composition.underComposition(kanchrapara, '2026-11-20')).toBe(true);
	});
});

describe('Settings › Purchases and stock: the default deliver-to location', () => {
	function build(before: Record<string, unknown> = {}, locations: unknown[] | null = [MAIN, AGARTALA, office]) {
		const settings = InventorySettings.parse(before);
		const repository = { get: async () => settings, save: vi.fn(async () => undefined) };
		const support = {
			record: vi.fn(async () => undefined),
			nameOf: async () => 'Rina',
			findRole: async () => null,
			roleLabels: async () => ({}),
		};
		const service = new InventorySettingsService(
			repository as never,
			support as never,
			locations ? { list: async () => locations as never } : null,
		);
		return { service, settings, support, repository };
	}

	it('saves a location that holds stock and says so by name; refuses an office or one gone', async () => {
		const { service, settings, support } = build();
		const saved = await service.update({ ...settings, defaultDeliverToLocationId: 'loc_aga' } as never, 'adm_1');
		expect(saved.defaultDeliverToLocationId).toBe('loc_aga');
		expect((support.record.mock.lastCall as unknown as [{ text: string }])[0].text).toBe(
			'Rina changed the default deliver-to from the default stock location to Agartala store.',
		);
		for (const id of ['loc_office', 'loc_gone'])
			await expect(
				service.update({ ...settings, defaultDeliverToLocationId: id } as never, 'adm_1'),
			).rejects.toMatchObject({ response: { message: 'location_unknown' } });
	});

	it('keeps a chosen location that has since closed, and goes back to the default stock location', async () => {
		const { service, settings, support } = build({ defaultDeliverToLocationId: 'loc_closed' }, [MAIN, closed]);
		expect(
			(await service.update({ ...settings, defaultDeliverToLocationId: 'loc_closed' } as never, 'adm_1'))
				.defaultDeliverToLocationId,
		).toBe('loc_closed');
		expect(support.record).not.toHaveBeenCalled();
		await service.update({ ...settings, defaultDeliverToLocationId: null } as never, 'adm_1');
		expect((support.record.mock.lastCall as unknown as [{ text: string }])[0].text).toBe(
			'Rina changed the default deliver-to from Old godown to the default stock location.',
		);
	});

	it('refuses a location on a server without the locations kept', async () => {
		const { service, settings } = build({}, null);
		await expect(
			service.update({ ...settings, defaultDeliverToLocationId: 'loc_main' } as never, 'adm_1'),
		).rejects.toMatchObject({ response: { message: 'location_unknown' } });
	});
});
