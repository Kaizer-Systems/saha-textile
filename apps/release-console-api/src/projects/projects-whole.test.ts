import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { ProjectsController } from './projects.controller.js';
import { ProjectsService } from './projects.service.js';
import { RotationController } from './rotation.controller.js';
import { SAHA_TEXTILE } from './saha-textile.fixture.js';
import { ServerDeployController } from './server-deploy.controller.js';
import { setUpBy } from '../accounts/person.fixture.js';
import { KeySourceService } from '../keys/key-source.js';
import { LockService } from '../lock/lock.service.js';
import { SESSION_HEADER } from '../lock/session.guard.js';
import { readServerEnv } from '../server-mode/server-env.js';
import { ConsoleStore } from '../store/console-store.js';
import { type Press, rowsOf } from '../store/whole.fixture.js';

import type { KeyRef, Repository } from '@saha-textile/release-console-contracts';

/** A project's settings on the console's server: each change with its two audit lines, whole or not at all. */
const PIN = '482913';
const P = 'saha-textile';
const pin = { pin: PIN };
const shop = SAHA_TEXTILE.repositories[0] as Repository;
/** Saha Textile with GitHub linked, and the staging server's secrets in Infisical. */
const linked: Repository = {
	...shop,
	sourceCode: { ...shop.sourceCode, keyId: 'gh' },
	secrets: [{ id: 'inf', vendor: 'infisical', address: '', keyIds: [] }],
	environments: shop.environments.map((e) =>
		e.name === 'staging' ? { ...e, secretsId: 'inf', secretsPath: 'acme-staging/staging' } : e,
	),
};

function setUp() {
	const dir = mkdtempSync(join(tmpdir(), 'release-console-projects-whole-'));
	process.env['CONSOLE_DATA_DIR'] = dir;
	process.env['CONSOLE_KEYS_FILE'] = join(dir, 'console.env');
	writeFileSync(process.env['CONSOLE_KEYS_FILE'], 'READ_KEY=example-read\nOTHER_KEY=example-other\n');
	const store = new ConsoleStore();
	const lock = new LockService(store);
	const projects = new ProjectsService(store, new KeySourceService());
	projects.add(SAHA_TEXTILE);
	const key = { id: 'gh', kind: 'github-token' as const, label: 'GitHub', envNames: ['READ_KEY'] };
	const ref = { ...key, account: '', rights: [], expiresAt: null, checkedAt: null, note: '', target: '' };
	store.update((f) => ({
		...f,
		projects: f.projects.map((p) => ({
			...p,
			keys: [{ ...ref, state: 'unchecked' as const }],
			repositories: [linked],
		})),
	}));
	const c = new ProjectsController(
		projects,
		{} as never,
		{ forget: vi.fn() } as never,
		store,
		{} as never,
		lock,
		readServerEnv({ CONSOLE_MODE: 'server' }),
	);
	const session = setUpBy(lock, PIN);
	return { store, lock, projects, c, req: { headers: { [SESSION_HEADER]: session } } };
}
type Console = ReturnType<typeof setUp>;
const blog: Repository = { ...shop, id: 'blog', name: 'blog' };
const link = { id: 'gh', kind: 'github-token', label: 'GitHub', envNames: ['OTHER_KEY'] };
const githubAnswers = (status: number, before: () => unknown = () => undefined) =>
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => {
			before();
			return new Response(status === 204 ? null : '{}', { status });
		}),
	);

/** The rotation routes, with the Mac helper's answers. */
function rotation(t: Console): RotationController {
	const c = new RotationController(t.projects, t.lock, t.store);
	const made = { changed: ['MONGO_APP_PASSWORD'], movedToPrevious: ['SESSION_SECRET'], clearedPrevious: [] };
	const call = async (_method: string, path: string) =>
		path === '/secrets/places'
			? { places: [{ project: 'acme-staging', environment: 'staging', tier: 'staging' }] }
			: {
					...made,
					tier: 'staging',
					project: 'acme-staging',
					at: '2026-11-24T00:00:00Z',
					needsRotateDeploy: true,
				};
	Object.assign(c, { helper: { call } });
	return c;
}

