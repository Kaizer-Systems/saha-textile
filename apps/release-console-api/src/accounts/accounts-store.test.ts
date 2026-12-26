import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { AccountCodes } from './account-codes.js';
import { AccountsStore } from './accounts-store.js';
import { ASHA, ROHAN, setUpBy, signIn } from './person.fixture.js';
import { resetPin } from './reset-pin.js';
import { LockService } from '../lock/lock.service.js';
import { hashPin } from '../lock/pin-hash.js';
import { ConsoleStore } from '../store/console-store.js';
import { THE_CONSOLE, asWho, whoNow } from '../store/who.js';

const PIN = '482913';
let dir: string;
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), 'release-console-accounts-'));
	process.env['CONSOLE_DATA_DIR'] = dir;
	delete process.env['CONSOLE_ORIGIN'];
});
afterEach(() => {
	delete process.env['CONSOLE_DATA_DIR'];
});

/** A console as it was before accounts: its database at version 8, with the PIN in its state. */
function before(state: object): void {
	const store = new ConsoleStore();
	store.audit(null, 'unlock', 'from before accounts');
	store.onModuleDestroy();
	const db = new DatabaseSync(join(dir, 'console.db'));
	db.exec(
		`DROP TABLE accounts; DROP TABLE account_codes; DROP TABLE removed;
		 ALTER TABLE audit DROP COLUMN account_id; ALTER TABLE audit DROP COLUMN who; PRAGMA user_version = 8;`,
	);
	db.prepare('INSERT OR REPLACE INTO state (id, json) VALUES (1, ?)').run(JSON.stringify(state));
	db.close();
}
const oldState = (lock: object) => ({ version: 1, workspaces: ['/mine'], projects: [], ...lock });

describe('a console from before accounts', () => {
	it('makes its PIN, password, preferred way and lock the first account’s, once, and keeps them nowhere else', () => {
		const pin = hashPin(PIN);
		before(
			oldState({
				pin,
				password: hashPin('a long password here'),
				preferred: 'password',
				lock: { failures: 2, lockedUntil: null },
			}),
		);
		const store = new ConsoleStore();
		const lock = new LockService(store);
		expect(lock.status(undefined)).toMatchObject({
			pinSet: true,
			named: false,
			passwordSet: true,
			preferred: 'password',
			triesLeft: 3,
		});
		const session = lock.unlock(PIN);
		lock.nameFirst(session, ASHA);
		expect(store.read().workspaces).toEqual(['/mine']);
		expect(JSON.stringify(store.db().prepare('SELECT json FROM state').get())).not.toContain(pin.hash);
		// Rows from before have nobody's name: "before accounts".
		expect(store.auditEntries(null).at(-1)).toMatchObject({ detail: 'from before accounts', who: null });
		store.onModuleDestroy();
		const again = new AccountsStore(new ConsoleStore());
		expect(again.all().map((a) => a.login)).toEqual(['asha']);
	});

	it('keeps an account made since, should an old state come back with a PIN', () => {
		const store = new ConsoleStore();
		setUpBy(new LockService(store), PIN);
		store
			.db()
			.prepare('INSERT OR REPLACE INTO state (id, json) VALUES (1, ?)')
			.run(JSON.stringify(oldState({ pin: hashPin('111111') })));
		store.onModuleDestroy();
		const lock = new LockService(new ConsoleStore());
		expect(lock.valid(signIn(lock, PIN))).toBe(true);
	});

	it('asks for a first PIN when it never had one', () => {
		before(oldState({}));
		expect(new LockService(new ConsoleStore()).status(undefined)).toMatchObject({ pinSet: false, named: true });
	});
});

describe('the accounts table', () => {
	it('finds nobody by nothing, and knows its own email and login ID as free', () => {
		const accounts = new AccountsStore(new ConsoleStore());
		const asha = accounts.insert(ASHA, null);
		expect(accounts.find('  ')).toBeNull();
		expect(accounts.get('nobody')).toBeNull();
		expect(accounts.taken(ASHA, asha.id)).toBeNull();
		expect(accounts.taken(ROHAN)).toBeNull();
	});
});

