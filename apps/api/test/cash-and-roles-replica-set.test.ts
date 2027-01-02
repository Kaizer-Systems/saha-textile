import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	AuditLogModel,
	MongoCashMoveRepository,
	MongoGeneralLedgerRepository,
	MongoTransactionManager,
} from '@saha-textile/adapters-db-mongo';
import { CashMoveRequest, CashSettingsWrite, type CashBox, type Ledger } from '@saha-textile/contracts';
import { rolesOf, withoutRole } from '@saha-textile/core-domain';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { CashMovesService } from '../src/cash/cash-moves.service';
import { CashService } from '../src/cash/cash.service';
import { LedgerService } from '../src/ledger/ledger.service';
import { RolesService } from '../src/ledger/roles';
import { bootOn, canRun, owner, OWNER_ID, service, shutDown } from './accuracy/boot';
import { oneWithItsLine } from './accuracy/line-with-step';
import { oneStore } from './accuracy/one-store';

/**
 * Two people at the same moment, on the whole API and the replica set: a deposit turned down and answered by somebody
 * else, and a role nobody plays given to two ledgers. Each ends with one answer and one line in the edit log for it.
 *
 *   MONGODB_URI=... MONGODB_DB_NAME=saha_textile_cash_and_roles_test RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/cash-and-roles-replica-set.test.ts
 */
const DATABASE = 'saha_textile_cash_and_roles_test';
const AT = '2026-11-20T06:00:00.000Z';

