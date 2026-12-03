import 'dotenv/config';

import { resolve } from 'node:path';

import {
	buildMongoConfig,
	InventoryCostLayerModel,
	InventoryLedgerModel,
	MongoPostalPlaceRepository,
	MongoSandboxStore,
	ProductModel,
	ProductVariantModel,
} from '@saha-textile/adapters-db-mongo';

import { createApp } from './bootstrap';
import { loadConfig } from './config/app-config';
import { gzipLines, loadPostalPlaces } from './insights/postal-places-load';
import { DEMO_ORDERS_DEFAULT_COUNT, DEMO_ORDERS_DEFAULT_SEED } from './sandbox/demo-orders-plan';
import { runDemoOrders } from './sandbox/demo-orders-tool';
import { typedStockOn, type TypedStockModels } from './sandbox/demo-typed-stock';
import { installReplayClock } from './sandbox/replay-clock';
import { SANDBOX_RUNTIME_COLLECTIONS, writeSnapshotFile } from './sandbox/sandbox-snapshot-file';

/**
 * The sandbox's demo orders (portal brief 16.5). Run on a developer machine with the sandbox's settings
 * (SANDBOX_MODE=true and a database whose name ends in _sandbox), after the seed steps in docs/api/sandbox.md:
 *
 *   pnpm --filter @saha-textile/api sandbox:demo-orders -- \
 *       [--orders 600] [--seed 20251001] [--postal-places <postal-places.ndjson.gz>] [--snapshot <demo.json.gz>]
 *
 * It sets the demo shop up through Settings' own routes where something is missing (the demo catalogue's stock as
 * opening stock on 1 April 2025 among them), places the orders through the
 * admin's checkout and order routes at their planned moments, loads the order globe's postal places, rebuilds the
 * Insights summaries and, with --snapshot, saves the demo copy the nightly reset puts back.
 */
const flag = (name: string): string | undefined => {
	const at = process.argv.indexOf(name);
	return at >= 0 ? process.argv[at + 1] : undefined;
};

/**
 * Installed once everything has loaded: Mongoose keeps its own copy of the real clock for its connection checks, which
 * must stay real, while the routes' records read the replayed one.
 */
const replayClock = installReplayClock();

async function main(): Promise<void> {
	const postalPlaces = flag('--postal-places');
	const snapshot = flag('--snapshot');
	const result = await runDemoOrders(
		{
			orders: Number(flag('--orders') ?? DEMO_ORDERS_DEFAULT_COUNT),
			seed: Number(flag('--seed') ?? DEMO_ORDERS_DEFAULT_SEED),
			postalPlaces: postalPlaces ? resolve(postalPlaces) : null,
			snapshot: snapshot ? resolve(snapshot) : null,
			today: new Date(),
		},
		{
			config: loadConfig(),
			databaseName: buildMongoConfig(process.env).dbName,
			clock: replayClock,
			typedStock: typedStockOn({
				variants: ProductVariantModel,
				products: ProductModel,
				ledger: InventoryLedgerModel,
				layers: InventoryCostLayerModel,
			} as unknown as TypedStockModels),
			createApp,
			loadPostalPlaces: async (file, countries) => {
				const done = await loadPostalPlaces(gzipLines(file), new MongoPostalPlaceRepository(), {
					only: new Set(countries),
					say: () => undefined,
				});
				return `Loaded ${done.places} postal places in ${done.countries} countries.`;
			},
			writeSnapshot: async (file) => {
				const copy = await new MongoSandboxStore().exportCollections({ exclude: SANDBOX_RUNTIME_COLLECTIONS });
				await writeSnapshotFile(file, copy);
				const documents = Object.values(copy.collections).reduce((sum, rows) => sum + rows.length, 0);
				return `Saved ${documents} documents of ${copy.database} to ${file}`;
			},
			say: (line) => process.stdout.write(`${line}\n`),
		},
	);
	if (result.failures.length) process.exitCode = 2;
}

main()
	.catch((error: unknown) => {
		process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
		process.exitCode = 1;
	})
	.finally(() => replayClock.restore());
