import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	AuditLogModel,
	getMongoose,
	MongoCashRepository,
	MongoGeneralLedgerRepository,
	MongoLocationRepository,
} from '@saha-textile/adapters-db-mongo';
import { CashSettingsWrite, DetailChange, type Location, LocationUpdate, LocationWrite } from '@saha-textile/contracts';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { CashService } from '../src/cash/cash.service';
import { ScheduledJobs } from '../src/infra/cluster/scheduled-jobs';
import { LedgerService } from '../src/ledger/ledger.service';
import { LaterDetailsJob } from '../src/locations/later-details.job';
import { LocationsService } from '../src/locations/locations.service';
import { bootOn, canRun, OWNER_ID, service, shutDown } from './accuracy/boot';
import { meanwhile } from './accuracy/meanwhile';
import { oneStore } from './accuracy/one-store';

/**
 * A location's name typed ahead, on the real books ("When a detail changes", approved 31 Dec 2026): it takes over by
 * itself on its day, and the ledgers of its cash boxes follow on that day, once, however late the round comes.
 *
 *   MONGODB_URI=... MONGODB_DB_NAME=saha_textile_details_on_day_test RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/details-on-their-day-replica-set.test.ts
 */
const DATABASE = 'saha_textile_details_on_day_test';
const DAY = '2027-01-15';
/** A minute before and after midnight in India, and two days later. */
const JUST_BEFORE = '2027-01-14T18:29:00.000Z';
const JUST_AFTER = '2027-01-14T18:31:00.000Z';
const TWO_DAYS_LATE = '2027-01-17T05:00:00.000Z';
const OLD = ['Counter till · Gariahat', 'Small cash · Gariahat'];
const NEW = ['Counter till · Gariahat Market', 'Small cash · Gariahat Market'];

