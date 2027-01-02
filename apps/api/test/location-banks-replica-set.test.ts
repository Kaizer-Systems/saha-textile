import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	AuditLogModel,
	getMongoose,
	MongoAdminUserRepository,
	MongoAdminUserRoleAssignmentRepository,
	MongoBankRepository,
	MongoLocationRepository,
	MongoRoleRepository,
} from '@saha-textile/adapters-db-mongo';
import {
	AdminUser,
	AdminUserRoleAssignment,
	type BankAccount,
	BankAccountWrite,
	type Location,
	LocationUpdate,
	Role,
} from '@saha-textile/contracts';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { BanksService } from '../src/banks/banks.service';
import { LocationsService } from '../src/locations/locations.service';
import { addStaff, canRun, OWNER_ID, owner, service, shutDown } from './accuracy/boot';
import { nothingOfItStays, oneWithItsLine } from './accuracy/line-with-step';
import { oneStore } from './accuracy/one-store';
import { type Answer, ask, copiesOn, signIn, type SignedIn } from './accuracy/over-http';
import { formKey, savesOnce } from './accuracy/saves-once';

/**
 * A location and the bank accounts ticked on its form are one save, on two copies of the API over one database: the
 * location, the accounts and the line in the edit log for each are there, or nothing is. Two people's ticks both stand.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_location_banks_test -- pnpm --filter @saha-textile/api exec vitest run test/location-banks-replica-set.test.ts
 */
const DATABASE = 'saha_textile_location_banks_test';
const LOCATIONS = '/admin/locations';
const LINE = 'bank.account.locations';

