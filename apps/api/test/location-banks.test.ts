import type { BankAccount, Location, LocationBanksWrite, LocationWrite } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import type { AuthenticatedPrincipal } from '../src/auth/session.guard';
import type { SavedSetting, SettingsLine, SettingsSteps } from '../src/infra/settings-log';
import { turnBankAccounts, turnedBankAccounts } from '../src/locations/location-banks';
import { LocationsController } from '../src/locations/locations.controller';
import { LocationsService } from '../src/locations/locations.service';

/**
 * The bank accounts turned on a location's form (brief 26 B7): who may turn them, what each account says afterwards, and
 * that a location's save takes them along. That all of it is one step stands in `location-banks-replica-set.test.ts`.
 */

const AT = '2026-11-28T06:00:00.000Z';
const place = { id: 'loc_shop', updatedAt: AT, updatedBy: 'adm_owner' };
const account = (id: string, locationIds: string[], locationId: string | null = null) =>
	({ id, shortName: `Bank ${id}`, locationIds, locationId, version: 2, updatedBy: null }) as unknown as BankAccount;
const reasonOf = (error: unknown) =>
	(error as { response?: { issues?: { code: string }[] } }).response?.issues?.[0]?.code ?? String(error);

/** The accounts as they are kept, and the edit log. */
function kept(accounts: BankAccount[]) {
	const rows = new Map(accounts.map((one) => [one.id, one]));
	const lines: (SettingsLine & SavedSetting<unknown>)[] = [];
	const banks = {
		list: vi.fn(async () => [...rows.values()]),
		save: vi.fn(async (next: BankAccount, version: number) => {
			rows.set(next.id, { ...next, version: version + 1 });
			return { ...next, version: version + 1 };
		}),
	};
	const log: SettingsSteps = {
		step: async (line, work) => {
			const done = await work();
			lines.push({ ...line, ...done });
			return done.result;
		},
	};
	return { rows, lines, banks, log };
}

describe('the bank accounts a location uses, from its form', () => {
	const turn = (s: ReturnType<typeof kept>, turned: LocationBanksWrite, at = place) =>
		turnBankAccounts(s, at, turned, { session: 'tx' } as never);

	it('adds the location to the accounts ticked and takes it off the rest, leaving the others alone', async () => {
		const s = kept([
			// Used at Barasat and Gariahat, booked at Gariahat: Gariahat is unticked.
			account('hdfc', ['loc_bar', 'loc_shop'], 'loc_shop'),
			// Not used at Gariahat yet: ticked.
			account('sbi', []),
			// Untouched: not at Gariahat and not ticked.
			account('axis', ['loc_salt'], 'loc_salt'),
		]);
		const turned = { ticked: ['sbi'], unticked: ['hdfc'] };
		await turn(s, turned);
		const now = () => [...s.rows.values()].map((a) => [a.id, a.locationIds, a.locationId, a.updatedBy, a.version]);
		const after = [
			['hdfc', ['loc_bar'], 'loc_bar', 'adm_owner', 3],
			['sbi', ['loc_shop'], 'loc_shop', 'adm_owner', 3],
			['axis', ['loc_salt'], 'loc_salt', null, 2],
		];
		expect(now()).toEqual(after);
		expect(s.banks.save.mock.calls.map(([, version, context]: unknown[]) => [version, context])).toEqual(
			Array(2).fill([2, { session: 'tx' }]),
		);
		// A line in the edit log for each account turned.
		const line = (id: string, diffs: unknown[]) => ({
			action: 'bank.account.locations',
			entityType: 'bankAccount',
			retentionTier: 'books',
			by: 'adm_owner',
			result: undefined,
			entityId: id,
			diffs,
			metadata: { name: `Bank ${id}`, locationId: 'loc_shop' },
		});
		const lines = [
			line('hdfc', [
				{ field: 'locationIds', before: ['loc_bar', 'loc_shop'], after: ['loc_bar'] },
				{ field: 'locationId', before: 'loc_shop', after: 'loc_bar' },
			]),
			line('sbi', [
				{ field: 'locationIds', before: [], after: ['loc_shop'] },
				{ field: 'locationId', before: null, after: 'loc_shop' },
			]),
		];
		expect(s.lines).toEqual(lines);
		// The same ticks sent again find the accounts so, and one that is named in neither list stays as it is.
		await turn(s, turned);
		await turn(s, { ticked: [], unticked: [] }, { ...place, id: 'loc_salt' });
		expect([now(), s.lines]).toEqual([after, lines]);
	});

	it('refuses an account that isn’t there, ticked or unticked, and turns none', async () => {
		const s = kept([account('hdfc', [])]);
		const refused = (turned: LocationBanksWrite) => turn(s, turned).catch(reasonOf);
		expect(await refused({ ticked: ['hdfc', 'gone'], unticked: [] })).toBe('bank_account_not_found');
		expect(await refused({ ticked: [], unticked: ['gone'] })).toBe('bank_account_not_found');
		expect(s.banks.save).not.toHaveBeenCalled();
	});
});

