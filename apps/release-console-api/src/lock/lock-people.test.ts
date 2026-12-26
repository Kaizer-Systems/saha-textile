import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LockController } from './lock.controller.js';
import { LockService, MAX_TRIES } from './lock.service.js';
import { MAX_UNKNOWN } from './unknown-ids.js';
import { AccountsStore } from '../accounts/accounts-store.js';
import { ASHA, ROHAN, setUpBy, signIn } from '../accounts/person.fixture.js';
import { ConsoleStore } from '../store/console-store.js';

/** One lock for each account, and the sign-in's two steps (brief "Console Sign-in and Access", 25 Dec 2026). */
const PIN = '482913';
const HIS_PIN = '135790';

function setUp() {
	const store = new ConsoleStore();
	const accounts = new AccountsStore(store);
	const lock = new LockService(store, accounts);
	return { store, accounts, lock, controller: new LockController(lock) };
}
/** The same, with Asha set up and Rohan let in. */
function withBoth() {
	const t = setUp();
	const asha = setUpBy(t.lock, PIN);
	const rohan = t.lock.joined(t.accounts.insert(ROHAN, null).id, HIS_PIN);
	return { ...t, asha, rohan };
}
const from = (session?: string) => ({ headers: { 'x-console-session': session } });
const at = { headers: {}, ip: '127.0.0.1' };

beforeEach(() => {
	process.env['CONSOLE_DATA_DIR'] = mkdtempSync(join(tmpdir(), 'release-console-lock-people-'));
});
afterEach(() => {
	vi.useRealTimers();
	delete process.env['CONSOLE_DATA_DIR'];
});

describe('a new console, and one from before accounts', () => {
	it('asks the first person for a name after the PIN, once', () => {
		const t = setUp();
		expect(t.controller.status(from())).toMatchObject({ pinSet: false, named: true, account: null });
		const { session, named } = t.controller.setup({ pin: PIN });
		expect(named).toBe(false);
		expect(t.controller.status(from(session))).toMatchObject({ pinSet: true, named: false, unlocked: true });
		expect(t.lock.whoIs(session)).toBeNull();
		expect(() => t.controller.name(from(), ASHA)).toThrow('Unlock first.');
		expect(() => t.controller.name(from(session), { ...ASHA, email: 'not an email' })).toThrow();
		expect(t.controller.name(from(session), { ...ASHA, login: ' Asha ' })).toEqual({ ok: true });
		expect(t.controller.status(from(session))).toMatchObject({
			named: true,
			account: { ...ASHA, photo: null },
		});
		expect(() => t.controller.name(from(session), ROHAN)).toThrow(/has its name already/);
		// Before the name nobody is named in the audit; from then on the person is.
		expect(t.store.auditEntries(null).map((e) => [e.action, e.who?.name ?? null])).toEqual([
			['account-added', 'Asha Sen'],
			['pin-set', null],
		]);
	});

	it('opens the only account without an ID while it has no name, and says so', () => {
		const t = setUp();
		t.controller.setup({ pin: PIN });
		expect(t.controller.unlock({ pin: PIN })).toMatchObject({ named: false });
		expect(t.controller.status(from())).toMatchObject({ named: false, unlocked: false, triesLeft: MAX_TRIES });
		expect(() => t.controller.unlock({ pin: '000000' })).toThrow('Wrong PIN or password.');
		expect(t.controller.status(from()).triesLeft).toBe(MAX_TRIES - 1);
	});
});

describe('the sign-in’s first step', () => {
	it('finds a person by email or login ID, whatever the capitals and spaces', () => {
		const t = withBoth();
		for (const id of ['rohan', ' ROHAN ', 'Rohan@Example.com'])
			expect(t.controller.find(at, { id })).toMatchObject({
				account: { name: 'Rohan Das', photo: null },
				pinSet: true,
				passwordSet: false,
				preferred: 'pin',
				triesLeft: MAX_TRIES,
				lockedUntil: null,
			});
		expect(() => t.controller.find(at, { id: '  ' })).toThrow();
		// Nothing about them but what the PIN step shows.
		expect(Object.keys(t.controller.find(at, { id: 'rohan' }).account).sort()).toEqual(['id', 'name', 'photo']);
	});

	it('says when nobody has it, and makes an address wait after ten of those in a minute', () => {
		vi.useFakeTimers({ now: new Date('2026-12-25T10:00:00Z') });
		const t = withBoth();
		for (let i = 0; i < MAX_UNKNOWN; i++)
			expect(() => t.controller.find(at, { id: `nobody${i}` })).toThrow(
				'No account uses that email or login ID. Check it and try again.',
			);
		expect(() => t.controller.find(at, { id: 'rohan' })).toThrow('Too many tries. Wait a minute.');
		expect(t.controller.find({ ...at, ip: '10.0.0.9' }, { id: 'rohan' }).account.name).toBe('Rohan Das');
		vi.setSystemTime(new Date('2026-12-25T10:01:01Z'));
		expect(t.controller.find(at, { id: 'rohan' }).account.name).toBe('Rohan Das');
	});

	it('reads an account again by its id, and needs one to sign in', () => {
		const t = withBoth();
		const { id } = t.controller.find(at, { id: 'rohan' }).account;
		expect(() => t.controller.unlock({ account: id, pin: '000000' })).toThrow('Wrong PIN or password.');
		expect(t.controller.account(id).triesLeft).toBe(MAX_TRIES - 1);
		expect(() => t.controller.account('not-an-id')).toThrow();
		expect(() => t.controller.account('A'.repeat(22))).toThrow('This account is no longer here.');
		expect(() => t.controller.unlock({ pin: PIN })).toThrow('Enter your email or login ID first.');
		expect(t.controller.unlock({ account: id, pin: HIS_PIN }).named).toBe(true);
	});
});

