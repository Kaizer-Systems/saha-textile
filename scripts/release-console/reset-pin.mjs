/**
 * `pnpm console:reset-pin [login ID or email]` — a forgotten Release Console PIN when nobody else can reset it: makes a
 * one-time code in the console's container on this computer, to open at /join and choose a new PIN. Another account
 * can do the same from Console settings › Accounts. On the console's own server, run the `docker exec` line there.
 */
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export const CONTAINER = 'saha-textile-release-console';

/** The command that makes the code, inside the console's container. */
export const resetCommand = (who) => ['exec', CONTAINER, 'node', 'dist/reset-pin.js', ...(who ? [who] : [])];

/** Runs it; answers the exit code. */
export function resetPin(argv, { run = spawnSync, say = (l) => console.error(l) } = {}) {
	const done = run('docker', resetCommand(argv[0]), { stdio: 'inherit' });
	if (done.status === 0) return 0;
	say(`The console's container did not answer (${CONTAINER}). Start it first: pnpm console:up`);
	return 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
	process.exitCode = resetPin(process.argv.slice(2));