describe('who does something', () => {
	it('is the person whose request runs, through what it starts, else the console itself', async () => {
		const store = new ConsoleStore();
		expect(whoNow()).toBeNull();
		await asWho({ id: 'a-person-who-left', name: 'Asha Sen' }, async () => {
			await Promise.resolve();
			store.audit(null, 'restart', 'by her');
		});
		store.audit(null, 'tick', 'by its timer');
		expect(store.auditEntries(null).map((e) => e.who)).toEqual([
			{ ...THE_CONSOLE, photo: null },
			// No longer an account: the name of that day, without a photo.
			{ id: 'a-person-who-left', name: 'Asha Sen', photo: null },
		]);
	});
});

describe('a code', () => {
	it('is used once, and one for the same person replaces the last', () => {
		const codes = new AccountCodes(new ConsoleStore());
		const make = () => codes.make('join', 'A'.repeat(22), ROHAN, 'Asha Sen', 'http://localhost:4400');
		const first = make();
		const second = make();
		expect(codes.view(first.id).state).toBe('expired');
		codes.use(second.id);
		expect(codes.view(second.id).state).toBe('joined');
		expect(codes.tokenOf(second.code)).toBeNull();
		expect(codes.tokenOf('ZZZ-ZZZ')).toBeNull();
	});

	it('ends after five minutes', () => {
		const codes = new AccountCodes(new ConsoleStore());
		const at = Date.parse('2026-12-25T10:00:00Z');
		const code = codes.make('join', 'A'.repeat(22), ROHAN, 'Asha Sen', 'http://localhost:4400', at);
		const token = new URL(code.url).searchParams.get('a') as string;
		expect(codes.byToken(token, at + 299_000)?.login).toBe('rohan');
		expect(codes.byToken(token, at + 301_000)).toBeNull();
		expect(codes.tokenOf(code.code, at + 301_000)).toBeNull();
		expect(codes.view(code.id, at + 301_000)).toEqual({ state: 'expired', expiresAt: code.expiresAt });
	});

	it('keeps neither the code nor its link', () => {
		const store = new ConsoleStore();
		const code = new AccountCodes(store).make('join', 'A'.repeat(22), ROHAN, 'Asha Sen', 'http://localhost:4400');
		store.db().exec('PRAGMA wal_checkpoint(TRUNCATE)');
		const file = readFileSync(join(dir, 'console.db'), 'latin1');
		expect(file).not.toContain(code.code);
		expect(file).not.toContain(new URL(code.url).searchParams.get('a'));
	});
});

describe('a forgotten PIN on the console’s own computer (pnpm console:reset-pin)', () => {
	it('gives the only account a code; the old PIN works until a new one is chosen', () => {
		const store = new ConsoleStore();
		const lock = new LockService(store);
		setUpBy(lock, PIN);
		const [open, link, once] = resetPin(undefined, store);
		expect(open).toMatch(
			/^Open http:\/\/localhost:4400\/join and type [A-Z2-9]{3}-[A-Z2-9]{3}, or open this link:$/,
		);
		expect(link).toMatch(/^http:\/\/localhost:4400\/join\?a=/);
		expect(once).toContain('for 5 minutes');
		expect(lock.valid(signIn(lock, PIN))).toBe(true);
		expect(store.auditEntries(null).find((e) => e.action === 'account-code')).toMatchObject({
			who: { id: null, name: 'The console' },
		});
	});

	it('gives one to an account that has no name yet, and says so when there is none at all', () => {
		expect(resetPin(undefined)).toEqual(['This console has no account yet: open it and choose its first PIN.']);
		const store = new ConsoleStore();
		new LockService(store).setup(PIN);
		expect(resetPin(undefined, store)).toHaveLength(3);
		expect(store.auditEntries(null)[0]?.detail).toContain('the first account');
	});

	it('asks whose when there are several', () => {
		const store = new ConsoleStore();
		const accounts = new AccountsStore(store);
		accounts.insert(ASHA, null);
		accounts.insert(ROHAN, null);
		expect(resetPin(undefined, store).join(' ')).toContain('pnpm console:reset-pin <login ID or email>');
		expect(resetPin('nobody', store)).toEqual(['No account uses “nobody”.']);
		expect(resetPin('rohan@example.com', store)[1]).toContain('/join?a=');
	});
});
