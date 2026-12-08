import 'dotenv/config';

import { resolve } from 'node:path';

import { connectMongo, disconnectMongo, MongoSandboxStore } from '@saha-textile/adapters-db-mongo';

import {
	hideSecrets,
	readSnapshotFile,
	SANDBOX_RUNTIME_COLLECTIONS,
	writeSnapshotFile,
} from './sandbox/sandbox-snapshot-file';

/**
 * The API sandbox's data tool (portal brief A5 and C6). It only ever opens a database whose name
 * ends in `_sandbox`: the store refuses any other, before reading or writing a document.
 *
 *   node dist/sandbox-data.js snapshot --output <file.json.gz>
 *       Saves the sandbox database as the demo copy every reset puts back (SANDBOX_SNAPSHOT_FILE).
 *   node dist/sandbox-data.js restore --input <file.json.gz>
 *       Puts a saved copy back (the first fill of a new sandbox; the API resets nightly by itself).
 *   node dist/sandbox-data.js samples --output <file.json> [--per-collection 3]
 *       A few real-looking documents of every collection, secrets hidden, for the database
 *       catalogue's sample rows (C6). Never from the live database: the store refuses it.
 */

function readArgument(name: string): string | undefined {
	const index = process.argv.indexOf(name);
	return index >= 0 ? process.argv[index + 1] : undefined;
}

function required(name: string): string {
	const value = readArgument(name);
	if (!value) throw new Error(`${name} is required.`);
	return resolve(value);
}

async function run(command: string | undefined): Promise<string> {
	const store = new MongoSandboxStore();
	if (command === 'snapshot') {
		const output = required('--output');
		const snapshot = await store.exportCollections({ exclude: SANDBOX_RUNTIME_COLLECTIONS });
		await writeSnapshotFile(output, snapshot);
		const documents = Object.values(snapshot.collections).reduce((sum, rows) => sum + rows.length, 0);
		return `Saved ${documents} documents in ${Object.keys(snapshot.collections).length} collections of ${snapshot.database} to ${output}`;
	}
	if (command === 'restore') {
		const { collections, documents } = await store.restore(await readSnapshotFile(required('--input')));
		return `Put back ${documents} documents in ${collections} collections of ${store.databaseName()}`;
	}
	if (command === 'samples') {
		const output = required('--output');
		const perCollection = Number(readArgument('--per-collection') ?? 3);
		if (!Number.isInteger(perCollection) || perCollection < 1)
			throw new Error('--per-collection must be 1 or more.');
		const snapshot = await store.exportCollections({
			perCollection,
			relaxed: true,
			exclude: SANDBOX_RUNTIME_COLLECTIONS,
		});
		const collections = Object.fromEntries(
			Object.entries(snapshot.collections).map(([name, rows]) => [name, rows.map(hideSecrets)]),
		);
		await writeSnapshotFile(output, { ...snapshot, collections });
		return `Wrote up to ${perCollection} sample documents for each of ${Object.keys(collections).length} collections of ${snapshot.database} to ${output}`;
	}
	throw new Error('Say snapshot, restore or samples.');
}

async function main(): Promise<void> {
	await connectMongo();
	try {
		process.stdout.write(`${await run(process.argv[2])}\n`);
	} finally {
		await disconnectMongo();
	}
}

main().catch((error: unknown) => {
	process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
	process.exitCode = 1;
});