const PRESSES: [string, (t: Console) => () => unknown][] = [
	['a project added', (t) => () => t.c.add(t.req, { ...SAHA_TEXTILE, id: 'acme', name: 'Acme', ...pin })],
	['a project removed', (t) => () => t.c.remove(t.req, P, pin)],
	[
		'a key linked',
		(t) => {
			vi.spyOn(t.projects, 'checkKeyNow').mockResolvedValue({} as never);
			return () => t.c.storeKey(t.req, P, { ...link, ...pin });
		},
	],
	[
		'a key checked',
		(t) => {
			githubAnswers(401);
			return () => t.projects.checkKeyNow(P, 'gh');
		},
	],
	['a key unlinked', (t) => () => t.c.removeKey(t.req, P, 'gh', pin)],
	[
		'a platform’s keys',
		(t) => () =>
			t.c.slots(t.req, P, { repositoryId: P, slot: 'cloud', slotId: 'digitalocean', keyIds: ['gh'], ...pin }),
	],
	['a repository added', (t) => () => t.c.addRepository(t.req, P, { ...blog, ...pin })],
	[
		'a repository changed',
		(t) => () => t.c.updateRepository(t.req, P, P, { ...linked, role: 'all of it', was: linked, ...pin }),
	],
	[
		'a repository removed',
		(t) => {
			t.projects.addRepository(P, blog);
			return () => t.c.removeRepository(t.req, P, 'blog', pin);
		},
	],
	['a tag on a server', (t) => () => t.projects.setEnvTag(P, P, 'do:droplet:1', 'staging')],
	[
		'the tags of servers that are gone',
		(t) => {
			t.projects.setEnvTag(P, P, 'do:droplet:1', 'staging');
			return () => t.projects.pruneEnvTags(P, P, 'droplet', []);
		},
	],
	['the SSH list', (t) => () => t.projects.setSshEmails(P, ['asha@example.com'])],
	[
		'secrets made anew',
		(t) => () =>
			rotation(t).rotate(t.req, P, P, 'staging', { confirm: 'staging', ids: ['mongo-app'], grace: true, ...pin }),
	],
	['the old secrets removed', (t) => () => rotation(t).clearPrevious(t.req, P, P, 'staging', pin)],
	[
		'a deploy that takes the new secrets along',
		(t) => {
			githubAnswers(204);
			const c = new ServerDeployController(t.projects, t.lock, t.store);
			return () => c.start(t.req, P, P, 'staging', { rotate: true, confirm: 'staging', ...pin });
		},
	],
];

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	delete process.env['CONSOLE_DATA_DIR'];
	delete process.env['CONSOLE_KEYS_FILE'];
});

describe('a project’s settings: a console stopped in the middle', () => {
	it.each(PRESSES)('keeps all of it or nothing: %s', async (_, ready) => {
		const press = (): Press => {
			const t = setUp();
			return { store: t.store, run: ready(t) };
		};
		expect(await rowsOf(press)).toBeGreaterThan(1);
	});
});

