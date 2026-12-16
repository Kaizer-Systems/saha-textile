import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import { ChangeSignalModel, JobLeaseModel, JobRunModel } from '../src/models/cluster.model';
import {
	MongoChangeSignalRepository,
	MongoJobLeaseRepository,
	MongoJobRunRepository,
	signalOf,
} from '../src/repositories/cluster.repository';
import { hasMongoEnv } from './mongo-test-env';

describe('change stream reading (no database)', () => {
	it('takes the topic and version from inserts, updates and replaces, and 0 from a delete', () => {
		expect(signalOf({ operationType: 'insert', documentKey: { _id: 'brand' }, fullDocument: { v: 1 } })).toEqual({
			topic: 'brand',
			version: 1,
		});
		expect(
			signalOf({
				operationType: 'update',
				documentKey: { _id: 'brand' },
				updateDescription: { updatedFields: { v: 4 } },
			}),
		).toEqual({ topic: 'brand', version: 4 });
		expect(signalOf({ operationType: 'delete', documentKey: { _id: 'brand' } })).toEqual({
			topic: 'brand',
			version: 0,
		});
	});

	it('ignores a change with no topic or no version', () => {
		expect(signalOf({ operationType: 'insert', documentKey: {} })).toBeNull();
		expect(signalOf({ operationType: 'update', documentKey: { _id: 'brand' }, updateDescription: {} })).toBeNull();
		expect(signalOf({ operationType: 'update', documentKey: { _id: 'brand' } })).toBeNull();
	});
});

describe('a change stream that fails (no database)', () => {
	it('closes the stream, says so once, and passes on each version change meanwhile', async () => {
		const stream = Object.assign(new EventEmitter(), {
			close: vi.fn().mockRejectedValueOnce(new Error('already closed')).mockResolvedValue(undefined),
		});
		const watch = vi.spyOn(ChangeSignalModel, 'watch').mockReturnValue(stream as never);
		const onChange = vi.fn();
		const onError = vi.fn();
		const handle = new MongoChangeSignalRepository().watch(onChange, onError);
		stream.emit('change', {
			operationType: 'update',
			documentKey: { _id: 'brand' },
			updateDescription: { updatedFields: { v: 2 } },
		});
		stream.emit('change', {
			operationType: 'update',
			documentKey: { _id: 'brand' },
			updateDescription: { updatedFields: {} },
		});
		expect(onChange).toHaveBeenCalledExactlyOnceWith('brand', 2);
		const failure = new Error('resume token lost');
		stream.emit('error', failure);
		stream.emit('error', new Error('second'));
		expect(onError).toHaveBeenCalledExactlyOnceWith(failure);
		expect(stream.close).toHaveBeenCalledOnce();
		await handle.close();
		expect(stream.close).toHaveBeenCalledTimes(2);
		// Closed by its owner: the driver's "closed" error is not a failure.
		const quiet = vi.fn();
		const second = new MongoChangeSignalRepository().watch(onChange, quiet);
		await second.close();
		stream.emit('error', new Error('ChangeStream is closed'));
		expect(quiet).not.toHaveBeenCalled();
		watch.mockRestore();
	});
});

