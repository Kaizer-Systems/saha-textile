import { Category } from '@saha-textile/contracts';
import type { TransactionContext } from '@saha-textile/core-domain';
import { describe, expect, it } from 'vitest';

import { buildMongoConfig } from '../src/config';
import { connectMongo, disconnectMongo } from '../src/connection';
import { CategoryModel, ProductModel } from '../src/models/index';
import { MongoCategoryRepository } from '../src/repositories/category.repository';
import { MongoProductRepository } from '../src/repositories/product.repository';
import { MongoTransactionManager, sessionFrom } from '../src/transaction-manager';

/**
 * Transaction proof against a REAL single-node replica set (Chunk C definition of done).
 *
 * A rollback test that runs without a replica set would pass for the wrong reason —
 * standalone MongoDB rejects transactions outright — so these are gated on `RUN_DB_IT=1`
 * exactly like the other integration tests:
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

const fixture = (id: string) => ({
	_id: id,
	type: 'simple' as const,
	sku: `TX-${id}`,
	title: { en: `Transaction fixture ${id}` },
	slug: `transaction-fixture-${id}`,
	categoryIds: ['cat_tx_fixture'],
	basePriceINR: 100,
	status: 'draft' as const,
});

describe.skipIf(!hasMongoEnv())('MongoTransactionManager (integration, rs0)', () => {
	const transactions = new MongoTransactionManager();

	const cleanup = async () => {
		await ProductModel.deleteMany({ categoryIds: 'cat_tx_fixture' }).exec();
	};

	it('commits every write in the unit of work', async () => {
		await connectMongo();
		await cleanup();

		await transactions.withTransaction(async (context) => {
			const session = sessionFrom(context);
			await ProductModel.create([fixture('prod_tx_commit_a')], { session });
			await ProductModel.create([fixture('prod_tx_commit_b')], { session });
		});

		expect(await ProductModel.countDocuments({ categoryIds: 'cat_tx_fixture' }).exec()).toBe(2);
		await cleanup();
	});

	it('rolls back EVERY write when the work throws, not just the failing one', async () => {
		await cleanup();

		await expect(
			transactions.withTransaction(async (context) => {
				const session = sessionFrom(context);
				await ProductModel.create([fixture('prod_tx_rollback_a')], { session });
				// The first write already succeeded inside the transaction — the point of the
				// test is that it disappears too.
				throw new Error('deliberate failure after a successful write');
			}),
		).rejects.toThrow('deliberate failure after a successful write');

		expect(await ProductModel.countDocuments({ categoryIds: 'cat_tx_fixture' }).exec()).toBe(0);
	});

	it('propagates the original error unchanged', async () => {
		class DomainError extends Error {}
		await expect(
			transactions.withTransaction(async () => {
				throw new DomainError('domain rule violated');
			}),
		).rejects.toBeInstanceOf(DomainError);
	});

	it('returns the value the work produced', async () => {
		await expect(transactions.withTransaction(async () => 'result-value')).resolves.toBe('result-value');
	});

	it('joins an outer transaction instead of nesting a second one', async () => {
		await cleanup();

		await transactions.withTransaction(async (outer) => {
			const outerSession = sessionFrom(outer);
			await ProductModel.create([fixture('prod_tx_nested_a')], { session: outerSession });

			await transactions.withTransaction(async (inner) => {
				// Same session object → one transaction, not two.
				expect(sessionFrom(inner)).toBe(outerSession);
				await ProductModel.create([fixture('prod_tx_nested_b')], { session: sessionFrom(inner) });
			});
		});

		expect(await ProductModel.countDocuments({ categoryIds: 'cat_tx_fixture' }).exec()).toBe(2);
		await cleanup();
	});

	it('stands by itself when asked to, whatever becomes of the outer one', async () => {
		await cleanup();
		const add = (id: string, context: TransactionContext) =>
			ProductModel.create([fixture(id)], { session: sessionFrom(context) });
		const standing = async () =>
			(await ProductModel.find({ categoryIds: 'cat_tx_fixture' }).lean().exec()).map(({ _id }) => _id);

		await expect(
			transactions.withTransaction(async (outer) => {
				await add('prod_tx_outer', outer);
				await transactions.withTransaction(
					async (own) => {
						expect(sessionFrom(own)).not.toBe(sessionFrom(outer));
						// Whatever is saved in it without a context is its own too, not the outer one's.
						expect(sessionFrom()).toBe(sessionFrom(own));
						await add('prod_tx_apart', own);
					},
					{ apart: true },
				);
				// Saved already, and the outer one goes on with its own.
				expect(await standing()).toEqual(['prod_tx_apart']);
				expect(sessionFrom()).toBe(sessionFrom(outer));
				throw new Error('the outer one is refused');
			}),
		).rejects.toThrow('the outer one is refused');
		expect(await standing()).toEqual(['prod_tx_apart']);

		// Undone by itself, it takes nothing of the outer one with it; with none running it is one like any other.
		const refused = (id: string) =>
			transactions.withTransaction(
				async (own) => {
					await add(id, own);
					throw new Error('refused by itself');
				},
				{ apart: true },
			);
		await transactions.withTransaction(async (outer) => {
			await add('prod_tx_outer', outer);
			await expect(refused('prod_tx_refused')).rejects.toThrow('refused by itself');
		});
		await expect(refused('prod_tx_alone')).rejects.toThrow('refused by itself');
		expect((await standing()).sort()).toEqual(['prod_tx_apart', 'prod_tx_outer']);
		await cleanup();
	});

	it('undoes a deleted product, a saved category and a deleted one with a step that fails, and keeps all when it does not', async () => {
		await cleanup();
		const ours = { _id: { $in: ['cat_tx_fixture', 'cat_tx_gone'] } };
		await CategoryModel.deleteMany(ours).exec();
		await ProductModel.create([fixture('prod_tx_delete')]);
		const products = new MongoProductRepository();
		const categories = new MongoCategoryRepository();
		const category = Category.parse({ id: 'cat_tx_fixture', name: { en: 'Fixture' }, slug: 'tx-fixture' });
		await categories.save({ ...category, id: 'cat_tx_gone', slug: 'tx-gone' });
		const step = async () => {
			await products.deleteById('prod_tx_delete');
			await categories.save(category);
			await categories.deleteById('cat_tx_gone');
		};

		await expect(
			transactions.withTransaction(async () => {
				await step();
				throw new Error('the step fails after all three');
			}),
		).rejects.toThrow('the step fails after all three');
		expect(await products.findById('prod_tx_delete', 'admin')).not.toBeNull();
		expect(await categories.findById(category.id)).toBeNull();
		expect(await categories.findById('cat_tx_gone')).not.toBeNull();

		await transactions.withTransaction(step);
		expect(await products.findById('prod_tx_delete', 'admin')).toBeNull();
		expect(await categories.findById(category.id)).toMatchObject({ slug: 'tx-fixture' });
		expect(await categories.findById('cat_tx_gone')).toBeNull();
		await CategoryModel.deleteMany(ours).exec();
	});

	it('rolls back the outer AND inner writes when a joined inner transaction fails', async () => {
		await cleanup();

		await expect(
			transactions.withTransaction(async (outer) => {
				await ProductModel.create([fixture('prod_tx_join_a')], { session: sessionFrom(outer) });
				await transactions.withTransaction(async (inner) => {
					await ProductModel.create([fixture('prod_tx_join_b')], { session: sessionFrom(inner) });
					throw new Error('inner failure');
				});
			}),
		).rejects.toThrow('inner failure');

		expect(await ProductModel.countDocuments({ categoryIds: 'cat_tx_fixture' }).exec()).toBe(0);
		await disconnectMongo();
	});
});