describe.skipIf(!canRun())('two people at the same moment', { timeout: 60_000 }, () => {
	let app: NestFastifyApplication;
	let storeId = '';
	let bankId = '';
	let till: CashBox;

	const moves = new MongoCashMoveRepository();
	const books = new MongoGeneralLedgerRepository();
	const roles = () => service(app, RolesService);
	const ledgers = () => service(app, LedgerService);
	const lines = (action: string) => AuditLogModel.find({ action }).sort({ createdAt: 1, _id: 1 }).lean().exec();
	/** What the callers of a race were refused with, by its code. */
	const refusals = (runs: Awaited<ReturnType<typeof raceAtOnce>>) =>
		runs.flatMap((run) => (run.ok ? [] : [(run.error as { response: { message: string } }).response.message]));

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		({ storeId, bankId } = await oneStore(app, '2026-04-01'));
		const cash = service(app, CashService);
		const { denominations, rules, updatedAt: expectedUpdatedAt } = (await cash.settingsView()).settings;
		const box = {
			name: 'Counter till',
			locationId: storeId,
			kind: 'day_sheet',
			floatPaise: 0,
			countedBy: 'cashier',
			reviewedBy: 'location_manager',
		};
		const saved = await cash.saveSettings(
			CashSettingsWrite.parse({ boxes: [box], denominations, rules, expectedUpdatedAt }),
			OWNER_ID,
		);
		till = saved.boxes[0] as CashBox;
	}, 180_000);
	afterEach(() => vi.restoreAllMocks());
	afterAll(async () => shutDown(app));

	describe('a deposit turned down', () => {
		const waiting = (id: string) =>
			moves.insert(
				CashMoveRequest.parse({
					id,
					kind: 'bank_deposit',
					locationId: storeId,
					boxId: till.id,
					boxName: till.name,
					toId: bankId,
					toName: 'HDFC current account',
					amountPaise: 60_000,
					status: 'waiting',
					makerRank: 0,
					madeBy: 'adm_cashier',
					madeByName: 'Cashier',
					madeAt: AT,
				}),
			);
		const turnDown = (id: string) => service(app, CashMovesService).decide(id, false, 'Wrong slip', owner);

		it('is saved with its line in the edit log, or still waits', async () => {
			await waiting('cmv_line');
			const { done, line } = await oneWithItsLine('cash.move.reject', () => turnDown('cmv_line'));
			expect(done).toMatchObject({ status: 'rejected', reason: 'Wrong slip', decidedBy: OWNER_ID });
			expect(line).toMatchObject({
				actorUserId: OWNER_ID,
				entityId: 'cmv_line',
				diffs: [{ field: 'status', before: 'waiting', after: 'rejected' }],
			});
			expect(await moves.get('cmv_line')).toEqual(done);
		});

		it('is turned down once by two at the same moment, and the other is told', async () => {
			await waiting('cmv_twice');
			const before = (await lines('cash.move.reject')).length;
			const runs = await raceAtOnce(2, () => turnDown('cmv_twice'));
			expect(runs.filter((run) => run.ok)).toHaveLength(1);
			expect(refusals(runs)).toEqual(['cash_move_changed']);
			expect(await moves.get('cmv_twice')).toMatchObject({ status: 'rejected', version: 1 });
			expect(await lines('cash.move.reject')).toHaveLength(before + 1);
		});
	});

	describe('a role nobody plays', () => {
		/** The names of the ledgers that play the role. */
		const players = async (role: string) =>
			(await books.chart()).ledgers
				.filter((one) => one.active && rolesOf(one).includes(role))
				.map(({ id }) => id);
		/**
		 * A role of the engine that no ledger plays: a chart gives each one a ledger, so it is taken off the one that has it,
		 * as in books whose ledger was switched off. A new one at each call.
		 */
		let freed = 0;
		const unplayed = async () => {
			const rows = (await roles().rows()).filter((row) => row.target === 'ledger' && row.holderId);
			const { key, holderId } = rows[(freed += 1)] as (typeof rows)[number];
			const holder = (await books.chart()).ledgers.find(({ id }) => id === holderId) as Ledger;
			const without = { ...holder, roles: withoutRole(holder, key) };
			await new MongoTransactionManager().withTransaction((context) =>
				books.changeLedger(without, holder.updatedAt, context),
			);
			expect(await players(key)).toEqual([]);
			return key;
		};
		const add = async (name: string) => {
			const group = (await books.chart()).groups.find((one) => one.systemKey === 'current_assets');
			const write = { name, groupId: String(group?.id), active: true, expectedUpdatedAt: null };
			return (await ledgers().addLedger(write, OWNER_ID)).id;
		};
		const point = (role: string, ledgerId: string) => roles().point(role, { ledgerId }, owner);

		it('given to two ledgers by two people ends with the one pressed last', async () => {
			const role = await unplayed();
			const chosen = [await add('Chosen by one'), await add('Chosen by the other')];
			const before = (await lines('accounts.role.point')).length;
			const runs = await raceAtOnce(2, (index) => point(role, String(chosen[index])));
			expect(refusals(runs)).toEqual([]);
			const playing = await players(role);
			expect(playing).toHaveLength(1);
			expect((await roles().rows()).find(({ key }) => key === role)).toMatchObject({
				holderId: playing[0],
				problem: null,
			});
			// The second one's line says from whom the role was taken.
			const written = (await lines('accounts.role.point')).slice(before);
			const from = written.map((line) => (line['diffs'] as { before: string | null }[])[0]?.before ?? null);
			expect(from).toHaveLength(2);
			expect(from).toEqual(expect.arrayContaining([null, expect.stringMatching(/^Chosen by /)]));
			// Pressed again on the ledger that has it: nothing is changed, and no line says so.
			await point(role, String(playing[0]));
			expect(await players(role)).toEqual(playing);
			expect(await lines('accounts.role.point')).toHaveLength(before + 2);
		});

		it('given to a ledger while an entry makes its own ends with one of the two', async () => {
			const role = await unplayed();
			const chosen = await add('Chosen for the role');
			const entry = () =>
				new MongoTransactionManager().withTransaction(() =>
					ledgers().ensureRoleLedger(role, 'Made for the role', 'current_assets', OWNER_ID),
				);
			const runs = await raceAtOnce<unknown>(2, (index) => (index ? point(role, chosen) : entry()));
			expect(refusals(runs)).toEqual([]);
			// Whoever came second found the first one's: the entry posts to the chosen ledger, or the role moved to it.
			expect(await players(role)).toEqual([chosen]);
			expect(await ledgers().ensureRoleLedger(role, 'Made for the role', 'current_assets', OWNER_ID)).toBe(
				chosen,
			);
		});

		it('stands as it was when the server stops before the line is written', async () => {
			const role = await unplayed();
			const chosen = await add('Chosen in one step');
			await oneWithItsLine('accounts.role.point', () => point(role, chosen));
			expect(await players(role)).toEqual([chosen]);
		});
	});
});
