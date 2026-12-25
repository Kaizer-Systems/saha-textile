/**
 * Builds the portal's sign-in and questionnaire program on the Mac when a source changed since the last build
 * (TypeScript's incremental build), for mac.mjs, logins.mjs and the Mac's portal server. Plain Node, no shell.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

/** Builds it if needed, then loads one of its files (`mac.js`). Exits when the build fails. */
export async function builtModule(name) {
	const built = join(here, 'tsconfig.tsbuildinfo');
	const sources = readdirSync(join(here, 'src'), { recursive: true })
		.map(String)
		.filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts'))
		.map((file) => join(here, 'src', file));
	const newest = Math.max(...[...sources, join(here, 'tsconfig.json')].map((file) => statSync(file).mtimeMs));
	const output = join(here, 'dist', name);
	if (!existsSync(output) || !existsSync(built) || statSync(built).mtimeMs < newest) {
		const tsc = createRequire(join(here, 'package.json')).resolve('typescript/bin/tsc');
		const made = spawnSync(process.execPath, [tsc, '-p', join(here, 'tsconfig.json')], { stdio: 'inherit' });
		if (made.status !== 0) process.exit(made.status ?? 1);
	}
	return import(pathToFileURL(output).href);
}