describe('who may turn them', () => {
	const staff = (permissions: string[], ids: string[]) =>
		({ permissions, reach: { see: { every: true, ids: [] }, act: { every: false, ids } } }) as never;
	const turned = { ticked: ['hdfc'], unticked: [] };

	it('is someone who manages the accounts and works at the location; with none turned, nobody is asked', () => {
		expect(turnedBankAccounts(turned, 'loc_shop', staff(['accounts.edit'], ['loc_shop']))).toBe(turned);
		for (const none of [undefined, { ticked: [], unticked: [] }])
			expect(turnedBankAccounts(none, 'loc_shop', undefined)).toBeNull();
		const refused = (who: Parameters<typeof turnedBankAccounts>[2]) => {
			try {
				return turnedBankAccounts(turned, 'loc_shop', who);
			} catch (error) {
				return reasonOf(error);
			}
		};
		const noRight = 'ForbiddenException: Insufficient permissions';
		expect([refused(undefined), refused(staff(['location.edit'], ['loc_shop']))]).toEqual([noRight, noRight]);
		expect(refused(staff(['accounts.edit'], ['loc_bar']))).toBe('location_out_of_scope');
	});
});

describe('a location’s save', () => {
	const owner = { userId: 'adm_owner', permissions: ['accounts.edit'] } as unknown as AuthenticatedPrincipal;
	const write = (more: Partial<LocationWrite> = {}) =>
		({
			...{ name: 'Gariahat shop', shortCode: 'GRH', warehouse: true, store: true, office: false },
			...{ stateCode: '19', gstRegistrationId: null, active: true, expectedUpdatedAt: null },
			...{ address: 'Gariahat Road', pin: '700029', city: 'Kolkata' },
			banks: { ticked: ['hdfc'], unticked: [] },
			...more,
		}) as LocationWrite;
	const shop = (s: ReturnType<typeof kept> | null) => {
		const rows = new Map<string, Location>();
		const repo = {
			list: async () => [...rows.values()],
			get: async (id: string) => rows.get(id) ?? null,
			save: async (location: Location) => void rows.set(location.id, location),
		};
		const none = [{ get: async () => null }, {}, {}, {}, null] as never[];
		const service = new LocationsService(repo as never, ...(none as [never, never, never, never, never]), s?.banks);
		return { service, rows };
	};

	it('takes the accounts along, for a new location and for a changed one, and keeps none of it on the location', async () => {
		const s = kept([account('hdfc', []), account('sbi', [])]);
		const { service, rows } = shop(s);
		const routes = new LocationsController(service, {} as never);
		const { id, updatedAt } = await routes.create(write(), owner);
		expect(s.rows.get('hdfc')?.locationIds).toEqual([id]);
		const banks = { ticked: ['sbi'], unticked: ['hdfc'] };
		await routes.save(id, { ...write({ banks }), expectedUpdatedAt: updatedAt }, owner);
		expect([...s.rows.values()].map(({ locationIds }) => locationIds)).toEqual([[], [id]]);
		expect(rows.get(id)).not.toHaveProperty('banks');
		// Someone who doesn't manage the accounts changes nothing at all.
		const other = { ...owner, permissions: [] };
		await expect(routes.create(write({ shortCode: 'TWO' }), other)).rejects.toThrow('Insufficient permissions');
		const change = { ...write({ name: 'Elsewhere', banks }), expectedUpdatedAt: updatedAt };
		await expect(routes.save(id, change, other)).rejects.toThrow('Insufficient permissions');
		expect([rows.size, rows.get(id)?.name]).toEqual([1, 'Gariahat shop']);
	});

	it('is made without the accounts by a service that holds none', async () => {
		const { service, rows } = shop(null);
		await service.create(write(), 'adm_owner', owner);
		expect(rows.size).toBe(1);
	});
});