describe('each account’s own lock', () => {
	it('locks one person for 15 minutes; the others still sign in and stay signed in', () => {
		const t = withBoth();
		for (let i = 0; i < MAX_TRIES; i++) expect(() => signIn(t.lock, '000000', ROHAN)).toThrow();
		expect(() => signIn(t.lock, HIS_PIN, ROHAN)).toThrow('Locked after too many wrong tries.');
		expect(t.lock.find('rohan')).toMatchObject({ triesLeft: 0, lockedUntil: expect.any(String) });
		expect(t.lock.find('asha')).toMatchObject({ triesLeft: MAX_TRIES, lockedUntil: null });
		expect(t.lock.valid(signIn(t.lock, PIN))).toBe(true);
		// Named in the audit, the wrong tries too.
		expect(t.store.auditEntries(null).find((e) => e.action === 'locked-out')?.who?.name).toBe('Rohan Das');
	});

	it('ends only that person’s sessions when a change’s PIN is wrong five times', () => {
		const t = withBoth();
		for (let i = 0; i < MAX_TRIES; i++) expect(() => t.lock.confirm(t.rohan, PIN, 'restart')).toThrow();
		expect(t.lock.valid(t.rohan)).toBe(false);
		expect(t.lock.confirm(t.asha, PIN, 'restart').name).toBe('Asha Sen');
	});

	it('keeps each PIN, password and preferred way apart', () => {
		const t = withBoth();
		t.controller.setPassword(from(t.rohan), { pin: HIS_PIN, password: 'a long password here' });
		t.controller.preferred(from(t.rohan), { pin: HIS_PIN, method: 'password' });
		expect(t.lock.find('rohan')).toMatchObject({ passwordSet: true, preferred: 'password' });
		expect(t.controller.status(from(t.asha))).toMatchObject({ passwordSet: false, preferred: 'pin' });
		const rohan = t.lock.find('rohan')?.account.id as string;
		expect(t.controller.unlock({ account: rohan, password: 'a long password here' }).named).toBe(true);
		t.controller.changePin(from(t.asha), { current: PIN, next: '246802' });
		expect(t.lock.valid(signIn(t.lock, HIS_PIN, ROHAN))).toBe(true);
		t.controller.removePassword(from(t.rohan), { pin: HIS_PIN });
		expect(t.lock.find('rohan')).toMatchObject({ passwordSet: false, preferred: 'pin' });
	});

	it('counts a wrong current PIN like any other, so an open tab cannot be used to guess it', () => {
		const t = withBoth();
		const wrong = () => t.controller.changePin(from(t.rohan), { current: '000000', next: '246802' });
		expect(wrong).toThrow('The current PIN is wrong.');
		t.controller.changePin(from(t.rohan), { current: HIS_PIN, next: '246802' });
		expect(t.lock.find('rohan')?.triesLeft).toBe(MAX_TRIES);
		const other = signIn(t.lock, '246802', ROHAN);
		for (let i = 0; i < MAX_TRIES; i++) expect(wrong).toThrow();
		expect(t.lock.valid(t.rohan) || t.lock.valid(other)).toBe(false);
		// Another tab, wrong at the sign-in five times: an open one changes nothing while it is locked.
		for (let i = 0; i < MAX_TRIES; i++) expect(() => signIn(t.lock, '000000')).toThrow();
		expect(() => t.lock.changePin(t.asha, PIN, '111222')).toThrow('Locked after too many wrong tries.');
	});

	it('changes no PIN of an account that has none', () => {
		const t = withBoth();
		t.store.db().exec("UPDATE accounts SET pin = NULL WHERE login = 'rohan'");
		expect(() => t.lock.changePin(t.rohan, HIS_PIN, '111222')).toThrow('Unlock first.');
		expect(() => signIn(t.lock, HIS_PIN, ROHAN)).toThrow('Wrong PIN or password.');
		expect(t.lock.find('rohan')?.pinSet).toBe(false);
	});

	it('ends the lock, the password and the open sessions when a PIN is given again', () => {
		const t = withBoth();
		t.lock.setPassword(t.rohan, HIS_PIN, 'a long password here');
		for (let i = 0; i < MAX_TRIES; i++) expect(() => signIn(t.lock, '000000', ROHAN)).toThrow();
		const fresh = t.lock.joined(t.lock.find('rohan')?.account.id as string, '246802');
		expect(t.lock.valid(t.rohan)).toBe(false);
		expect(t.lock.whoIs(fresh)?.name).toBe('Rohan Das');
		expect(t.lock.find('rohan')).toMatchObject({ passwordSet: false, lockedUntil: null, triesLeft: MAX_TRIES });
	});

	it('locks at once, for that session only', () => {
		const t = withBoth();
		expect(t.controller.lockNow(from(t.asha))).toEqual({ ok: true });
		expect(t.lock.valid(t.asha)).toBe(false);
		expect(t.lock.valid(t.rohan)).toBe(true);
		expect(t.store.auditEntries(null)[0]).toMatchObject({ action: 'lock', who: { name: 'Asha Sen' } });
	});

	it('moves open sessions with their person when a copy comes in, and ends those of someone gone', () => {
		const t = withBoth();
		const old = t.lock.accountOf(t.asha)?.id as string;
		t.store.db().exec("UPDATE accounts SET id = 'the-other-console-id' WHERE login = 'asha'");
		t.accounts.remove(t.lock.accountOf(t.rohan)?.id as string);
		t.lock.accountsMoved(new Map([[old, 'the-other-console-id']]));
		expect(t.lock.whoIs(t.asha)).toEqual({ id: 'the-other-console-id', name: 'Asha Sen' });
		expect(t.lock.valid(t.rohan)).toBe(false);
	});
});
