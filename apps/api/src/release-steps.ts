import 'dotenv/config';

import {
	connectMongo,
	couponCountsStep,
	dataMigrationsStep,
	databaseIndexesStep,
	disconnectMongo,
	giftCardLineKeyStep,
	systemRolesStep,
} from '@saha-textile/adapters-db-mongo';
import { runReleaseSteps, type ReleaseStep, type ReleaseStepEvent } from '@saha-textile/core-domain';

import { releaseIdOf, templateInstallsReleaseStep } from './accounts-templates/template-installs-release';
import { loadConfig } from './config/app-config';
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
 * - `--release <id>` names the release the law rule sets it installs are recorded against (`deploy.sh` passes the
 *   release folder's name; a run without it is `local-<time>`).
 *
 * Exits 1 at the first failed step; the deploy then stops before the switch.
 */
async function main(): Promise<void> {
	const json = process.argv.includes('--json');
	const steps: ReleaseStep[] = [
		systemRolesStep(),
		databaseIndexesStep(),
		dataMigrationsStep(),
		// MC-11 and MC-12 (owner-approved 12 Dec 2026): the one-gift-card-per-order-line key, built once no line holds two
		// (lines that do are listed for a person, never a stop), and coupon use counts set back to their use rows.
		giftCardLineKeyStep(),
		couponCountsStep(),
		// RI (owner-approved 12 Dec 2026): new law rule sets, and newer law versions that change no recorded document.
		templateInstallsReleaseStep(releaseIdOf(process.argv)),
	];
	if (process.argv.includes('--postal-places')) steps.push(postalPlacesReleaseStep(loadConfig().spaces));
	const languages = releaseLanguages();
	if (!process.argv.includes('--without-search')) steps.push(searchIndexStep(releaseSearch(languages)));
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
		// The stored languages (seeded from ACTIVE_LOCALES on a first release) decide the search titles.
		await languages.refresh();
		const { ran, skipped } = await runReleaseSteps(steps, report);
		if (!json)
			process.stdout.write(`Release steps done: ${ran.length} ran, ${skipped.length} had nothing to do.\n`);
	} finally {
		await disconnectMongo();
	}
}

main().catch((error: unknown) => {
	process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
	process.exitCode = 1;
});
