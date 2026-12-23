import { execFileSync } from 'node:child_process';
import {
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readlinkSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

import { afterAll, describe, expect, it, vi } from 'vitest';

import {
	BEFORE_FIRST_RELEASE,
	compareFields,
	comparisonPoint,
	fieldChanges,
	type FieldsAt,
	type Git,
	gitIn,
	linkPackages,
	newestReleaseTag,
	pointAtSource,
	readFieldsAt,
	RELEASE_TAG,
	workOutComparison,
	writeFieldsAt,
} from '../scripts/catalogue/changes';
import type { CatalogueField } from '../scripts/catalogue/models';

const packageRoot = resolve(__dirname, '..');
const scratch = mkdtempSync(join(tmpdir(), 'catalogue-changes-test-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function put(root: string, path: string, text: string): void {
	mkdirSync(dirname(join(root, path)), { recursive: true });
	writeFileSync(join(root, path), text);
}

function field(path: string, overrides: Partial<CatalogueField> = {}): CatalogueField {
	return {
		path,
		type: 'String',
		required: false,
		select: 'included',
		default: undefined,
		enum: [],
		temporaryShape: false,
		sensitive: false,
		nested: false,
		...overrides,
	};
}

/** A git stand-in answering from a table, so the comparison point can be checked without any history. */
function answers(table: Record<string, string | Error>): Git & { calls: string[][] } {
	const calls: string[][] = [];
	const git = (args: readonly string[]) => {
		calls.push([...args]);
		const answer = table[args[0] as string];
		if (answer instanceof Error) throw answer;
		return Buffer.from(answer ?? '');
	};
	return Object.assign(git, { calls });
}

describe('the last release', () => {
	it('is the newest production tag, by the date and time in its name', () => {
		expect(RELEASE_TAG.test('production-20261220-090000-89abcdef')).toBe(true);
		expect(RELEASE_TAG.test('staging-20261220-090000-89abcdef')).toBe(false);
		expect(
			newestReleaseTag([
				'production-20261201-101500-0123abcd',
				'  production-20261220-090000-89abcdef  ',
				'production-20261215-235959-ffffffff',
				'staging-20261230-000000-00000000',
				'production-latest',
				'',
			]),
		).toBe('production-20261220-090000-89abcdef');
		expect(newestReleaseTag([])).toBeUndefined();
	});

	it('compares with the newest production release when there is one', () => {
		const git = answers({
			tag: 'production-20261201-101500-0123abcd\nproduction-20261220-090000-89abcdef\n',
			'rev-parse': '89abcdef0000000000000000000000000000beef\n',
			show: '2026-12-20T09:00:00+05:30\n',
		});
		expect(comparisonPoint(git)).toEqual({
			kind: 'release',
			ref: 'production-20261220-090000-89abcdef',
			commit: '89abcdef0000000000000000000000000000beef',
			at: '2026-12-20T09:00:00+05:30',
		});
		expect(git.calls).toEqual([
			['tag', '--list', 'production-*'],
			['rev-parse', '--verify', '--quiet', 'production-20261220-090000-89abcdef^{commit}'],
			['show', '-s', '--format=%cI', '89abcdef0000000000000000000000000000beef'],
		]);
	});

	it('compares with dev as it was on 7 Nov 2026 until the first release', () => {
		const git = answers({
			tag: '\n',
			'rev-parse': `${BEFORE_FIRST_RELEASE.commit}\n`,
			show: '2026-11-07T20:51:51+05:30',
		});
		expect(comparisonPoint(git)).toEqual({
			kind: 'before-first-release',
			ref: 'dev',
			commit: 'fc5454dccd04b2a9cd2cb028b89bae660107c7a4',
			at: '2026-11-07T20:51:51+05:30',
			note: 'pull request #6',
		});
	});

	it('stops, saying what to fetch, when the checkout lacks the point it compares with', () => {
		const missing = new Error('git rev-parse failed');
		expect(() => comparisonPoint(answers({ tag: '', 'rev-parse': missing }))).toThrow(
			'The catalogue counts its changes from dev as it was on 7 Nov 2026 (fc5454dccd04b2a9cd2cb028b89bae660107c7a4), which this checkout does not have. Fetch the history and the release tags (git fetch --tags --unshallow) and build again.',
		);
		expect(() =>
			comparisonPoint(answers({ tag: 'production-20261220-090000-89abcdef', 'rev-parse': missing })),
		).toThrow('The catalogue counts its changes from the release production-20261220-090000-89abcdef, which');
	});

	it('runs git in the repository, and repeats git’s own words when it fails', () => {
		expect(gitIn(packageRoot)(['rev-parse', '--is-inside-work-tree']).toString().trim()).toBe('true');
		expect(() => gitIn(scratch)(['status'])).toThrow(/^git status failed: fatal: not a git repository/);
		expect(() => gitIn(join(scratch, 'no-such-folder'))(['status'])).toThrow(
			/^git status failed: Error: spawnSync git ENOENT/,
		);
	});
});

describe('copying the packages at a commit', () => {
	it('points a copied manifest at its source, each export at the file its types come from', () => {
		expect(
			pointAtSource({
				name: '@saha-textile/core-domain',
				main: './dist/index.js',
				exports: {
					'.': { types: './dist/index.d.ts', default: './dist/index.js' },
					'./listing': { types: './dist/catalog/listing.d.ts', import: './dist/esm/listing.js' },
					'./plain': './dist/plain.js',
					'./built': { default: './dist/built.js' },
					'./esm-only': { import: './dist/esm/only.js' },
				},
			}),
		).toEqual({
			name: '@saha-textile/core-domain',
			main: './src/index.ts',
			exports: {
				'.': './src/index.ts',
				'./listing': './src/catalog/listing.ts',
				'./plain': './src/plain.ts',
				'./built': './src/built.ts',
			},
		});
		expect(pointAtSource({ exports: './dist/index.js' })).toEqual({ exports: './src/index.ts' });
		expect(pointAtSource({ name: 'bare' })).toEqual({ name: 'bare' });
	});

	it('links each workspace package under its name, and the outside libraries installed today', () => {
		const copy = join(scratch, 'copy');
		const installed = join(scratch, 'installed');
		put(
			copy,
			'packages/one/package.json',
			JSON.stringify({
				name: '@saha-textile/one',
				main: './dist/index.js',
				dependencies: { lib: '1', '@saha-textile/two': 'workspace:*', missing: '1' },
			}),
		);
		put(
			copy,
			'packages/two/package.json',
			JSON.stringify({ name: '@saha-textile/two', dependencies: { lib: '1' } }),
		);
		put(copy, 'packages/nameless/package.json', '{}');
		put(copy, 'packages/notes/readme.md', 'no manifest here');
		put(installed, 'packages/one/node_modules/lib/package.json', '{"name":"lib"}');
		put(installed, 'packages/two/node_modules/lib/package.json', '{"name":"lib"}');

		linkPackages(copy, installed);
		expect(readlinkSync(join(copy, 'node_modules/@saha-textile/one'))).toBe(join(copy, 'packages/one'));
		expect(readlinkSync(join(copy, 'node_modules/@saha-textile/two'))).toBe(join(copy, 'packages/two'));
		expect(readlinkSync(join(copy, 'node_modules/lib'))).toBe(join(installed, 'packages/one/node_modules/lib'));
		expect(() => lstatSync(join(copy, 'node_modules/missing'))).toThrow();
		expect(JSON.parse(readFileSync(join(copy, 'packages/one/package.json'), 'utf8')).main).toBe('./src/index.ts');
	});

	it('stops when the copy cannot be unpacked', () => {
		expect(() => readFieldsAt(answers({ archive: 'not a tar file' }), 'abcdef1234', scratch, packageRoot)).toThrow(
			'Unpacking the models at abcdef12 failed.',
		);
	});
});

describe('reading the fields at a commit', () => {
	it('writes each collection’s fields from a copy’s models, read the way the catalogue reads them', async () => {
		const copy = join(scratch, 'reader');
		put(
			copy,
			'packages/adapters-db-mongo/src/models/index.ts',
			`const schema = { paths: { _id: { instance: 'ObjectId', options: {} }, name: { instance: 'String', options: { required: true } } } };
export const ThingModel = Object.assign(function ThingModel() {}, { modelName: 'Thing', collection: { collectionName: 'things' }, schema });
export const notAModel = 1;
`,
		);
		const output = join(copy, 'fields.json');
		await writeFieldsAt(['node', 'read-fields-at.ts', copy, output]);
		const written = JSON.parse(readFileSync(output, 'utf8')) as FieldsAt;
		expect(Object.keys(written)).toEqual(['things']);
		expect(written.things?.exportName).toBe('ThingModel');
		expect(written.things?.fields.map((entry) => [entry.path, entry.type, entry.required])).toEqual([
			['_id', 'ObjectId', false],
			['name', 'String', true],
		]);
	});

	it('runs its entry with the process arguments, and reports a failure in words', async () => {
		const write = vi.fn();
		vi.resetModules();
		vi.doMock('../scripts/catalogue/changes', () => ({ writeFieldsAt: write }));
		const errors = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);

		write.mockRejectedValueOnce(new Error('broken model'));
		await import('../scripts/catalogue/read-fields-at.js');
		await vi.waitFor(() => expect(errors).toHaveBeenCalledWith('broken model\n'));
		expect(write).toHaveBeenCalledWith(process.argv);
		expect(process.exitCode).toBe(1);

		vi.resetModules();
		write.mockRejectedValueOnce('plain words');
		await import('../scripts/catalogue/read-fields-at.js');
		await vi.waitFor(() => expect(errors).toHaveBeenCalledWith('plain words\n'));

		vi.resetModules();
		write.mockResolvedValueOnce(undefined);
		await import('../scripts/catalogue/read-fields-at.js');
		expect(write).toHaveBeenCalledTimes(3);

		process.exitCode = 0;
		errors.mockRestore();
		vi.doUnmock('../scripts/catalogue/changes');
	});
});

describe('the comparison from real history', () => {
	const repo = join(scratch, 'repo');
	const run = (...args: string[]) =>
		execFileSync(
			'git',
			[
				'-c',
				'user.name=Catalogue',
				'-c',
				'user.email=catalogue@example.invalid',
				'-c',
				'commit.gpgsign=false',
				'-c',
				'tag.gpgsign=false',
				'-c',
				'core.hooksPath=/dev/null',
				...args,
			],
			{ cwd: repo, encoding: 'utf8' },
		).trim();
	const model = (fields: string) => `import { Schema, model } from 'mongoose';
import { STATES } from '@saha-textile/contracts';
import { LIMIT } from '@saha-textile/contracts/extra';
export const WidgetModel = model('C7HistoryWidget', new Schema({ ${fields} }, { collection: 'widgets' }));
export const unused = [STATES, LIMIT];
`;

	it('reads the models at the newest release in a process of their own, and moves to a newer release by itself', () => {
		put(
			repo,
			'packages/adapters-db-mongo/package.json',
			JSON.stringify({
				name: '@saha-textile/adapters-db-mongo',
				dependencies: { '@saha-textile/contracts': 'workspace:*', mongoose: '9', zod: '4' },
			}),
		);
		put(
			repo,
			'packages/contracts/package.json',
			JSON.stringify({
				name: '@saha-textile/contracts',
				main: './dist/index.js',
				exports: {
					'.': { types: './dist/index.d.ts', default: './dist/index.js' },
					'./extra': { types: './dist/more/extra.d.ts', default: './dist/more/extra.js' },
				},
				dependencies: { zod: '4' },
			}),
		);
		put(repo, 'packages/contracts/src/index.ts', "export const STATES = ['open', 'shut'];\n");
		put(repo, 'packages/contracts/src/more/extra.ts', 'export const LIMIT = 3;\n');
		put(
			repo,
			'packages/adapters-db-mongo/src/models/index.ts',
			model('name: { type: String, required: true }, state: { type: String, enum: STATES }'),
		);
		run('init', '-q', '-b', 'main');
		run('add', '-A');
		run('commit', '-q', '-m', 'first');
		run('tag', 'production-20261201-101500-0123abcd');
		put(
			repo,
			'packages/adapters-db-mongo/src/models/index.ts',
			model(
				'name: { type: String, required: true }, state: { type: String, enum: STATES }, size: { type: Number, default: LIMIT }',
			),
		);
		run('commit', '-q', '-am', 'second');
		// Libraries as installed today: never committed, linked into the copy by linkPackages.
		for (const [folder, library] of [
			['adapters-db-mongo', 'mongoose'],
			['adapters-db-mongo', 'zod'],
			['contracts', 'zod'],
		] as const) {
			mkdirSync(join(repo, 'packages', folder, 'node_modules'), { recursive: true });
			symlinkSync(
				join(packageRoot, 'node_modules', library),
				join(repo, 'packages', folder, 'node_modules', library),
				'dir',
			);
		}

		const first = workOutComparison(repo, packageRoot);
		expect(first.since).toMatchObject({
			kind: 'release',
			ref: 'production-20261201-101500-0123abcd',
			commit: run('rev-parse', 'HEAD~1'),
		});
		expect(first.fields.widgets?.fields.map((entry) => entry.path)).toEqual(['name', 'state', '_id']);
		expect(first.fields.widgets?.fields.find((entry) => entry.path === 'state')?.enum).toEqual(['open', 'shut']);

		run('tag', 'production-20261220-090000-89abcdef');
		const second = workOutComparison(repo, packageRoot, gitIn(repo));
		expect(second.since.ref).toBe('production-20261220-090000-89abcdef');
		expect(second.fields.widgets?.fields.find((entry) => entry.path === 'size')?.default).toBe(3);
	}, 60_000);

	it('stops with the reason when the models at that commit cannot be read', () => {
		put(repo, 'packages/adapters-db-mongo/src/models/index.ts', "throw new Error('broken model');\n");
		run('commit', '-q', '-am', 'broken');
		const broken = run('rev-parse', 'HEAD');
		expect(() => readFieldsAt(gitIn(repo), broken, repo, packageRoot)).toThrow(
			new RegExp(`^Reading the models at ${broken.slice(0, 8)} failed:\\n[\\s\\S]*broken model`),
		);
	}, 60_000);
});

describe('comparing the fields', () => {
	it('says how one field changed', () => {
		expect(fieldChanges(field('a'), field('a'))).toEqual([]);
		expect(
			fieldChanges(
				field('a', { required: true, default: 0, enum: ['x', 'y'] }),
				field('a', { type: 'Array', elementType: 'String', sensitive: true, default: 1, enum: ['y', 'z'] }),
			),
		).toEqual([
			{ what: 'type', from: 'String', to: 'Array of String' },
			{ what: 'required', from: true, to: false },
			{ what: 'hidden', from: false, to: true },
			{ what: 'default', from: 0, to: 1 },
			{ what: 'values', added: ['z'], removed: ['x'] },
		]);
		expect(
			fieldChanges(
				field('a', { type: 'Array', elementType: 'String' }),
				field('a', { type: 'Array', elementType: 'Mixed' }),
			),
		).toEqual([{ what: 'type', from: 'Array of String', to: 'Array of Mixed' }]);
	});

	it('marks each collection new, the same or changed, counts it all, and names the ones gone', () => {
		const before: FieldsAt = {
			orders: {
				exportName: 'OrderModel',
				fields: [
					field('_id'),
					field('total', { type: 'Number' }),
					field('tags', { type: 'Array', elementType: 'String' }),
				],
			},
			carts: { exportName: 'CartModel', fields: [field('_id')] },
			wishlists: { exportName: 'WishlistModel', fields: [field('_id')] },
			baskets: { exportName: 'BasketModel', fields: [field('_id')] },
		};
		const now: FieldsAt = {
			orders: {
				exportName: 'OrderModel',
				fields: [field('_id'), field('total', { type: 'Number', required: true }), field('note')],
			},
			carts: { exportName: 'CartModel', fields: [field('_id')] },
			payrollRuns: { exportName: 'PayrollRunModel', fields: [field('_id'), field('month')] },
		};
		const result = compareFields(before, now);
		expect(result.byCollection).toEqual({
			orders: {
				status: 'changed',
				added: ['note'],
				removed: [
					{
						path: 'tags',
						type: 'Array',
						elementType: 'String',
						required: false,
						default: undefined,
						enum: [],
						sensitive: false,
					},
				],
				changed: [
					{
						path: 'total',
						before: {
							path: 'total',
							type: 'Number',
							required: false,
							default: undefined,
							enum: [],
							sensitive: false,
						},
						changes: [{ what: 'required', from: false, to: true }],
					},
				],
			},
			carts: { status: 'same' },
			payrollRuns: { status: 'new' },
		});
		expect(result.totals).toEqual({
			newCollections: 1,
			changedCollections: 1,
			sameCollections: 1,
			added: 1,
			removed: 1,
			changed: 1,
		});
		expect(result.gone).toEqual(['baskets', 'wishlists']);
	});
});
