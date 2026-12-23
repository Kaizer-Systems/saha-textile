#!/usr/bin/env node
/**
 * `pnpm portal:answers [seed <answers.json>]` on the Mac. Plain Node, no shell: it builds the answers program when a
 * source changed since the last build (TypeScript's incremental build), then hands over to dist/mac.js, which writes
 * the questions file into the data folder and starts the program, or loads the owner's answers (see src/mac.ts).
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const built = join(here, 'tsconfig.tsbuildinfo');
const sources = readdirSync(join(here, 'src'), { recursive: true })
	.map(String)
	.filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts'))
	.map((file) => join(here, 'src', file));
const newest = Math.max(...[...sources, join(here, 'tsconfig.json')].map((file) => statSync(file).mtimeMs));

if (!existsSync(join(here, 'dist', 'mac.js')) || !existsSync(built) || statSync(built).mtimeMs < newest) {
	const tsc = createRequire(join(here, 'package.json')).resolve('typescript/bin/tsc');
	const made = spawnSync(process.execPath, [tsc, '-p', join(here, 'tsconfig.json')], { stdio: 'inherit' });
	if (made.status !== 0) process.exit(made.status ?? 1);
}

const { macMain } = await import(pathToFileURL(join(here, 'dist', 'mac.js')).href);
process.exitCode = await macMain(process.argv.slice(2));