describe('a form opened before somebody else’s save', () => {
	const changed = /was changed by someone else since you opened it, so nothing was saved\./;

	it('is refused, and what the other person saved stays', () => {
		const t = setUp();
		const save = (repo: object) => t.c.updateRepository(t.req, P, P, { ...linked, ...repo, was: linked, ...pin });
		save({ role: 'theirs' });
		const before = t.store.auditEntries(P, 99).length;
		expect(() => save({ menus: ['overview'] })).toThrow(changed);
		expect(t.projects.repository(P, P).repo).toMatchObject({ role: 'theirs', menus: linked.menus });

		t.projects.setSshEmails(P, ['asha@example.com', 'ravi@example.com'], []);
		t.projects.setSshEmails(P, ['asha@example.com'], ['asha@example.com', 'ravi@example.com']);
		// Opened while Ravi was on the list: saving it would let Ravi in again.
		expect(() =>
			t.projects.setSshEmails(
				P,
				['asha@example.com', 'ravi@example.com', 'mina@example.com'],
				['asha@example.com', 'ravi@example.com'],
			),
		).toThrow(changed);
		expect(t.projects.project(P).sshEmails).toEqual(['asha@example.com']);
		// The two saves of the list, and nothing of what was refused.
		expect(t.store.auditEntries(P, 99)).toHaveLength(before + 2);
	});

	it('changes nothing more when the same save is sent again after a lost answer', () => {
		const t = setUp();
		const edited = { ...linked, role: 'all of it' };
		const once = t.projects.updateRepository(P, P, edited, linked);
		t.projects.setSshEmails(P, ['asha@example.com'], []);
		const lines = t.store.auditEntries(P, 99).length;
		expect(t.projects.updateRepository(P, P, edited, linked).repositories).toEqual(once.repositories);
		expect(t.projects.setSshEmails(P, ['asha@example.com'], []).sshEmails).toEqual(['asha@example.com']);
		expect(t.store.auditEntries(P, 99)).toHaveLength(lines);
	});

	it('keeps both keys when two people give one slot a key at the same moment', () => {
		const t = setUp();
		const held = t.projects.project(P).keys[0] as KeyRef;
		t.store.update((f) => ({
			...f,
			projects: f.projects.map((p) => ({ ...p, keys: [...p.keys, { ...held, id: 'second' }] })),
		}));
		const give = (keyIds: string[]) =>
			t.projects.setSlotKeys(P, { repositoryId: P, slot: 'cloud', slotId: 'digitalocean', keyIds });
		const before = t.projects.repository(P, P).repo.cloud[0]?.keyIds ?? [];
		give(['gh']);
		give(['second']);
		give(['second']);
		expect(t.projects.repository(P, P).repo.cloud[0]?.keyIds).toEqual([...new Set([...before, 'gh', 'second'])]);
	});
});

describe('a key whose vendor is still answering', () => {
	/** Checks the key, and does `meanwhile` before the vendor's answer comes. */
	async function checkedWhile(t: Console, meanwhile: () => unknown) {
		githubAnswers(401, meanwhile);
		return t.projects.checkKeyNow(P, 'gh');
	}

	it('stays unlinked when it was unlinked meanwhile', async () => {
		const t = setUp();
		await expect(checkedWhile(t, () => t.projects.removeKey(P, 'gh'))).rejects.toThrow('No key gh.');
		expect(t.projects.project(P).keys).toEqual([]);
		expect(t.store.auditEntries(P, 9, 'key-checked')).toEqual([]);
	});

	it('is not told what the vendor said of the key it was linked to before', async () => {
		const t = setUp();
		const now = await checkedWhile(t, () =>
			t.store.update((f) => ({
				...f,
				projects: f.projects.map((p) => ({
					...p,
					keys: p.keys.map((k) => ({ ...k, envNames: ['OTHER_KEY'] })),
				})),
			})),
		);
		expect(now).toMatchObject({ envNames: ['OTHER_KEY'], state: 'unchecked', checkedAt: null });
		expect(t.projects.project(P).keys).toEqual([now]);
		expect(t.store.auditEntries(P, 9, 'key-checked')).toEqual([]);
	});

	it('keeps a name it was given meanwhile', async () => {
		const t = setUp();
		const now = await checkedWhile(t, () =>
			t.store.update((f) => ({
				...f,
				projects: f.projects.map((p) => ({ ...p, keys: p.keys.map((k) => ({ ...k, label: 'Our GitHub' })) })),
			})),
		);
		expect(now).toMatchObject({ label: 'Our GitHub', state: 'failed' });
		expect(t.store.auditEntries(P, 1)[0]?.detail).toBe('Our GitHub: failed');
	});
});
