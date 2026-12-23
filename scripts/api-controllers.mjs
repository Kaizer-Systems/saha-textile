/**
 * Where the API declares its HTTP routes, read one way by every script that looks at them:
 * `check-route-authorization.mjs`, `check-route-contracts.mjs` and the developer portal's route inventory
 * (`portal/route-inventory.mjs`).
 *
 * A controller is any class under `@Controller(…)` in `apps/api/src`. Most live in `*.controller.ts` files, but
 * not all: `ledger/year-close.ts`, `payroll/increments.ts` and about twenty others declare their own beside the
 * service they call, so the files are found by what they declare, not by their names.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

/** The API's source folder, relative to the repository root. */
export const CONTROLLER_ROOT = 'apps/api/src';

const TEST_FILE = /\.(test|spec)\.ts$/;

/**
 * The source with its comments turned into spaces. Line breaks stay, so every position and blank line is where it
 * was. Load-bearing rather than tidy: a comment explaining why a route is NOT `@RequireRoles` contains that
 * decorator's text (`orders.controller.ts` has one), and reading it would report the defect it documents.
 */
export function blankComments(source) {
	const blank = (comment) => comment.replace(/[^\n]/g, ' ');
	return source.replace(/\/\*[\s\S]*?\*\//g, blank).replace(/^[ \t]*\/\/.*$/gm, blank);
}

/**
 * Every TypeScript file under `directory` that declares a controller, tests left out. The order is fixed (names
 * compared character by character, a folder's files where the folder sorts) so every machine lists them alike.
 */
export function controllerFiles(directory) {
	const found = [];
	// `sort()` with no comparer orders the names by their UTF-16 code units, the same on every machine.
	for (const name of readdirSync(directory).sort()) {
		const path = join(directory, name);
		if (statSync(path).isDirectory()) found.push(...controllerFiles(path));
		else if (
			name.endsWith('.ts') &&
			!TEST_FILE.test(name) &&
			blankComments(readFileSync(path, 'utf8')).includes('@Controller(')
		)
			found.push(path);
	}
	return found;
}
