import { randomUUID } from 'node:crypto';

import { OLD_ADDRESSES_TURN } from '@saha-textile/core-domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildMongoConfig } from '../src/config';
import { connectMongo, disconnectMongo } from '../src/connection';
import { CashTurnModel } from '../src/models/cash.model';
import { SeoRedirectModel } from '../src/models/index';
import { MongoSeoRedirectRepository } from '../src/repositories/seo-redirect.repository';
import { MongoTransactionManager } from '../src/transaction-manager';

/**
 * Redirect rows against the replica set: the unique source path, a collapsed
 * chain, and a rejected loop. A fake cannot prove the index.
 *
 *   RUN_DB_IT=1 pnpm --filter @saha-textile/adapters-db-mongo test
 */
function hasMongoEnv(): boolean {
	if (process.env.RUN_DB_IT !== '1') return false;
	try {
		buildMongoConfig();
		return true;
	} catch {
		return false;
	}
}

describe.runIf(hasMongoEnv())('seo redirect persistence (rs0)', () => {
	const repo = new MongoSeoRedirectRepository();
	const stamp = randomUUID();
	const path = (name: string) => `/e2e-redirect/${stamp}/${name}`;

	beforeAll(async () => {
		await connectMongo();
		await SeoRedirectModel.syncIndexes();
	});

	afterAll(async () => {
		await SeoRedirectModel.deleteMany({ sourcePath: new RegExp(stamp) }).exec();
		await disconnectMongo();
	});

	it('refuses a second row with the same source path', async () => {
		const sourcePath = path('dup');
		await SeoRedirectModel.create({ _id: randomUUID(), sourcePath, statusCode: 410, reason: 'manual' });
		await expect(
			SeoRedirectModel.create({ _id: randomUUID(), sourcePath, statusCode: 410, reason: 'manual' }),
		).rejects.toThrow();
	});

	it('stores a chain as one hop', async () => {
		await repo.save({
			id: randomUUID(),
			sourcePath: path('b'),
			statusCode: 301,
			targetPath: path('c'),
			reason: 'slug_change',
		});
		const saved = await repo.save({
			id: randomUUID(),
			sourcePath: path('a'),
			statusCode: 301,
			targetPath: path('b'),
			reason: 'slug_change',
		});
		expect(saved.targetPath).toBe(path('c'));
		expect((await repo.findBySource(path('a')))?.targetPath).toBe(path('c'));
	});

	it('rejects a loop and leaves the collection unchanged', async () => {
		const before = await repo.findBySource(path('a'));
		await expect(
			repo.save({
				id: randomUUID(),
				sourcePath: path('c'),
				statusCode: 301,
				targetPath: path('a'),
				reason: 'slug_change',
			}),
		).rejects.toThrow('redirect loop');
		expect(await repo.findBySource(path('c'))).toBeNull();
		expect(await repo.findBySource(path('a'))).toEqual(before);
	});

	it('reads a 410 back with no target', async () => {
		const saved = await repo.save({
			id: randomUUID(),
			sourcePath: path('gone'),
			statusCode: 410,
			reason: 'product_archived',
		});
		expect(saved.statusCode).toBe(410);
		expect(saved.targetPath).toBeUndefined();
		const loaded = await repo.findBySource(path('gone'));
		expect(loaded?.statusCode).toBe(410);
		expect(loaded?.targetPath).toBeUndefined();
	});

	it('forgets where a row led once it is a 410', async () => {
		const row = { id: randomUUID(), sourcePath: path('left'), reason: 'product_archived' as const };
		await repo.save({ ...row, statusCode: 301, targetPath: path('kept') });
		expect((await repo.findBySource(path('left')))?.targetPath).toBe(path('kept'));
		expect((await repo.save({ ...row, statusCode: 410 })).targetPath).toBeUndefined();
		expect(await repo.findBySource(path('left'))).toMatchObject({ statusCode: 410, targetPath: undefined });
	});

	it('takes the turn of the old addresses once for each row a step saves or removes, and none outside a step', async () => {
		const turns = async () =>
			Number((await CashTurnModel.findById(OLD_ADDRESSES_TURN).lean<{ turns: number }>().exec())?.turns ?? 0);
		const row = {
			id: randomUUID(),
			sourcePath: path('moved'),
			statusCode: 410 as const,
			reason: 'manual' as const,
		};
		const before = await turns();
		await repo.save(row);
		expect(await turns()).toBe(before);
		await new MongoTransactionManager().withTransaction(async (context) => {
			await repo.save({ ...row, id: randomUUID(), sourcePath: path('moved-too') }, context);
			await repo.remove(row.sourcePath, context);
		});
		expect(await turns()).toBe(before + 2);
		expect(await repo.findBySource(row.sourcePath)).toBeNull();
		expect((await repo.list()).map((one) => one.sourcePath)).toContain(path('moved-too'));
	});
});
