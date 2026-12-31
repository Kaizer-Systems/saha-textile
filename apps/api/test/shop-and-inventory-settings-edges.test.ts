import { InventorySettings, ShopDetails, gstinProblem } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { InventorySettingsService } from '../src/purchasing/inventory-settings.service';
import { ShopDetailsService } from '../src/purchasing/shop-details.service';
import { dayChecks, dayRefusal } from './day-checks';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('pur_problem_');

/** A GSTIN with its right check character. */
const valid = (gstin: string) => gstin.slice(0, 14) + (gstinProblem(gstin)?.expected ?? gstin.slice(14));
const WB = valid('19AAPFS4821K1ZM');
const MH = valid('27AAPFS4821K1ZM');
const wrongDigit = (gstin: string) => gstin.slice(0, 14) + (gstin[14] === 'A' ? 'B' : 'A');

describe('inventory settings, edges', () => {
	function build(
		before: Record<string, unknown> = {},
		roles: Record<string, unknown> = {},
		now?: string,
		/** The day the month locks say purchases and stock are closed up to. */
		closedUpTo: string | null = null,
	) {
		const settings = InventorySettings.parse(before);
		const closed = { day: async () => closedUpTo, move: vi.fn(async (..._move: unknown[]) => undefined) };
		const repository = { get: async () => settings, save: vi.fn(async (_next: unknown) => undefined) };
		const support = {
			record: vi.fn(async () => undefined),
			nameOf: async () => 'Rina',
			findRole: async (id: string) => roles[id] ?? null,
			roleLabels: async () => ({}),
			staleConflict: async ({ current }: { current: unknown }) => ({ stale: current }),
			guardStale: async (work: () => Promise<void>) => work(),
			inTransaction: async (work: (context: unknown) => Promise<void>) => work('one transaction'),
		};
		const service = new InventorySettingsService(
			repository as never,
			support as never,
			null,
			dayChecks(now ? { now } : {}),
			closed as never,
		);
		return { service, settings, support, repository, saved: repository.save, moved: closed.move };
	}
	const write = (settings: InventorySettings, over: Record<string, unknown> = {}) =>
		({ ...settings, booksClosedUpTo: null, expectedUpdatedAt: settings.updatedAt, ...over }) as never;

	it('keeps who does each step and the books-closed date to the super admin, saying which was tried', async () => {
		const { service, settings, support } = build();
		const steps = write(settings, { stepRules: { ...settings.stepRules, postRoleId: 'role_1' } });
		await expect(service.update(steps, 'adm_1')).rejects.toMatchObject({
			response: { issues: [{ path: ['step_rules_super_admin', 'stepRules'] }] },
		});
		await expect(service.update(write(settings, { booksClosedUpTo: '2026-10-31' }), 'adm_1')).rejects.toMatchObject(
			{
				response: { issues: [{ path: ['books_closed_super_admin', 'booksClosedUpTo'] }] },
			},
		);
		expect(support.record).toHaveBeenCalledTimes(2);
	});

	it('closes purchases and stock up to the last day of a month that is over, in the save’s own transaction', async () => {
		const owner = { superAdmin: true, principal: { userId: 'adm_1' } as never };
		const late = '2026-11-30T18:29:00.000Z';
		const { service, settings, saved, moved, support } = build({}, {}, late, '2026-09-30');
		const upTo = (day: string | null, seen: string | null | undefined = '2026-09-30') =>
			service.update(write(settings, { booksClosedUpTo: day, booksClosedSeen: seen }), 'adm_1', owner);
		// At 23:59 on 30 November, November is still running.
		for (const day of ['2026-11-01', '2026-11-30', '2027-10-31'])
			await expect(upTo(day)).rejects.toMatchObject(dayRefusal('date_not_ended'));
		await expect(upTo('2026-10-15')).rejects.toMatchObject(dayRefusal('date_not_month_end'));
		expect([saved.mock.calls, moved.mock.calls]).toEqual([[], []]);

		await upTo('2026-10-31');
		expect(moved.mock.lastCall).toEqual([
			{ seen: '2026-09-30', to: '2026-10-31' },
			owner.principal,
			'one transaction',
		]);
		expect(saved.mock.lastCall).toEqual([expect.anything(), null, 'one transaction']);
		expect(support.record).toHaveBeenLastCalledWith(
			expect.objectContaining({ text: 'Rina changed books closed up to from 2026-09-30 to 2026-10-31.' }),
		);
		await upTo(null);
		expect(moved.mock.lastCall?.[0]).toEqual({ seen: '2026-09-30', to: null });
		expect(support.record).toHaveBeenLastCalledWith(
			expect.objectContaining({ text: 'Rina changed books closed up to from 2026-09-30 to none.' }),
		);
		// The day is no setting of its own: nothing of it is kept beside the month locks.
		for (const [next] of saved.mock.calls) expect(next).not.toHaveProperty('booksClosedUpTo');
	});

	it('leaves the month locks alone while the day the page showed is not changed', async () => {
		const { service, settings, moved, support } = build({}, {}, undefined, '2026-09-30');
		const other = (over: Record<string, unknown>) =>
			service.update(write(settings, { heldReminderDays: 30, ...over }), 'adm_1');
		// Shown and sent back as shown, also when a lock moved the day meanwhile, and by a page that doesn't say.
		await other({ booksClosedUpTo: '2026-08-31', booksClosedSeen: '2026-08-31' });
		await other({ booksClosedUpTo: null, booksClosedSeen: null });
		await other({ booksClosedUpTo: '2026-09-30' });
		expect(moved).not.toHaveBeenCalled();
		expect(support.record).toHaveBeenLastCalledWith(
			expect.objectContaining({ text: 'Rina changed the held stock reminder from 21 to 30.' }),
		);
		// A page of an older version that asks for another day: the locks refuse it, since it says nothing it saw.
		await service.update(write(settings, { booksClosedUpTo: '2026-10-31' }), 'adm_1', { superAdmin: true });
		expect(moved.mock.lastCall?.[0]).toEqual({ seen: undefined, to: '2026-10-31' });
	});

	it('shows the day the month locks say, and none where the books are not there to ask', async () => {
		expect(await build({}, {}, undefined, '2026-09-30').service.view(true)).toMatchObject({
			booksClosedUpTo: '2026-09-30',
			canChangeSteps: true,
		});
		const { repository, support } = build();
		const alone = new InventorySettingsService(repository as never, support as never);
		expect((await alone.view(false)).booksClosedUpTo).toBeNull();
		await alone.update(write(await alone.get(), { booksClosedUpTo: '2026-10-31' }), null, { superAdmin: true });
		expect(repository.save).toHaveBeenCalledTimes(1);
	});

	it('leaves the year-end count’s distance to Settings › Date rules unless the save names it', async () => {
		const { service, settings, saved } = build({ yearEndCount: { rollDays: 45 } });
		const { yearEndCount, ...rest } = settings;
		await service.update(write(rest as InventorySettings, { heldReminderDays: 21 }), 'adm_1');
		expect(saved.mock.lastCall?.[0]).toMatchObject({ heldReminderDays: 21 });
		expect(saved.mock.lastCall?.[0]).not.toHaveProperty('yearEndCount');
		await service.update(write(settings), 'adm_1');
		expect(saved.mock.lastCall?.[0]).toMatchObject({ yearEndCount });
	});

	it('refuses a step role that no longer exists', async () => {
		const { service, settings } = build();
		await expect(
			service.update(
				write(settings, { stepRules: { ...settings.stepRules, postRoleId: 'role_gone' } }),
				'adm_1',
				{
					superAdmin: true,
				},
			),
		).rejects.toMatchObject({
			response: { message: 'role_missing', issues: [{ path: ['role_missing', 'stepRules.postRoleId'] }] },
		});
	});

	it('refuses a GSTIN with the wrong check digit, naming the right one, or one that is not a GSTIN', async () => {
		const { service, settings } = build();
		const business = (gstin: string) => ({ ...settings.business, gstin });
		await expect(
			service.update(write(settings, { business: business(wrongDigit(WB)) }), null),
		).rejects.toMatchObject({
			response: { issues: [{ code: 'gstin_check_digit', params: { expected: WB[14] } }] },
		});
		await expect(
			service.update(write(settings, { business: business('NOT-A-GSTIN') }), null),
		).rejects.toMatchObject({
			response: { issues: [{ message: 'That is not a GSTIN.' }] },
		});
	});

	it('refuses a role that lacks the step’s permission, naming the role', async () => {
		const { service, settings } = build({}, { role_1: { id: 'role_1', label: 'Store keeper', permissions: [] } });
		for (const step of ['draft', 'check', 'post', 'payment'])
			await expect(
				service.update(
					write(settings, { stepRules: { ...settings.stepRules, [`${step}RoleId`]: 'role_1' } }),
					'adm_1',
					{ superAdmin: true },
				),
			).rejects.toMatchObject({
				response: {
					issues: [
						{
							path: [`role_cannot_${step}`, `stepRules.${step}RoleId`],
							params: { role: 'Store keeper' },
						},
					],
				},
			});
	});

	it('stores a typed GSTIN upper-case and says the shop’s details changed', async () => {
		const { service, settings, support } = build();
		const next = await service.update(
			write(settings, { business: { ...settings.business, gstin: WB.toLowerCase() } }),
			'adm_1',
		);
		expect(next.business.gstin).toBe(WB);
		expect(support.record).toHaveBeenCalledWith(
			expect.objectContaining({ text: "Rina changed the shop's name, GSTIN or address on documents." }),
		);
	});

	it('says which different-person rules went on and off, and names a role that is gone', async () => {
		const { service, settings, support } = build(
			{ stepRules: { checkByDifferentPerson: false, postByDifferentPerson: true, checkRoleId: 'role_gone' } },
			{},
		);
		await service.update(
			write(settings, {
				stepRules: {
					...settings.stepRules,
					checkByDifferentPerson: true,
					postByDifferentPerson: false,
					checkRoleId: null,
				},
			}),
			'adm_1',
			{ superAdmin: true },
		);
		expect(support.record).toHaveBeenCalledWith(
			expect.objectContaining({
				text:
					'Rina changed "check goods needs a different person" on; "post to stock needs a different person" off; ' +
					'who may check goods from the role that no longer exists to anyone with the permission.',
			}),
		);
	});

	it('writes no sentence when nothing changed', async () => {
		const { service, settings, support } = build();
		await service.update(write(settings), 'adm_1');
		expect(support.record).not.toHaveBeenCalled();
	});

	it('refuses a page older than someone’s save, before its old books date reads as an attempt to change it', async () => {
		const saved = { updatedAt: '2026-12-26T04:00:00.000Z', updatedBy: 'adm_owner' };
		const { service, settings, support, repository } = build(saved, {}, undefined, '2026-11-30');
		const seen = { booksClosedUpTo: '2026-11-30', booksClosedSeen: '2026-11-30' };
		for (const expectedUpdatedAt of [null, '2026-12-25T04:00:00.000Z'])
			await expect(
				service.update(write(settings, { ...seen, booksClosedUpTo: null, expectedUpdatedAt }), 'adm_1'),
			).rejects.toEqual({ stale: { version: 0, ...saved } });
		expect([support.record.mock.calls, repository.save.mock.calls]).toEqual([[], []]);
		await service.update(write(settings, { ...seen, marginFloorPct: 25 }), 'adm_1');
		expect(repository.save).toHaveBeenCalledWith(
			expect.objectContaining({ marginFloorPct: 25 }),
			saved.updatedAt,
			'one transaction',
		);
		// Never saved, so read by nobody before: no one to name.
		const first = build();
		await expect(
			first.service.update(write(first.settings, { expectedUpdatedAt: saved.updatedAt }), 'adm_1'),
		).rejects.toEqual({ stale: { version: 0, updatedAt: '', updatedBy: null } });
	});

	it('names a change of how the year-end stock is counted', async () => {
		const said = async (before: unknown, yearEndCount: unknown) => {
			const { service, settings, support } = build({ yearEndCount: before });
			await service.update(write(settings, { yearEndCount }), 'adm_1');
			return (support.record.mock.lastCall as unknown as [{ text: string }] | undefined)?.[0].text;
		};
		const days = "Rina changed the most days between the year-end count and the year's last day from";
		expect(await said(undefined, { rollDays: 30, cycleCounts: false })).toBe(
			`${days} the rules' own number to 30.`,
		);
		expect(await said({ rollDays: 30 }, { cycleCounts: true })).toBe(
			`${days} 30 to the rules' own number; "cycle counts settle the year-end stock" on.`,
		);
		expect(await said({ rollDays: 30, cycleCounts: true }, { rollDays: 30, cycleCounts: false })).toBe(
			'Rina changed "cycle counts settle the year-end stock" off.',
		);
		expect(await said({ rollDays: 30 }, { rollDays: 30, cycleCounts: false })).toBeUndefined();
	});
});