describe.skipIf(!canRun())('a location saved with its bank accounts', { timeout: 90_000 }, () => {
	let copies: [NestFastifyApplication, NestFastifyApplication];
	let person: SignedIn;
	let store: Location;
	let current: BankAccount;
	let savings: BankAccount;
	let made = 0;

	const accounts = () => new MongoBankRepository().list();
	const usedAt = async (id: string) =>
		(await accounts()).filter(({ locationIds }) => locationIds.includes(id)).map(({ shortName }) => shortName);
	const place = async (id: string) => (await new MongoLocationRepository().get(id)) as Location;
	const lines = () => AuditLogModel.countDocuments({ action: LINE });

	beforeAll(async () => {
		copies = (await copiesOn(DATABASE, 2)) as typeof copies;
		person = await signIn(copies[0], OWNER_ID);
		const { storeId } = await oneStore(copies[0], '2026-04-01');
		store = await place(storeId);
		savings = await service(copies[0], BanksService).add(
			BankAccountWrite.parse({
				kind: 'savings',
				ifsc: 'SBIN0000001',
				bankName: 'State Bank of India',
				holder: 'Saha Textile',
				number: '30200087654321',
				shortName: 'SBI savings',
			}),
			owner,
		);
		current = (await accounts()).find(({ id }) => id !== savings.id) as BankAccount;
	}, 300_000);
	afterEach(() => vi.restoreAllMocks());
	afterAll(async () => {
		await getMongoose().connection.dropDatabase();
		await copies[1].close();
		await shutDown(copies[0]);
	});

	/** A new location as its form sends it, with the accounts turned on it. */
	const form = (ticked: string[], more: object = {}) => {
		made += 1;
		return {
			name: `Store ${made}`,
			shortCode: `S${String(made).padStart(3, '0')}`,
			warehouse: true,
			store: true,
			address: '5 Rashbehari Avenue',
			city: 'Kolkata',
			pin: '700019',
			stateCode: '19',
			banks: { ticked, unticked: [] },
			...more,
		};
	};
	const add = (copy: number, body: object, headers = formKey(), who = person) =>
		ask(copies[copy as 0 | 1], who, { url: LOCATIONS, body, headers });
	/** The form of a location as it was opened now: saved with these accounts turned, and anything else changed. */
	const opened = async (id: string) => {
		const { updatedAt, ...now } = await place(id);
		return (copy: number, banks: { ticked?: string[]; unticked?: string[] }, more: object = {}, who = person) =>
			ask(copies[copy as 0 | 1], who, {
				method: 'PUT',
				url: `${LOCATIONS}/${id}`,
				body: {
					...LocationUpdate.parse({ ...now, expectedUpdatedAt: updatedAt }),
					banks: { ticked: [], unticked: [], ...banks },
					...more,
				},
			});
	};
	const saved = ({ status, refusal, body }: Answer): Location => {
		expect({ status: Math.floor(status / 100), refusal }).toEqual({ status: 2, refusal: null });
		return body as Location;
	};

	savesOnce(
		() => ({ copies, person }),
		[
			{
				route: 'POST /admin/locations',
				make: () => ({ url: LOCATIONS, body: form([current.id, savings.id]) }),
				changed: (save) => ({
					...save,
					body: { ...(save.body as object), banks: { ticked: [savings.id], unticked: [] } },
				}),
				refused: (save) => ({
					...save,
					body: { ...(save.body as object), banks: { ticked: ['bank_gone'], unticked: [] } },
				}),
				numbered: true,
			},
		],
	);

	it('saves a new location with both accounts, each with its line in the edit log', async () => {
		const had = await lines();
		const { id } = saved(await add(0, form([current.id, savings.id])));
		expect(await usedAt(id)).toEqual([current.shortName, savings.shortName]);
		expect(await lines()).toBe(had + 2);
		// It is used here now too, and its own vouchers stay booked at the store it was opened for.
		expect((await new MongoBankRepository().get(current.id))?.locationId).toBe(store.id);
	});

	it('leaves nothing behind when it stops between the location and its accounts, or is refused at the last one', async () => {
		const [body, key] = [form([current.id, savings.id]), formKey()];
		const banks = new MongoBankRepository();
		const write = banks.save.bind(banks);
		const named = () => getMongoose().connection.collection('locations').countDocuments({ name: body.name });
		const all = async () => [await named(), await accounts(), await lines()];
		const before = await all();
		// The server stops after the first account.
		vi.spyOn(MongoBankRepository.prototype, 'save')
			.mockImplementationOnce(write)
			.mockRejectedValueOnce(new Error('the server stopped'));
		expect((await add(0, body, key)).status).toBe(500);
		vi.restoreAllMocks();
		expect(await all()).toEqual(before);
		// One of its accounts is gone: the whole press is refused, and says so.
		const gone = await add(1, { ...body, banks: { ticked: [current.id, 'bank_gone'], unticked: [] } }, key);
		expect([gone.status, gone.refusal]).toEqual([400, { code: 'bank_account_not_found' }]);
		expect(await all()).toEqual(before);
		// Pressed again with the accounts there are, it is saved once.
		const { id } = saved(await add(1, body, key));
		expect(await usedAt(id)).toEqual([current.shortName, savings.shortName]);
		expect(saved(await add(0, body, key)).id).toBe(id);
		expect(await named()).toBe(1);
	});

	it('changes a location and its accounts together, or neither', async () => {
		const { id } = saved(await add(0, form([current.id])));
		const save = await opened(id);
		const turned = { ticked: [savings.id], unticked: [current.id] };
		const places = service(copies[0], LocationsService);
		const write = LocationUpdate.parse({
			...(await place(id)),
			expectedUpdatedAt: (await place(id)).updatedAt,
			phone: '+91 33 4000 1234',
			banks: turned,
		});
		await nothingOfItStays([MongoBankRepository.prototype, 'save'], () =>
			places.update(id, write, OWNER_ID, owner),
		);
		const refused = await save(1, { ...turned, ticked: ['bank_gone'] }, { phone: '+91 33 4000 1234' });
		expect([refused.status, refused.refusal]).toEqual([400, { code: 'bank_account_not_found' }]);
		expect([(await place(id)).phone, await usedAt(id)]).toEqual(['', [current.shortName]]);

		saved(await save(1, turned, { phone: '+91 33 4000 1234' }));
		expect([(await place(id)).phone, await usedAt(id)]).toEqual(['+91 33 4000 1234', [savings.shortName]]);
		// The same form sent again is an older copy by now: nothing is turned back or twice.
		expect((await save(0, turned)).refusal?.code).toBe('stale_revision');
		expect(await usedAt(id)).toEqual([savings.shortName]);
	});

	it('takes an account off a location with its line, or not at all', async () => {
		const { id } = saved(await add(0, form([current.id])));
		const write = LocationUpdate.parse({
			...(await place(id)),
			expectedUpdatedAt: (await place(id)).updatedAt,
			banks: { ticked: [], unticked: [current.id] },
		});
		const { line } = await oneWithItsLine(LINE, () =>
			service(copies[0], LocationsService).update(id, write, OWNER_ID, owner),
		);
		expect(await usedAt(id)).toEqual([]);
		expect([line.entityId, line.actorUserId, line.metadata]).toEqual([
			current.id,
			OWNER_ID,
			{ name: current.shortName, locationId: id },
		]);
	});

	it('saves one of two presses of a changed location at the same moment, with its accounts turned once', async () => {
		for (let round = 0; round < 5; round += 1) {
			const { id } = saved(await add(0, form([])));
			const [save, had] = [await opened(id), await lines()];
			const both = await raceAtOnce(2, (copy) => save(copy, { ticked: [savings.id] }));
			const answers = both.map((run) => (run.ok ? run.value.status : run.error)).sort();
			expect(answers).toEqual([200, 409]);
			expect([await usedAt(id), await lines()]).toEqual([[savings.shortName], had + 1]);
		}
	});

	it('keeps both people’s ticks when they use one account at two locations at the same moment', async () => {
		for (let round = 0; round < 5; round += 1) {
			const ids = [saved(await add(0, form([]))).id, saved(await add(0, form([]))).id];
			const saves = [await opened(ids[0] as string), await opened(ids[1] as string)];
			const both = await raceAtOnce(2, (copy) =>
				(saves[copy] as (typeof saves)[number])(copy, { ticked: [savings.id] }),
			);
			expect(both.map((run) => (run.ok ? run.value.status : run.error))).toEqual([200, 200]);
			expect([await usedAt(ids[0] as string), await usedAt(ids[1] as string)]).toEqual([
				[savings.shortName],
				[savings.shortName],
			]);
		}
	});

	it('turns accounts only for someone who manages them and works at the location; its own details need neither', async () => {
		const at = new Date().toISOString();
		const elsewhere = saved(await add(0, form([]))).id;
		const clerk = async (who: string, permissions: string[]) => {
			await addStaff(copies[0], who, who, [], [store.id]);
			const user = { id: who, email: `${who}@example.test`, displayName: who, role: 'admin', status: 'active' };
			await new MongoAdminUserRepository().save(AdminUser.parse(user));
			const role = { id: `role_${who}`, key: who.replace('_', '-'), label: who, baseRole: 'admin', permissions };
			await new MongoRoleRepository().create(Role.parse({ ...role, createdAt: at, updatedAt: at }));
			await new MongoAdminUserRoleAssignmentRepository().assign(
				AdminUserRoleAssignment.parse({ id: `ura_${who}`, userId: who, roleId: role.id, assignedAt: at }),
			);
			return signIn(copies[0], who);
		};
		const shops = ['setting.index', 'location.edit'];
		const keeper = await clerk('adm_keeper', [...shops, 'accounts.index', 'accounts.edit']);
		const helper = await clerk('adm_helper', shops);
		const ticked = { ticked: [savings.id] };
		const told = ({ status, refusal }: Answer) => [status, refusal?.code ?? null];
		// Working at the store only: its accounts can be turned there, and nowhere else.
		saved(await (await opened(store.id))(0, ticked, {}, keeper));
		expect(told(await (await opened(elsewhere))(0, ticked, {}, keeper))).toEqual([403, 'location_out_of_scope']);
		expect(told(await add(0, form([savings.id]), formKey(), keeper))).toEqual([403, 'location_out_of_scope']);
		expect((await (await opened(store.id))(0, { unticked: [savings.id] }, {}, helper)).status).toBe(403);
		expect([await usedAt(elsewhere), await usedAt(store.id)]).toEqual([[], [current.shortName, savings.shortName]]);
		// With no account turned, both save a location's own details, as before.
		saved(await (await opened(elsewhere))(0, {}, { phone: '1' }, keeper));
		saved(await (await opened(elsewhere))(1, {}, { phone: '2' }, helper));
		saved(await add(1, form([]), formKey(), helper));
	});
});
