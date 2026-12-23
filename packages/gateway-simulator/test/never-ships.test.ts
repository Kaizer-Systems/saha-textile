import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

const ROOT = join(import.meta.dirname, '../../..');

/** Every workspace's package.json but this one. */
function workspaces(): { name: string; manifest: Record<string, Record<string, string> | undefined> }[] {
	return ['apps', 'packages'].flatMap((folder) =>
		readdirSync(join(ROOT, folder), { withFileTypes: true })
			.filter((entry) => entry.isDirectory() && entry.name !== 'gateway-simulator')
			.flatMap((entry) => {
				try {
					const text = readFileSync(join(ROOT, folder, entry.name, 'package.json'), 'utf8');
					return [
						{
							name: `${folder}/${entry.name}`,
							manifest: JSON.parse(text) as Record<string, Record<string, string>>,
						},
					];
				} catch {
					return [];
				}
			}),
	);
}

describe('the simulator never ships (owner, 6 Dec: "a separate entity, not mixed with any of the code within the app")', () => {
	it('is a dependency of no app or package, so no image or production install can hold it', () => {
		const users = workspaces().filter(({ manifest }) =>
			['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'].some(
				(field) => manifest[field]?.['@saha-textile/gateway-simulator'] !== undefined,
			),
		);
		expect(workspaces().length).toBeGreaterThan(10);
		expect(users.map(({ name }) => name)).toEqual([]);
	});

	it('is private, with nothing to build or publish', () => {
		const own = JSON.parse(readFileSync(join(ROOT, 'packages/gateway-simulator/package.json'), 'utf8')) as Record<
			string,
			unknown
		>;
		expect(own).toMatchObject({ private: true });
		expect(own['scripts']).not.toHaveProperty('build');
	});

	it('is named by no Dockerfile, compose file or deploy script, so no image starts with its redirect', () => {
		const files = tracked('docker');
		expect(files.some((file) => /Dockerfile$/.test(file))).toBe(true);
		expect(files.filter((file) => mentionsSimulator(read(file)))).toEqual([]);
	});

	it('is in no part of what the API image is built from, nor in its build output', () => {
		const sources = apiImageSources();
		expect(sources).toContain('apps/api/package.json');
		expect(sources.some((file) => file.startsWith('packages/adapters-payments/src/'))).toBe(true);
		expect(sources.filter((file) => mentionsSimulator(read(file)))).toEqual([]);
		// The API's production start is `node dist/main.js`, with no preload.
		const api = JSON.parse(read('apps/api/package.json')) as { scripts: Record<string, string> };
		expect(api.scripts['start']).toBe('node dist/main.js');
		// A local build of the API, when there is one (CI's test job builds packages only).
		const built = builtApi();
		expect(built.filter((file) => mentionsSimulator(readFileSync(file, 'utf8')))).toEqual([]);
		// Thousands of files are read: time enough on a busy machine.
	}, 60_000);
});

/** The simulator by any name a file would use to load it: the package, its folder, or its preload. */
const mentionsSimulator = (text: string): boolean => /gateway-simulator|preload\.ts\?to=/.test(text);

const read = (file: string): string => readFileSync(join(ROOT, file), 'utf8');

/** The files under `folder` git knows or would add (ignored ones left out), as they are on disk now. */
const tracked = (folder: string): string[] =>
	execFileSync('git', ['ls-files', '-co', '--exclude-standard', folder], { cwd: ROOT, encoding: 'utf8' })
		.split('\n')
		.filter((file) => file !== '' && existsSync(join(ROOT, file)));

/**
 * What `pnpm --filter @saha-textile/api deploy --prod` puts in the API image: the API's own files and, through its
 * production `workspace:` dependencies (and theirs), every workspace package it uses. Tests and test folders left out.
 */
function apiImageSources(): string[] {
	const seen = new Set<string>();
	const visit = (folder: string) => {
		if (seen.has(folder)) return;
		seen.add(folder);
		const manifest = JSON.parse(read(`${folder}/package.json`)) as { dependencies?: Record<string, string> };
		for (const [name, version] of Object.entries(manifest.dependencies ?? {}))
			if (version.startsWith('workspace:')) visit(`packages/${name.replace('@saha-textile/', '')}`);
	};
	visit('apps/api');
	return [...seen].flatMap((folder) =>
		tracked(folder).filter(
			(file) => !/\.(test|spec)\.[cm]?[jt]s$/.test(file) && !file.includes('/test/') && !file.includes('/e2e/'),
		),
	);
}

/** The JavaScript files of a local API build (`apps/api/dist`), if one exists. */
function builtApi(): string[] {
	const dist = join(ROOT, 'apps/api/dist');
	if (!existsSync(dist)) return [];
	return (readdirSync(dist, { recursive: true }) as string[])
		.filter((file) => file.endsWith('.js'))
		.map((file) => join(dist, file));
}