describe.skipIf(!canRun())('a location’s name that begins on a later day', { timeout: 60_000 }, () => {
	let app: NestFastifyApplication;
	let placeId = '';
	let ledgerIds: string[] = [];
	let linesBefore = 0;

	const at = (moment: string) => vi.setSystemTime(new Date(moment));
	const places = () => service(app, LocationsService);
	const cash = () => service(app, CashService);
	const books = () => service(app, LedgerService);
	const place = (): Promise<Location> => places().added(placeId);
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
	const rename = async (name: string, change: object | null) => {
		const { updatedAt: expectedUpdatedAt } = await place();
		const write = { ...form(name), expectedUpdatedAt, ...(change ? { change: DetailChange.parse(change) } : {}) };
		return places().update(placeId, LocationUpdate.parse(write), OWNER_ID);
	};
	const follow = () => places().followNamesOnTheirDay();
	const mine = async () =>
		(await books().chart()).ledgers
			.filter(({ id }) => ledgerIds.includes(id))
			.sort((a, b) => a.name.localeCompare(b.name));
	const names = async () => (await mine()).map(({ name }) => name);
	const lines = async () => (await AuditLogModel.countDocuments({ action: 'accounts.ledger.update' })) - linesBefore;

	beforeEach(async () => {
		vi.useFakeTimers({ toFake: ['Date'] });
		at('2026-12-20T06:00:00.000Z');
		app = await bootOn(DATABASE);
		await oneStore(app, '2026-04-01');
		placeId = (await places().create(form('Gariahat'), OWNER_ID)).id;
		const { settings, boxes } = await cash().settingsView();
		const box = { locationId: placeId, kind: 'day_sheet', floatPaise: 0, countedBy: 'cashier' };
		const added = ['Counter till', 'Small cash'].map((name) => ({ ...box, name, reviewedBy: 'location_manager' }));
		await cash().saveSettings(
			CashSettingsWrite.parse({
				...settings,
				expectedUpdatedAt: settings.updatedAt,
				boxes: [...boxes, ...added],
			}),
			OWNER_ID,
		);
		ledgerIds = (await cash().settingsView()).boxes
			.filter(({ locationId }) => locationId === placeId)
			.map(({ ledgerId }) => ledgerId);
		await rename('Gariahat Market', { kind: 'day', on: DAY });
		linesBefore = await AuditLogModel.countDocuments({ action: 'accounts.ledger.update' });
	}, 180_000);
	afterEach(async () => {
		vi.restoreAllMocks();
		vi.useRealTimers();
		await app.close();
	});
	afterAll(() => shutDown(undefined));

	it('reaches the ledgers of its cash boxes when the day comes in India, and not before', async () => {
		at(JUST_BEFORE);
		expect([await follow(), (await place()).name, await names()]).toEqual([undefined, 'Gariahat', OLD]);
		at(JUST_AFTER);
		expect((await place()).name).toBe('Gariahat Market');
		expect(await follow()).toBe('The cash boxes’ ledgers carry the new name of Gariahat Market');
		expect([await names(), await lines()]).toEqual([NEW, 2]);
		const line = await AuditLogModel.findOne({ action: 'accounts.ledger.update' }).sort({ createdAt: -1 }).lean();
		expect(line).toMatchObject({ entityType: 'ledger', retentionTier: 'books' });
		expect(line?.actorUserId ?? null).toBeNull();
		expect([await follow(), await lines()]).toEqual([undefined, 2]);
	});

	it('reaches them once when two copies come to it at the same moment', async () => {
		at(JUST_AFTER);
		const both = await raceAtOnce(2, follow);
		expect(both.filter(({ ok }) => !ok)).toEqual([]);
		expect([await names(), await lines()]).toEqual([NEW, 2]);
	});

	it('reaches them two days late, when no server ran on the day', async () => {
		at(TWO_DAYS_LATE);
		// The app of a test isn't started, so the job is registered as the start does it.
		service(app, LaterDetailsJob).onModuleInit();
		const jobs = service(app, ScheduledJobs);
		expect(await jobs.poll('details-on-their-day')).toBe('ran');
		expect([await names(), await lines()]).toEqual([NEW, 2]);
		const run = await getMongoose().connection.collection('jobRuns').findOne({ job: 'details-on-their-day' });
		expect(run).toMatchObject({ outcome: 'done', detail: expect.stringContaining('Gariahat Market') });
		// Done for now: not due again at once.
		expect(await jobs.poll('details-on-their-day')).toBe('not-taken');
	});

	it('changes nothing when it was taken back before its day', async () => {
		const { places: rows = [], ...kept } = await place();
		const updatedAt = '2026-12-21T06:00:00.000Z';
		const left = rows.filter(({ from }) => from !== DAY);
		expect([rows.length, left.length]).toEqual([2, 1]);
		await new MongoLocationRepository().save({ ...kept, places: left, updatedAt }, kept.updatedAt);
		at(JUST_AFTER);
		expect([await follow(), (await place()).name]).toEqual([undefined, 'Gariahat']);
		expect([await names(), await lines()]).toEqual([OLD, 0]);
	});

	it('leaves a ledger somebody named themselves, and brings the other along', async () => {
		const [till] = await mine();
		if (!till) throw new Error('no ledger for the counter till');
		const own = {
			name: 'Till at the door',
			groupId: till.groupId,
			active: true,
			expectedUpdatedAt: till.updatedAt,
		};
		await books().saveLedger(till.id, own, OWNER_ID);
		at(JUST_AFTER);
		await follow();
		expect(await names()).toEqual(['Small cash · Gariahat Market', 'Till at the door']);
	});

	it('leaves both as they were when it stops between them, and the next round brings both', async () => {
		at(JUST_AFTER);
		const real = MongoGeneralLedgerRepository.prototype.changeLedger;
		vi.spyOn(MongoGeneralLedgerRepository.prototype, 'changeLedger')
			.mockImplementationOnce(function (this: MongoGeneralLedgerRepository, ...given) {
				return real.apply(this, given);
			})
			.mockRejectedValueOnce(new Error('the server stopped'));
		await expect(follow()).rejects.toThrow('the server stopped');
		expect([await names(), await lines()]).toEqual([OLD, 0]);
		await follow();
		expect([await names(), await lines()]).toEqual([NEW, 2]);
	});

	it('gives way to somebody who renames the location at that very moment', async () => {
		at(JUST_AFTER);
		const slipped = meanwhile(MongoCashRepository.prototype, 'boxes', 'after', () =>
			rename('Gariahat Crossing', { kind: 'day', on: DAY }),
		);
		await follow();
		expect(slipped.calls()).toBeGreaterThan(1);
		expect(await names()).toEqual(['Counter till · Gariahat Crossing', 'Small cash · Gariahat Crossing']);
	});
});
