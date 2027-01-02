import {
	AuditLogModel,
	MongoCashRepository,
	MongoGeneralLedgerRepository,
	MongoLocationRepository,
} from '@saha-textile/adapters-db-mongo';
import { type CashBoxWrite, CashSettingsWrite, LocationUpdate, LocationWrite } from '@saha-textile/contracts';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { CashService } from '../src/cash/cash.service';
import { LedgerService } from '../src/ledger/ledger.service';
import { LocationsService } from '../src/locations/locations.service';
import { bootOn, canRun, OWNER_ID, refusal, service, shutDown } from './accuracy/boot';
import { oneStore } from './accuracy/one-store';

/**
 * A location's rename on the real books: the ledgers of its cash boxes take the new name in the step that saves it, so
 * the chart, the statements and the day sheets never name a place that is called something else by now.
 *
 *   bash .claude/audit-verdict-23dec/dbtest.sh saha_textile_box_ledger_names_test pnpm --filter @saha-textile/api exec vitest run test/box-ledger-names-replica-set.test.ts
 */
const DATABASE = 'saha_textile_box_ledger_names_test';

describe.skipIf(!canRun())('a location is renamed', () => {
	let app: NestFastifyApplication;
	let placeId = '';

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		await oneStore(app, '2026-04-01');
	}, 180_000);
	afterEach(() => vi.restoreAllMocks());
	afterAll(async () => shutDown(app));

	const places = () => service(app, LocationsService);
	const cash = () => service(app, CashService);
	const form = (name: string, over: object = {}) =>
		LocationWrite.parse({
			name,
			shortCode: 'TWO',
			store: true,
			address: '5 Rashbehari Avenue',
			pin: '700019',
			stateCode: '19',
			city: 'Kolkata',
			...over,
		});
	const box = (name: string, over: Partial<CashBoxWrite> = {}) => ({
		name,
		locationId: placeId,
		kind: 'day_sheet',
		floatPaise: 0,
		countedBy: 'cashier',
		reviewedBy: 'location_manager',
		...over,
	});
	const here = async () => (await cash().settingsView()).boxes.filter(({ locationId }) => locationId === placeId);
	/** Settings › Cash boxes, saved with every box there is as `changed` makes it, and the new ones. */
	const saveBoxes = async (changed: (name: string) => string, ...added: unknown[]) => {
		const { settings, boxes } = await cash().settingsView();
		const write = { boxes: [...boxes.map((row) => ({ ...row, name: changed(row.name) })), ...added] };
		return cash().saveSettings(
			CashSettingsWrite.parse({ ...settings, expectedUpdatedAt: settings.updatedAt, ...write }),
			OWNER_ID,
		);
	};
	const asItIs = (name: string) => name;
	/** The form as it was opened now, saved with another name. */
	const opened = async (over: object = {}) => {
		const { updatedAt } = await places().added(placeId);
		return (name: string) =>
			places().update(
				placeId,
				LocationUpdate.parse(form(name, { expectedUpdatedAt: updatedAt, ...over })),
				OWNER_ID,
			);
	};
	const rename = async (name: string, over: object = {}) => (await opened(over))(name);
	const placeName = async () => (await places().added(placeId)).name;
	/** What the chart calls the ledgers of this location's boxes. */
	const ledgers = async () => {
		const used = new Set((await here()).map(({ ledgerId }) => ledgerId));
		return (await service(app, LedgerService).chart()).ledgers
			.filter(({ id }) => used.has(id))
			.map(({ name }) => name)
			.sort();
	};
	const lines = () => AuditLogModel.countDocuments({ action: 'accounts.ledger.update' });
	/** Lets `other` start when this store method is reached, and waits for its end, or a moment when it has to wait. */
	const meanwhile = <T extends object>(store: T, method: keyof T & string, other: () => Promise<unknown>) => {
		let start = () => {};
		const ended = new Promise<void>((go) => (start = go)).then(other).then(
			() => 'saved',
			(error: unknown) => refusal(Promise.reject(error)),
		);
		const real = store[method] as unknown as (...given: unknown[]) => unknown;
		vi.spyOn(store as Record<string, () => unknown>, method).mockImplementationOnce(async function (
			this: unknown,
			...given: unknown[]
		) {
			const done = await real.apply(this, given);
			start();
			await Promise.race([ended, new Promise((go) => setTimeout(go, 400))]);
			return done;
		} as never);
		return ended;
	};

	beforeEach(async () => {
		if (!placeId) placeId = (await places().create(form('Gariahat'), OWNER_ID)).id;
		if (!(await here()).length) await saveBoxes(asItIs, box('Counter till'), box('Small cash'));
		if ((await placeName()) !== 'Gariahat') await rename('Gariahat');
		await saveBoxes((name) => name.replace(/ 2$/, ''));
	});

	it('and the ledgers of its boxes take the new name with it, each with its line in the edit log', async () => {
		const before = await lines();
		await rename('Gariahat Market');
		expect(await ledgers()).toEqual(['Counter till · Gariahat Market', 'Small cash · Gariahat Market']);
		expect(await lines()).toBe(before + 2);
		const line = await AuditLogModel.findOne({ action: 'accounts.ledger.update' }).sort({ createdAt: -1 }).lean();
		expect(line).toMatchObject({ actorUserId: OWNER_ID, entityType: 'ledger', retentionTier: 'books' });
		expect(line?.diffs).toMatchObject([{ field: 'name', after: expect.stringContaining('Gariahat Market') }]);
	});

	it('and nothing of its books is touched when the name stays', async () => {
		const before = await lines();
		await rename('Gariahat', { address: '6 Rashbehari Avenue' });
		expect([await lines(), await ledgers()]).toEqual([
			before,
			['Counter till · Gariahat', 'Small cash · Gariahat'],
		]);
	});

	it('or keeps its old name everywhere when the save stops between its writes', async () => {
		const before = await lines();
		const real = MongoGeneralLedgerRepository.prototype.changeLedger;
		vi.spyOn(MongoGeneralLedgerRepository.prototype, 'changeLedger')
			.mockImplementationOnce(function (this: MongoGeneralLedgerRepository, ...given) {
				return real.apply(this, given);
			})
			.mockRejectedValueOnce(new Error('the server stopped'));
		await expect(rename('Gariahat Market')).rejects.toThrow('the server stopped');
		expect([await placeName(), await lines(), await ledgers()]).toEqual([
			'Gariahat',
			before,
			['Counter till · Gariahat', 'Small cash · Gariahat'],
		]);
	});

	it('once when Save is pressed twice at the same moment', async () => {
		const before = await lines();
		const save = await opened();
		const answers = await Promise.allSettled([save('Gariahat Market'), save('Gariahat Market')]);
		expect(answers.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);
		expect([await placeName(), await lines(), (await ledgers())[0]]).toEqual([
			'Gariahat Market',
			before + 2,
			'Counter till · Gariahat Market',
		]);
	});

	it('while the cash boxes are saved, and the boxes saved then carry the new name too', async () => {
		const renamed = meanwhile(MongoCashRepository.prototype, 'saveBox', () => rename('Gariahat Market'));
		await saveBoxes((name) => `${name} 2`, box('Fair till'));
		expect(await renamed).toBe('saved');
		expect(await ledgers()).toEqual([
			'Counter till 2 · Gariahat Market',
			'Fair till · Gariahat Market',
			'Small cash 2 · Gariahat Market',
		]);
	});

	it('just before the cash boxes are saved from a page opened earlier, and they carry the new name', async () => {
		const saved = meanwhile(MongoLocationRepository.prototype, 'save', () => saveBoxes((name) => `${name} 2`));
		await rename('Gariahat Market');
		expect(await saved).toBe('saved');
		expect(await ledgers()).toEqual([
			'Counter till 2 · Gariahat Market',
			'Fair till 2 · Gariahat Market',
			'Small cash 2 · Gariahat Market',
		]);
	});
});