describe.skipIf(!hasMongoEnv())('job leases, runs and change signals (integration)', () => {
	const suffix = randomUUID().slice(0, 8);
	const name = (what: string) => `test-${what}-${suffix}`;
	const leases = new MongoJobLeaseRepository();
	const runs = new MongoJobRunRepository();
	const signals = new MongoChangeSignalRepository();

	beforeAll(async () => {
		await connectMongo();
		await JobRunModel.createIndexes();
	});

	afterAll(async () => {
		const mine = { $regex: `-${suffix}$` };
		await JobLeaseModel.deleteMany({ _id: mine });
		await JobRunModel.deleteMany({ job: mine });
		await ChangeSignalModel.deleteMany({ _id: mine });
		await disconnectMongo();
	});

	it('gives a lease to one holder at a time, on the database clock, and back after it lapses', async () => {
		const job = name('plain');
		const [a, b] = await Promise.all([
			leases.acquire(job, 'copy-a', 60_000),
			leases.acquire(job, 'copy-b', 60_000),
		]);
		const held = [a, b].filter((lease) => lease !== null);
		expect(held).toHaveLength(1);
		const lease = held[0] as NonNullable<typeof a>;
		expect(lease.until.getTime() - lease.acquiredAt.getTime()).toBe(60_000);
		expect(lease).toMatchObject({ name: job, nextRunAt: null, mark: null });
		expect(lease.token).toMatch(/^[0-9a-f-]{36}$/);

		// The same holder may take it again (a new token); another may not.
		const other = lease.holder === 'copy-a' ? 'copy-b' : 'copy-a';
		await expect(leases.acquire(job, other, 60_000)).resolves.toBeNull();
		const again = await leases.acquire(job, lease.holder, 60_000);
		expect(again?.token).not.toBe(lease.token);

		// The first token is fenced out: it can neither renew nor release.
		await expect(leases.renew(lease, 60_000)).resolves.toBeNull();
		await leases.release(lease);
		await expect(leases.acquire(job, other, 60_000)).resolves.toBeNull();

		const renewed = await leases.renew(again as NonNullable<typeof again>, 120_000);
		expect(renewed && renewed.until.getTime() - renewed.acquiredAt.getTime()).toBeGreaterThanOrEqual(120_000);

		// A lapsed lease is free for anyone.
		await JobLeaseModel.updateOne({ _id: job }, { $set: { until: new Date(Date.now() - 1_000) } });
		const taken = await leases.acquire(job, other, 60_000);
		expect(taken?.holder).toBe(other);
		await expect(leases.read(job)).resolves.toMatchObject({ holder: other, token: taken?.token });
	});

	it('takes a scheduled lease only when due, keeps the next due time and the mark, and reads a released one', async () => {
		const job = name('due');
		const later = new Date(Date.now() + 3_600_000);
		await expect(leases.acquire(job, 'copy-a', 60_000, { dueOnly: true, firstRunAt: later })).resolves.toBeNull();
		await expect(leases.read(job)).resolves.toMatchObject({ holder: '', token: '', nextRunAt: later, mark: null });
		await expect(leases.read(job).then((lease) => lease?.acquiredAt.getTime())).resolves.toBe(0);
		await expect(leases.acquire(job, 'copy-a', 60_000, { dueOnly: true })).resolves.toBeNull();

		await JobLeaseModel.updateOne({ _id: job }, { $set: { nextRunAt: new Date(Date.now() - 1_000) } });
		const [a, b] = await Promise.all([
			leases.acquire(job, 'copy-a', 60_000, { dueOnly: true }),
			leases.acquire(job, 'copy-b', 60_000, { dueOnly: true }),
		]);
		const lease = (a ?? b) as NonNullable<typeof a>;
		expect([a, b].filter(Boolean)).toHaveLength(1);
		await leases.release(lease, { nextRunAt: later, mark: 'release-3' });
		await expect(leases.read(job)).resolves.toMatchObject({ holder: '', nextRunAt: later, mark: 'release-3' });
		await expect(leases.acquire(job, 'copy-b', 60_000, { dueOnly: true })).resolves.toBeNull();

		// Released without a next time or mark: both stay as they were.
		await JobLeaseModel.updateOne({ _id: job }, { $set: { nextRunAt: new Date(0) } });
		const next = await leases.acquire(job, 'copy-b', 60_000, { dueOnly: true });
		expect(next).toMatchObject({ holder: 'copy-b', mark: 'release-3' });
		await leases.release(next as NonNullable<typeof next>);
		await expect(leases.read(job)).resolves.toMatchObject({ nextRunAt: new Date(0), mark: 'release-3' });

		// A job never seen before, with no first time: due at once, and only one copy gets it.
		const fresh = name('fresh');
		const firsts = await Promise.all([
			leases.acquire(fresh, 'copy-a', 60_000, { dueOnly: true }),
			leases.acquire(fresh, 'copy-b', 60_000, { dueOnly: true }),
		]);
		expect(firsts.filter(Boolean)).toHaveLength(1);
		await expect(leases.read(name('never'))).resolves.toBeNull();
	});

	it('records finished runs on the database clock, once per run, newest first', async () => {
		const job = name('runs');
		const lease = await leases.acquire(job, 'copy-a', 60_000);
		const startedAt = (lease as NonNullable<typeof lease>).acquiredAt;
		const run = { job, holder: 'copy-a', token: 't1', startedAt, outcome: 'done' as const, detail: '$not a path' };
		await runs.record(run);
		await runs.record(run);
		await runs.record({
			...run,
			token: 't2',
			startedAt: new Date(startedAt.getTime() + 5),
			outcome: 'failed',
			detail: 'x'.repeat(2_000),
		});
		const recent = await runs.recent(job, 10);
		expect(recent.map((row) => row.id)).toEqual([`${job}:t2`, `${job}:t1`]);
		expect(recent[1]).toMatchObject({ outcome: 'done', detail: '$not a path', holder: 'copy-a' });
		expect(recent[0]?.detail).toHaveLength(1_000);
		expect(recent[1]?.ms).toBeGreaterThanOrEqual(0);
		expect(recent[1]?.finishedAt.getTime()).toBeGreaterThanOrEqual(startedAt.getTime());
		await JobRunModel.collection.updateOne({ _id: `${job}:t1` } as never, { $unset: { detail: '' } });
		await expect(runs.recent(job, 1).then((rows) => rows.length)).resolves.toBe(1);
		await expect(runs.recent(job, 2).then((rows) => rows[1]?.detail)).resolves.toBe('');
	});

	it('raises versions, reads them in one go, and streams each raise to a watcher', async () => {
		const topic = name('topic');
		await expect(signals.versions([])).resolves.toEqual({});
		await expect(signals.versions([topic])).resolves.toEqual({ [topic]: 0 });
		const seen: [string, number][] = [];
		const onError = vi.fn();
		const watch = signals.watch((changed, version) => {
			if (changed === topic) seen.push([changed, version]);
		}, onError);
		const both = await Promise.all([signals.bump(topic), signals.bump(topic)]);
		expect(both.sort()).toEqual([1, 2]);
		await expect(signals.versions([topic, name('other')])).resolves.toEqual({ [topic]: 2, [name('other')]: 0 });
		// The stream starts following once it is open: raise until the first raise arrives, then each one arrives.
		await vi.waitFor(
			async () => {
				await signals.bump(topic);
				expect(seen.length).toBeGreaterThan(0);
			},
			{ timeout: 10_000, interval: 300 },
		);
		const version = await signals.bump(topic);
		await vi.waitFor(() => expect(seen.at(-1)).toEqual([topic, version]), { timeout: 5_000 });
		await ChangeSignalModel.deleteOne({ _id: topic });
		await vi.waitFor(() => expect(seen.at(-1)).toEqual([topic, 0]), { timeout: 5_000 });
		await watch.close();
		expect(onError).not.toHaveBeenCalled();
	});

	it('retries the first raise of a topic that another copy inserted at the same moment', async () => {
		const topic = name('race');
		const spy = vi.spyOn(ChangeSignalModel, 'findOneAndUpdate').mockImplementationOnce(() => {
			throw Object.assign(new Error('E11000 duplicate key'), { code: 11000 });
		});
		await expect(signals.bump(topic)).resolves.toBe(1);
		expect(spy).toHaveBeenCalledTimes(2);
		spy.mockImplementationOnce(() => {
			throw new Error('down');
		});
		await expect(signals.bump(topic)).rejects.toThrow('down');
		spy.mockRestore();
	});

	it('answers null when another holder took a lease, and passes on any other refusal', async () => {
		const job = name('refusals');
		const take = vi.spyOn(JobLeaseModel, 'findOneAndUpdate').mockImplementationOnce(() => {
			throw new Error('not primary');
		});
		await expect(leases.acquire(job, 'copy-a', 60_000)).rejects.toThrow('not primary');
		take.mockRestore();

		// Two copies make a new job's row at the same moment: the one that lost goes on with the row now there.
		const fresh = name('made-twice');
		const make = vi.spyOn(JobLeaseModel, 'create').mockImplementationOnce(() => {
			throw Object.assign(new Error('E11000 duplicate key'), { code: 11000 });
		});
		await expect(leases.acquire(fresh, 'copy-a', 60_000, { dueOnly: true })).resolves.toBeNull();
		make.mockImplementationOnce(() => {
			throw new Error('disk full');
		});
		await expect(leases.acquire(fresh, 'copy-a', 60_000, { dueOnly: true })).rejects.toThrow('disk full');
		make.mockRestore();
	});

	it('reads a row written before a field existed', async () => {
		const job = name('bare');
		await JobLeaseModel.collection.insertOne({ _id: job, holder: null, token: null, until: new Date(0) } as never);
		await expect(leases.read(job)).resolves.toEqual({
			name: job,
			holder: '',
			token: '',
			acquiredAt: new Date(0),
			until: new Date(0),
			nextRunAt: null,
			mark: null,
		});
	});
});
