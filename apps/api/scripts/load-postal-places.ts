import 'dotenv/config';

import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

import { MongoPostalPlaceRepository, connectMongo, disconnectMongo } from '@saha-textile/adapters-db-mongo';

import { gzipLines, loadPostalPlaces } from '../src/insights/postal-places-load';

/**
 * Loads the order globe's postal-places reference into the database the API's settings name.
 *
 *   pnpm --filter @saha-textile/api postal-places:load                       the map build's file
 *   pnpm --filter @saha-textile/api postal-places:load -- --file <path>      another copy of it
 *   pnpm --filter @saha-textile/api postal-places:load -- --countries IN,GB  only those countries
 *
 * The file comes from scripts/geo/build-order-atlas.mjs (`.geo-atlas/out/postal-places.ndjson.gz`; Spaces
 * keeps each version's copy under maps/order-atlas/<version>/). Safe to repeat: each country's places are
 * replaced. Then rebuild the daily summaries once (Settings › Insights › Rebuild) so orders already in them
 * are placed too.
 */
const args = process.argv.slice(2);
const flag = (name: string) => {
	const at = args.indexOf(name);
	return at >= 0 ? args[at + 1] : undefined;
};
const file = resolve(flag('--file') ?? resolve(__dirname, '../../../.geo-atlas/out/postal-places.ndjson.gz'));
const only = flag('--countries');

async function main(): Promise<void> {
	if (!existsSync(file))
		throw new Error(`No ${file}: run node scripts/geo/build-order-atlas.mjs first, or pass --file`);
	await connectMongo();
	try {
		const done = await loadPostalPlaces(gzipLines(file), new MongoPostalPlaceRepository(), {
			only: only ? new Set(only.toUpperCase().split(',')) : null,
			say: (text) => process.stdout.write(`${text}\n`),
		});
		process.stdout.write(
			`Loaded ${done.places} places in ${done.countries} countries (${done.skipped} lines skipped)\n`,
		);
	} finally {
		await disconnectMongo();
	}
}

main().catch((error: unknown) => {
	process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
	process.exitCode = 1;
});