describe('shop details, edges', () => {
	const STEP = { session: 'the step' };
	function build(
		parts: {
			before?: Record<string, unknown>;
			/** The shop GSTIN's State; null while none is saved (audit MC-05). */
			home?: string | null;
			suppliers?: unknown[];
			/** A supplier deleted after the list was read. */
			deleted?: string;
			updatedBy?: string | null;
		} = {},
	) {
		const before = ShopDetails.parse({
			legalName: 'Saha Textile',
			gstin: WB,
			address: '14 Hazra Road',
			...parts.before,
		});
		const support = {
			shopDetails: async () => before,
			homeState: async () => (parts.home === undefined ? '19' : parts.home),
			nameOf: async () => 'Rina',
			record: vi.fn(async () => undefined),
			guardStale: async <T>(work: () => Promise<T>) => work(),
			inTransaction: async (work: (context: unknown) => Promise<void>) => work(STEP),
		};
		const suppliers = {
			list: async (query: { page: number }) => ({ items: query.page === 1 ? (parts.suppliers ?? []) : [] }),
			findById: async (id: string) =>
				parts.deleted === id ? null : (parts.suppliers as Array<{ id: string }>).find((row) => row.id === id),
			save: vi.fn(async () => undefined),
		};
		const service = new ShopDetailsService(
			{ save: vi.fn(async () => undefined) } as never,
			suppliers as never,
			{ brandFacts: async () => ({ shopName: 'Saha Textile', logoUrl: null }) } as never,
			support as never,
		);
		return { service, support, suppliers };
	}

	it('names a home State the GST list does not know by its code', async () => {
		const impact = await build({ home: '00' }).service.impact(WB);
		expect(impact.stateFrom).toEqual({ code: '00', name: '00' });
		expect(impact.stateTo).toEqual({ code: '19', name: 'West Bengal' });
	});

	it('refuses someone without Edit shop details, and keeps the attempt', async () => {
		const { service, support } = build();
		await expect(
			service.update({ legalName: 'Saha Textile', gstin: WB, expectedUpdatedAt: null } as never, 'adm_1', {
				canEdit: false,
			}),
		).rejects.toMatchObject({ response: { message: 'shop_details_edit_only' } });
		expect(support.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'shop_details.refused' }));
	});

	it('refuses a GSTIN that is not a GSTIN', async () => {
		await expect(
			build().service.update(
				{ legalName: 'Saha Textile', gstin: 'NOT-A-GSTIN', expectedUpdatedAt: null } as never,
				'adm_1',
				{
					canEdit: true,
				},
			),
		).rejects.toMatchObject({
			response: { message: 'gstin_invalid', issues: [{ message: 'That is not a GSTIN.' }] },
		});
		await expect(
			build().service.update(
				{ legalName: 'Saha Textile', gstin: wrongDigit(WB), expectedUpdatedAt: null } as never,
				'adm_1',
				{
					canEdit: true,
				},
			),
		).rejects.toMatchObject({ response: { message: 'gstin_check_digit' } });
	});

	it('says a cleared field went empty, the State is unchanged, and writes nothing when nothing changed', async () => {
		const { service, support } = build();
		await service.update(
			{ legalName: 'Saha Textile', gstin: WB, address: '', expectedUpdatedAt: null } as never,
			'adm_1',
			{
				canEdit: true,
			},
		);
		expect(support.record).toHaveBeenCalledWith(
			expect.objectContaining({ text: 'Rina changed the shop\'s address from "14 Hazra Road" to empty.' }),
			STEP,
		);
		const same = build();
		await same.service.update(
			{ legalName: 'Saha Textile', gstin: WB, address: '14 Hazra Road', expectedUpdatedAt: null } as never,
			'adm_1',
			{ canEdit: true },
		);
		expect(same.support.record).not.toHaveBeenCalled();
		const regstin = build({ before: { gstin: null } });
		await regstin.service.update(
			{ legalName: 'Saha Textile', gstin: WB, address: '14 Hazra Road' } as never,
			null,
			{
				canEdit: true,
			},
		);
		// No GSTIN was saved, so there was no home State: the first one sets it (MC-05), never "unchanged".
		expect(regstin.support.record).toHaveBeenCalledWith(
			expect.objectContaining({
				text: 'Rina changed the shop\'s GSTIN from empty to "' + WB + '". State set to West Bengal.',
			}),
			STEP,
		);
	});

	it('shows no home State while no GSTIN is saved, and a first GSTIN sets one (MC-05)', async () => {
		const empty = build({ before: { gstin: null }, home: null });
		expect(await empty.service.view(true)).toMatchObject({ homeStateCode: null, homeStateName: null });
		expect(await build().service.view(false)).toMatchObject({ homeStateCode: '19', homeStateName: 'West Bengal' });
		// Suppliers saved before carry their own tax: only those the new State changes move.
		const suppliers = [
			{ id: 'sup_wb', legalName: 'Kolkata', kind: 'regular', stateCode: '19', taxType: 'intra_state' },
			{ id: 'sup_mh', legalName: 'Mumbai', kind: 'regular', stateCode: '27', taxType: 'intra_state' },
			{ id: 'sup_up', legalName: 'Varanasi', kind: 'composition', stateCode: '09', taxType: 'none' },
		];
		const impact = await build({ before: { gstin: null }, home: null, suppliers }).service.impact(WB);
		expect(impact).toMatchObject({
			problem: null,
			stateFrom: null,
			stateTo: { code: '19', name: 'West Bengal' },
			stateChanges: true,
			toIntraState: [],
			toInterState: [{ id: 'sup_mh', name: 'Mumbai' }],
		});
		expect((await build({ home: null }).service.impact('NOT-A-GSTIN')).stateFrom).toBeNull();
		// The same State as now moves nobody, and reads no supplier.
		expect(await build({ suppliers }).service.impact(WB)).toMatchObject({
			stateChanges: false,
			toIntraState: [],
			toInterState: [],
		});
		const first = build({ before: { gstin: null }, home: null, suppliers });
		await first.service.update(
			{ legalName: 'Saha Textile', gstin: WB, address: '14 Hazra Road' } as never,
			'adm_1',
			{
				canEdit: true,
			},
		);
		expect(first.suppliers.save).toHaveBeenCalledTimes(1);
		expect(first.suppliers.save).toHaveBeenCalledWith(
			expect.objectContaining({ id: 'sup_mh', taxType: 'inter_state' }),
			STEP,
		);
		expect(first.support.record).toHaveBeenLastCalledWith(
			expect.objectContaining({
				action: 'shop_details.suppliers_retaxed',
				text: expect.stringContaining(
					"Rina's new GSTIN set the home State to West Bengal: 0 suppliers now charge",
				),
			}),
			STEP,
		);
	});

	it('reads every page of suppliers when the State moves', async () => {
		const many = Array.from({ length: 200 }, (_, at) => ({
			id: `sup_${at}`,
			legalName: `Weaver ${at}`,
			kind: 'regular',
			stateCode: at === 0 ? '27' : '19',
			taxType: at === 0 ? 'inter_state' : 'intra_state',
		}));
		const impact = await build({ suppliers: many }).service.impact(MH);
		expect(impact.toIntraState).toEqual([{ id: 'sup_0', name: 'Weaver 0' }]);
		expect(impact.toInterState).toHaveLength(199);
	});

	it('moves the home State and retaxes the registered suppliers it changes', async () => {
		const { service, support, suppliers } = build({
			suppliers: [
				{ id: 'sup_mh', legalName: 'Mumbai', kind: 'regular', stateCode: '27', taxType: 'inter_state' },
			],
		});
		await service.update({ legalName: 'Saha Textile', gstin: MH, address: '14 Hazra Road' } as never, 'adm_1', {
			canEdit: true,
		});
		expect(suppliers.save).toHaveBeenCalledWith(
			expect.objectContaining({ id: 'sup_mh', taxType: 'intra_state' }),
			STEP,
		);
		expect(support.record).toHaveBeenLastCalledWith(
			expect.objectContaining({
				text: expect.stringContaining("Rina's new GSTIN moved the home State from West Bengal to Maharashtra"),
			}),
			STEP,
		);
	});

	it('leaves out a supplier deleted since the list was read', async () => {
		const gone = { id: 'sup_mh', legalName: 'Mumbai', kind: 'regular', stateCode: '27', taxType: 'inter_state' };
		const { service, suppliers } = build({ suppliers: [gone], deleted: 'sup_mh' });
		await service.update({ legalName: 'Saha Textile', gstin: MH, address: '14 Hazra Road' } as never, 'adm_1', {
			canEdit: true,
		});
		expect(suppliers.save).not.toHaveBeenCalled();
	});

	it('moves the home State and retaxes no supplier when none changes', async () => {
		const { service, support, suppliers } = build({
			suppliers: [{ id: 'sup_1', legalName: 'Local', kind: 'unregistered', stateCode: '19' }],
		});
		await service.update({ legalName: 'Saha Textile', gstin: MH, address: '14 Hazra Road' } as never, 'adm_1', {
			canEdit: true,
		});
		expect(support.record).toHaveBeenCalledTimes(1);
		expect(support.record).toHaveBeenCalledWith(
			expect.objectContaining({ text: expect.stringContaining('State West Bengal → Maharashtra.') }),
			STEP,
		);
		expect(suppliers.save).not.toHaveBeenCalled();
	});
});
