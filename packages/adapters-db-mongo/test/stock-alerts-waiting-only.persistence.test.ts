import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import { keepOnlyWaitingStockAlerts } from '../src/migrations/stock-alerts-waiting-only';
import { SentStockAlertModel, StockAlertModel } from '../src/models/index';
import { MongoStockAlertRepository } from '../src/repositories/stock-alert.repository';
import { hasMongoEnv, insertRaw, runPrefix } from './mongo-test-env';

const P = runPrefix('alerts_waiting');
const asked = new Date('2026-11-01T00:00:00.000Z');
const told = new Date('2026-11-05T00:00:00.000Z');

/** A request as the old code stored it: `notifiedAt` empty while waiting, set once emailed (`undefined`: no key). */
const request = (id: string, over: Record<string, unknown> = {}) =>
	insertRaw(
		StockAlertModel,
		Object.fromEntries(
			Object.entries({
				_id: `${P}${id}`,
				customerId: `${P}c1`,
				productId: `${P}p`,
				variantId: `${P}${id}`,
				createdAt: asked,
				notifiedAt: null,
				lastError: null,
				...over,
			}).filter(([, value]) => value !== undefined),
		),
	);
const waitingRow = (id: string) => StockAlertModel.collection.findOne({ _id: `${P}${id}` } as never);
const sentRow = (id: string) => SentStockAlertModel.collection.findOne({ _id: `${P}${id}` } as never);

describe('migration 0032: what it says it did', () => {
	it('counts one request, and several', async () => {
		const merge = vi.spyOn(StockAlertModel, 'aggregate').mockReturnValue({ exec: async () => [] } as never);
		const remove = vi
			.spyOn(StockAlertModel.collection, 'deleteMany')
			.mockResolvedValue({ deletedCount: 1 } as never);
		const tidy = vi
			.spyOn(StockAlertModel.collection, 'updateMany')
			.mockResolvedValue({ modifiedCount: 2 } as never);
		expect(await keepOnlyWaitingStockAlerts()).toBe(
			'1 back-in-stock request already emailed moved to the sent list, 2 back-in-stock requests still waiting tidied',
		);
		for (const spy of [merge, remove, tidy]) spy.mockRestore();
	});
});

/**
 * Migration 0032 against the replica set: requests already emailed move to the sent list (product, variant and dates,
 * not the customer) and leave the waiting list, so their customers can ask again; waiting ones lose the empty
 * `notifiedAt` and keep the rest; a second run, or one after a run stopped between the copy and the removal, changes
 * nothing more. Only this suite's rows are read, and they are removed afterwards.
 */
describe.runIf(hasMongoEnv())('migration 0032: only waiting back-in-stock requests stay (rs0)', () => {
	beforeAll(async () => {
		await connectMongo();
		await Promise.all([StockAlertModel.syncIndexes(), SentStockAlertModel.syncIndexes()]);
	});

	afterAll(async () => {
		await StockAlertModel.collection.deleteMany({ customerId: { $regex: `^${P}` } } as never);
		await SentStockAlertModel.collection.deleteMany({ productId: { $regex: `^${P}` } } as never);
		await disconnectMongo();
	});

	it('moves the requests already emailed and lets their customers ask again', async () => {
		await request('told', { notifiedAt: told });
		await request('held', { lastError: 'no email address' });
		await request('fresh', { customerId: `${P}c2`, notifiedAt: undefined });

		expect(await keepOnlyWaitingStockAlerts()).toMatch(
			/^[1-9]\d* back-in-stock requests? already emailed moved to the sent list, \d+ back-in-stock requests? still waiting tidied$/,
		);
		expect(await waitingRow('told')).toBeNull();
		expect(await sentRow('told')).toEqual({
			_id: `${P}told`,
			productId: `${P}p`,
			variantId: `${P}told`,
			askedAt: asked,
			sentAt: told,
		});
		expect(await waitingRow('held')).toEqual({
			_id: `${P}held`,
			customerId: `${P}c1`,
			productId: `${P}p`,
			variantId: `${P}held`,
			createdAt: asked,
			lastError: 'no email address',
		});
		expect(await waitingRow('fresh')).toMatchObject({ customerId: `${P}c2`, lastError: null });
		expect(await sentRow('held')).toBeNull();

		// The customer told before taps again: a new waiting request, with a new id and so a new email key.
		await new MongoStockAlertRepository().save({
			customerId: `${P}c1`,
			productId: `${P}p`,
			variantId: `${P}told`,
			now: '2026-12-23T00:00:00.000Z',
		});
		const again = await StockAlertModel.collection.findOne({
			customerId: `${P}c1`,
			variantId: `${P}told`,
		} as never);
		expect(again?._id).toMatch(/^ntf_/);
	});

	it('finishes a run stopped between the copy and the removal, keeping the copy as it was', async () => {
		// The copy was made by the stopped run; the request is still in the waiting list.
		await request('half', { notifiedAt: new Date('2026-11-09T00:00:00.000Z') });
		await insertRaw(SentStockAlertModel, {
			_id: `${P}half`,
			productId: `${P}p`,
			variantId: `${P}half`,
			askedAt: asked,
			sentAt: told,
		});

		await keepOnlyWaitingStockAlerts();
		await keepOnlyWaitingStockAlerts();
		expect(await waitingRow('half')).toBeNull();
		expect(await sentRow('half')).toMatchObject({ sentAt: told });
		expect(await SentStockAlertModel.collection.countDocuments({ _id: `${P}half` } as never)).toBe(1);
		expect(await waitingRow('held')).toMatchObject({ lastError: 'no email address' });
	});
});
