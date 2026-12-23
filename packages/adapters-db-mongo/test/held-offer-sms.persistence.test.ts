import { HeldOfferSms } from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import { HeldOfferSmsModel } from '../src/models/index';
import { MongoHeldOfferSmsRepository } from '../src/repositories/held-offer-sms.repository';
import { hasMongoEnv, runPrefix } from './mongo-test-env';

const P = runPrefix('held-sms');
/** 09:00 India time on 24 Dec 2026. */
const OPENS = new Date('2026-12-24T03:30:00.000Z');

const row = (n: number, dueAt = OPENS): HeldOfferSms =>
	HeldOfferSms.parse({
		id: `${P}${n}`,
		idempotencyKey: `event:${P}evt:sms:mc_${n}`,
		eventId: `${P}evt`,
		consentRecordId: `mc_${n}`,
		dueAt: dueAt.toISOString(),
		status: 'held',
		createdAt: '2026-12-23T16:30:00.000Z',
	});

/**
 * Offer SMS held until the promotional hours open, on the replica set: each send key held once, one run takes each row,
 * a row a stopped copy left `sending` is taken over on the database's clock, and a row ends once. Only this suite's rows
 * are touched, and they are removed afterwards.
 */
describe.runIf(hasMongoEnv())('held offer SMS (rs0)', () => {
	const held = new MongoHeldOfferSmsRepository();
	const mine = { _id: { $regex: `^${P}` } };

	beforeAll(async () => {
		await connectMongo();
		await HeldOfferSmsModel.syncIndexes();
		await HeldOfferSmsModel.deleteMany(mine).exec();
	});

	afterAll(async () => {
		await HeldOfferSmsModel.deleteMany(mine).exec();
		await disconnectMongo();
	});

	it('holds each send key once, however often it is held', async () => {
		expect(await held.hold([])).toBe(0);
		expect(await held.hold([row(1), row(2, new Date(OPENS.getTime() + 60_000))])).toBe(2);
		// A second run (or copy) holding the same SMS under new ids writes nothing new; only the new key is written.
		expect(await held.hold([{ ...row(1), id: `${P}1b` }, row(3, new Date(OPENS.getTime() + 120_000))])).toBe(1);
		expect(await HeldOfferSmsModel.countDocuments(mine).exec()).toBe(3);
		expect(await HeldOfferSmsModel.findById(`${P}1b`).lean().exec()).toBeNull();
	});

	it('gives each due row to one run, oldest first, and nothing before its time', async () => {
		expect(await held.claimDue(new Date(OPENS.getTime() - 1), 60_000)).toBeNull();
		// Two copies asking at once for one due row: one gets it.
		const [a, b] = await Promise.all([held.claimDue(OPENS, 60_000), held.claimDue(OPENS, 60_000)]);
		const taken = [a, b].filter((one) => one !== null);
		expect(taken).toHaveLength(1);
		expect(taken[0]).toEqual({ ...row(1), status: 'sending' });
		const later = new Date(OPENS.getTime() + 120_000);
		expect((await held.claimDue(later, 60_000))?.id).toBe(`${P}2`);
		expect((await held.claimDue(later, 60_000))?.id).toBe(`${P}3`);
		expect(await held.claimDue(later, 60_000)).toBeNull();
	});

	it('takes over a row a stopped copy left sending, once its claim is old on the database clock', async () => {
		await HeldOfferSmsModel.updateOne({ _id: `${P}2` }, { $set: { claimedAt: new Date(Date.now() - 120_000) } });
		expect((await held.claimDue(OPENS, 60_000))?.id).toBe(`${P}2`);
		expect(await held.claimDue(OPENS, 60_000)).toBeNull();
	});

	it('ends a row it took, once, with the answer or the reason', async () => {
		const doneAt = '2026-12-24T03:30:05.000Z';
		await held.finish(`${P}1`, { status: 'sent', outcome: 'sent', outboxEntryId: 'outbox_1', doneAt });
		// Another copy finishing the same row later changes nothing.
		await held.finish(`${P}1`, { status: 'dropped', outcome: 'no_consent', outboxEntryId: null, doneAt });
		await held.finish(`${P}2`, { status: 'dropped', outcome: 'event_ended', outboxEntryId: null, doneAt });
		const rows = await HeldOfferSmsModel.find(mine).sort({ _id: 1 }).lean().exec();
		expect(
			rows.map((one) => [one._id, one.status, one.outcome, one.outboxEntryId, one.doneAt?.toISOString()]),
		).toEqual([
			[`${P}1`, 'sent', 'sent', 'outbox_1', doneAt],
			[`${P}2`, 'dropped', 'event_ended', null, doneAt],
			[`${P}3`, 'sending', null, null, undefined],
		]);
		// An ended row is never taken again.
		await HeldOfferSmsModel.updateMany(mine, { $set: { claimedAt: new Date(0) } });
		expect((await held.claimDue(new Date(OPENS.getTime() + 120_000), 60_000))?.id).toBe(`${P}3`);
		await held.finish(`${P}3`, { status: 'sent', outcome: 'suppressed_no_consent', outboxEntryId: 'o3', doneAt });
		await HeldOfferSmsModel.updateMany(mine, { $set: { claimedAt: new Date(0) } });
		expect(await held.claimDue(new Date(OPENS.getTime() + 120_000), 60_000)).toBeNull();
	});

	it('keeps the country and zones it was batched by, and records a row with no window as dropped at once', async () => {
		const createdAt = '2026-12-24T16:30:00.000Z';
		const batched = { ...row(4), country: 'US', timeZones: ['America/New_York', 'Pacific/Honolulu'] };
		const none = {
			...row(5),
			country: 'XK',
			timeZones: [],
			dueAt: createdAt,
			createdAt,
			dropped: 'no_time_zone' as const,
		};
		expect(await held.hold([batched, none])).toBe(2);
		const docs = await HeldOfferSmsModel.find({ _id: { $in: [`${P}4`, `${P}5`] } })
			.sort({ _id: 1 })
			.lean()
			.exec();
		expect(
			docs.map((one) => [one.country, one.timeZones, one.status, one.outcome, one.doneAt?.toISOString() ?? null]),
		).toEqual([
			['US', ['America/New_York', 'Pacific/Honolulu'], 'held', null, null],
			['XK', [], 'dropped', 'no_time_zone', createdAt],
		]);
	});

	it('puts a row it took back to wait for its next window, with the place that window was worked out for', async () => {
		const taken = await held.claimDue(OPENS, 60_000);
		expect(taken).toMatchObject({ id: `${P}4`, status: 'sending', country: 'US' });
		const next = { dueAt: '2026-12-25T19:00:00.000Z', country: 'CA', timeZones: ['America/Toronto'] };
		await held.defer(`${P}4`, next);
		// A row not taken by this run (here: already back to waiting) is left as it is.
		await held.defer(`${P}4`, { ...next, dueAt: '2027-01-01T00:00:00.000Z' });
		const doc = await HeldOfferSmsModel.findById(`${P}4`).lean().exec();
		expect([doc?.status, doc?.dueAt.toISOString(), doc?.country, doc?.timeZones, doc?.claimedAt]).toEqual([
			'held',
			next.dueAt,
			'CA',
			['America/Toronto'],
			null,
		]);
		expect(await held.claimDue(new Date('2026-12-25T18:59:00.000Z'), 60_000)).toBeNull();
		expect((await held.claimDue(new Date(next.dueAt), 60_000))?.id).toBe(`${P}4`);
		await held.finish(`${P}4`, {
			status: 'dropped',
			outcome: 'no_consent',
			outboxEntryId: null,
			doneAt: next.dueAt,
		});
	});

	it('reads a row written before 24 Dec 2026, with no country or zones, as having none', async () => {
		await HeldOfferSmsModel.collection.insertOne({
			_id: `${P}6` as never,
			idempotencyKey: `event:${P}evt:sms:mc_6`,
			eventId: `${P}evt`,
			consentRecordId: 'mc_6',
			dueAt: new Date('2020-01-01T00:00:00.000Z'),
			status: 'held',
			outcome: null,
			outboxEntryId: null,
			claimedAt: null,
			createdAt: new Date('2020-01-01T00:00:00.000Z'),
			doneAt: null,
		});
		expect(await held.claimDue(OPENS, 60_000)).toMatchObject({ id: `${P}6`, country: null, timeZones: [] });
		await held.finish(`${P}6`, {
			status: 'dropped',
			outcome: 'no_consent',
			outboxEntryId: null,
			doneAt: OPENS.toISOString(),
		});
	});

	it('reads an ended row back with its finish time', async () => {
		const ended = await HeldOfferSmsModel.findOneAndUpdate(
			{ _id: `${P}1` },
			{ $set: { status: 'sending', claimedAt: new Date(0) } },
		).exec();
		expect(ended).not.toBeNull();
		expect(await held.claimDue(OPENS, 60_000)).toMatchObject({
			id: `${P}1`,
			status: 'sending',
			outcome: 'sent',
			outboxEntryId: 'outbox_1',
			doneAt: '2026-12-24T03:30:05.000Z',
		});
	});
});
