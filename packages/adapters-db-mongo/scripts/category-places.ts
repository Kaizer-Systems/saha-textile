/**
 * Puts right where the categories under a moved one stand (release step 0149), or only says what it would do.
 *
 * Usage:
 *   pnpm --filter @saha-textile/adapters-db-mongo category:places -- --dry-run
 *   pnpm --filter @saha-textile/adapters-db-mongo category:places
 */
import { connectMongo, disconnectMongo } from '../src/connection';
import { putCategoryPlacesRight } from '../src/migrations/category-places';

async function main(): Promise<void> {
	await connectMongo();
	try {
		console.log(
			`[category-places] ${await putCategoryPlacesRight({ dryRun: process.argv.includes('--dry-run') })}`,
		);
	} finally {
		await disconnectMongo();
	}
}

main().catch((error: unknown) => {
	console.error('[category-places] failed:', error);
	process.exitCode = 1;
});
