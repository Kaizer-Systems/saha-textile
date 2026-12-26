import { statSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { LOGINS, PIN, tempFolder } from '../test/kit.js';
import { IDLE_MS, LOCK_MS, LoginsStore, MACHINE_MS, SESSION_MS } from './logins-store.js';
import { type Login, hashPin } from './logins.js';

const NOW = Date.parse('2026-12-25T15:00:00.000Z');
const WRONG = '000000';
let folder: ReturnType<typeof tempFolder>;
let store: LoginsStore;
beforeEach(() => {
	folder = tempFolder();
	store = LoginsStore.open(folder.dir);
	store.match(LOGINS);
});
afterEach(() => {
	store.close();
	folder.remove();
});

const login = (id: string): Login => {
	const found = LOGINS.find((known) => known.id === id);
	if (found === undefined) throw new Error(`no ${id}`);
	return found;
};
function signIn(id = 'dev', now = NOW, replacing: string | null = null): string {
	const entered = store.enter(id, PIN, now, replacing);
	if (entered.kind !== 'open') throw new Error(`not in: ${entered.kind}`);
	return entered.token;
}

describe('the logins', () => {
	it('are kept in a file only its owner reads, and are there after it is opened again', () => {
		expect(statSync(join(folder.dir, 'logins.db')).mode & 0o777).toBe(0o600);
		store.close();
		store = LoginsStore.open(folder.dir);
		expect(store.all().map(({ id }) => id)).toEqual(['ca@example.test', 'dev', 'owner@example.test']);
	});

	it('are found by login ID or email, however typed', () => {
		expect(store.find(' DEV ')?.name).toBe('Dev Person');
		expect(store.find('Dev@Example.test')?.id).toBe('dev');
		expect(store.find('nobody')).toBeNull();
	});

	it('match a new list exactly: new in, changed replaced, removed out, and an email may change hands', () => {
		const dev = signIn();
		const owner = signIn('owner@example.test');
		const ca = signIn('ca@example.test');
		const added: Login = { ...login('dev'), id: 'second', email: login('ca@example.test').email, name: 'Second' };
		store.match([
			{ ...login('dev'), name: 'Renamed' },
			{ ...login('owner@example.test'), pin: hashPin('975310') },
			added,
		]);
		expect(store.all().map(({ id, name }) => [id, name])).toEqual([
			['dev', 'Renamed'],
			['owner@example.test', 'Owner Person'],
			['second', 'Second'],
		]);
		expect(store.session(dev, NOW).kind).toBe('open');
		expect(store.session(owner, NOW).kind).toBe('none');
		expect(store.session(ca, NOW).kind).toBe('none');
	});

	it('are left as they were when a new list cannot be written', () => {
		expect(() => store.match([login('dev'), { ...login('ca@example.test'), email: 'dev@example.test' }])).toThrow();
		expect(store.all()).toHaveLength(3);
		expect(store.find('dev')?.email).toBe('dev@example.test');
	});
});

describe('the PIN', () => {
	it('counts wrong tries, and the fifth closes that login alone for 15 minutes', () => {
		const tries = [1, 2, 3, 4].map(() => store.enter('dev', WRONG, NOW, null));
		expect(tries).toEqual([4, 3, 2, 1].map((left) => ({ kind: 'wrong', left })));
		expect(store.lockedUntil('dev', NOW)).toBeNull();
		const until = NOW + LOCK_MS;
		expect(store.enter('dev', WRONG, NOW, null)).toEqual({ kind: 'locked', until });
		expect(store.lockedUntil('dev', NOW)).toBe(until);
		expect(store.enter('dev', PIN, until - 1, null)).toEqual({ kind: 'locked', until });
		expect(store.enter('ca@example.test', PIN, NOW, null).kind).toBe('open');
		expect(store.lockedUntil('dev', until)).toBeNull();
		expect(store.enter('dev', WRONG, until, null)).toEqual({ kind: 'wrong', left: 4 });
		expect(store.enter('dev', PIN, until, null).kind).toBe('open');
		expect(store.enter('dev', WRONG, until, null)).toEqual({ kind: 'wrong', left: 4 });
	});

	it('opens a locked login when it is changed', () => {
		for (let i = 0; i < 5; i++) store.enter('dev', WRONG, NOW, null);
		store.match([{ ...login('dev'), pin: hashPin('975310') }]);
		expect(store.enter('dev', '975310', NOW, null).kind).toBe('open');
	});
});

describe('a session', () => {
	it('waits for its PIN after 15 minutes without use, and is gone after 12 hours', () => {
		const token = signIn();
		expect(store.session(token, NOW)).toMatchObject({ kind: 'open', login: { id: 'dev' }, idleLeft: IDLE_MS });
		expect(store.session(token, NOW + IDLE_MS - 1)).toMatchObject({ kind: 'open', idleLeft: 1 });
		expect(store.session(token, NOW + IDLE_MS)).toMatchObject({ kind: 'locked', login: { id: 'dev' } });
		store.used(token, NOW + 10_000);
		expect(store.session(token, NOW + IDLE_MS).kind).toBe('locked');
		store.used(token, NOW + 60_000);
		expect(store.session(token, NOW + IDLE_MS).kind).toBe('open');
		for (let at = NOW; at < NOW + SESSION_MS; at += IDLE_MS / 2) store.used(token, at);
		expect(store.session(token, NOW + SESSION_MS - 1).kind).toBe('open');
		expect(store.session(token, NOW + SESSION_MS)).toEqual({ kind: 'none' });
	});

	it('is replaced by the next one of the same browser, and ended by the lock button', () => {
		const first = signIn();
		const second = signIn('dev', NOW, first);
		expect(store.session(first, NOW).kind).toBe('none');
		expect(store.session(second, NOW).kind).toBe('open');
		store.end(second);
		expect(store.session(second, NOW).kind).toBe('none');
		expect(store.session(null, NOW).kind).toBe('none');
	});

	it('of the release check is no person’s, and lasts ten minutes', () => {
		const token = store.enterMachine(NOW);
		expect(store.session(token, NOW + MACHINE_MS - 1)).toEqual({ kind: 'machine' });
		expect(store.session(token, NOW + MACHINE_MS).kind).toBe('none');
	});
});
