import { readdirSync, readFileSync } from 'node:fs';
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
});
