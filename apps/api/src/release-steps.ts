import 'dotenv/config';

import {
	connectMongo,
	couponCountsStep,
	dataMigrationsStep,
	databaseIndexesStep,
	disconnectMongo,
	giftCardLineKeyStep,
	invoicedLineKeyStep,
	openingStockDayStep,
	orderToInvoiceCheckStep,
	refundMoneyCheckStep,
	MongoChangeSignalRepository,
	MongoJobLeaseRepository,
	systemRolesStep,
} from '@saha-textile/adapters-db-mongo';
import { runReleaseSteps, type ReleaseStep, type ReleaseStepEvent } from '@saha-textile/core-domain';

import { releaseIdOf, templateInstallsReleaseStep } from './accounts-templates/template-installs-release';
import { loadConfig } from './config/app-config';
import { clusterHolder } from './infra/cluster/cluster-config';
import { RELEASE_TOPIC, type ReleaseGuard, withReleaseLease } from './infra/cluster/release-lease';
import { postalPlacesReleaseStep } from './insights/postal-places-release';
import { releaseLanguages, releaseSearch, searchIndexStep } from './search/search-release';

const MARK: Record<ReleaseStepEvent['phase'], string> = {
	start: '…',
	skip: '–',
	run: '▶',
	check: '?',
	done: '✓',
	fail: '✗',
};

/**
 * Every refresh a release needs, in order, before the apps switch:
 * `node dist/release-steps.js` (deploy), `pnpm local:refresh` (this Mac), and the Docker stack.
 *
 * - `--json` prints one JSON event per line, for the Release Console.
 * - `--without-search` leaves the search step out, for a Mac with no search engine running.
 * - `--postal-places` adds the order globe's postal places, loaded once per map version from the
 *   environment's bucket (`deploy.sh` passes it; local runs and test stacks leave it out).
 * - `--opening-stock-day` moves opening stock keyed before loads had a day of their own to the day before the books
 *   start; without it that step only says what it would do. Only a person gives it, once, after a backup.
 * - `--release <id>` names the release the law rule sets it installs are recorded against (`deploy.sh` passes the
 *   release folder's name; a run without it is `local-<time>`).
 *
 * Two runners never work on one database at once (S-07): the run holds the `release` lease from before its first step
 * to after its last, each step first checks the lease is still its own, and each data migration is claimed with the
 * lease's token before it runs. A second runner meanwhile stops at once, saying who holds the lease. After a
 * successful run the `release` change topic is raised, so start-up tasks marked `lease` run once for the new release.
 *
 * Exits 1 at the first failed step; the deploy then stops before the switch.
 */
function releaseSteps(guard: ReleaseGuard): ReleaseStep[] {
	return [
		systemRolesStep(),
		databaseIndexesStep(),
		dataMigrationsStep(undefined, undefined, () => ({ holder: guard.holder, token: guard.token })),
		// MC-11 and MC-12 (owner-approved 12 Dec 2026): the one-gift-card-per-order-line key, built once no line holds two
		// (lines that do are listed for a person, never a stop), and coupon use counts set back to their use rows.
		giftCardLineKeyStep(),
		couponCountsStep(),
		// Audit verdict, 23 Dec 2026 (A-38, A-76, RR-01): orders whose refunds do not tie with their payments are listed
		// for the accountant at every release; nothing is changed and the release never stops for them.
		refundMoneyCheckStep(),
		// Audit verdict, 23 Dec 2026 (OS-05, OS-26): the one-tax-invoice-per-order-line key, built once no line is on two
		// (lines that are get listed for the accountant, never a stop), and the orders under way that have no place to go
		// from or still go the way they did before stock-out notes, listed at every release.
		invoicedLineKeyStep(),
		orderToInvoiceCheckStep(),
		// Owner, 26 Dec 2026: opening stock stands on the day before the books start. It only says so until a person asks.
		openingStockDayStep({ move: process.argv.includes('--opening-stock-day') }),
		// RI (owner-approved 12 Dec 2026): new law rule sets, and newer law versions that change no recorded document.
		templateInstallsReleaseStep(releaseIdOf(process.argv)),
	];
}

async function main(): Promise<void> {
	const json = process.argv.includes('--json');
	const languages = releaseLanguages();
	const report = (event: ReleaseStepEvent) =>
		// A person reading the deploy needs no "starting" line; the console does.
		(json || event.phase !== 'start') &&
		process.stdout.write(
			json
				? `${JSON.stringify({ type: 'release-step', ...event })}\n`
				: `${MARK[event.phase]} ${event.label}: ${event.detail}${event.ms === undefined ? '' : ` (${event.ms} ms)`}\n`,
		);
	await connectMongo();
	try {
		await withReleaseLease(new MongoJobLeaseRepository(), clusterHolder('release-steps'), async (guard) => {
			const steps = releaseSteps(guard);
			if (process.argv.includes('--postal-places')) steps.push(postalPlacesReleaseStep(loadConfig().spaces));
			if (!process.argv.includes('--without-search')) steps.push(searchIndexStep(releaseSearch(languages)));
			// The stored languages (seeded from ACTIVE_LOCALES on a first release) decide the search titles.
			await languages.refresh();
			const { ran, skipped } = await runReleaseSteps(steps, report, Date.now, {
				beforeStep: () => guard.assertHeld(),
			});
			await new MongoChangeSignalRepository().bump(RELEASE_TOPIC);
			if (!json)
				process.stdout.write(`Release steps done: ${ran.length} ran, ${skipped.length} had nothing to do.\n`);
		});
	} finally {
		await disconnectMongo();
	}
}

main().catch((error: unknown) => {
	process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
	process.exitCode = 1;
});
