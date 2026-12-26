import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { prepareCopy, replaceFrom, snapshot } from './move-db.js';
import { AccountCodes } from '../accounts/account-codes.js';
import { AccountsStore } from '../accounts/accounts-store.js';
import { ASHA, ROHAN, setUpBy, signIn } from '../accounts/person.fixture.js';
import { DevicesStore } from '../devices/devices-store.js';
import { LockService } from '../lock/lock.service.js';
import { ConsoleStore } from '../store/console-store.js';

/** People and passkeys when the console moves: names, IDs and pictures go along; PINs, passwords and passkeys never do. */
const PIN = '482913';
const HIS_PIN = '135790';
const stores: ConsoleStore[] = [];
afterEach(() => {
	for (const s of stores.splice(0)) s.onModuleDestroy();
	delete process.env['CONSOLE_DATA_DIR'];
});

function console_(pin = PIN, person = ASHA) {
	const dir = mkdtempSync(join(tmpdir(), 'release-console-move-people-'));
	process.env['CONSOLE_DATA_DIR'] = dir;
	const store = new ConsoleStore();
	stores.push(store);
	const accounts = new AccountsStore(store);
	const lock = new LockService(store, accounts);
	const devices = new DevicesStore(store);
	devices.onModuleInit();
	const session = setUpBy(lock, pin, person);
	return { dir, store, accounts, lock, devices, session };
}
type Console = ReturnType<typeof console_>;
const idOf = (c: Console, login: string) => c.accounts.find(login)?.id as string;
const addRohan = (c: Console) => c.lock.joined(c.accounts.insert(ROHAN, null).id, HIS_PIN);
const passkey = (c: Console, login: string, credentialId: string | null, name = 'Mac') =>
	c.devices.insert({
		name,
		proof: credentialId ? 'Touch ID · passkey' : 'Console PIN',
		platform: 'mac',
		credentialId,
		publicKey: credentialId && `key-of-${credentialId}`,
		alg: credentialId ? -7 : null,
		signCount: 3,
		transports: ['internal'],
		createdAt: '2026-12-25T10:00:00.000Z',
		lastUsedAt: null,
		rpId: credentialId ? 'localhost' : null,
		account: idOf(c, login),
	}).id;
let copies = 0;
/** The copy a console hands over. */
function copyOf(c: Console): string {
	const path = join(c.dir, `copy-${copies++}.db`);
	snapshot(c.store.db(), path);
	prepareCopy(path, 'c1', '2026-12-25T10:00:00.000Z', 'server');
	return path;
}
const bring = (c: Console, path: string) => {
	const { people } = replaceFrom(c.store.db(), path, () => undefined);
	c.lock.accountsMoved(people);
};

describe('what a copy carries', () => {
	it('holds people without their PIN, password, lock, codes or passkeys, not even in its free space', () => {
		const from = console_();
		addRohan(from);
		from.lock.setPassword(from.session, PIN, 'a long password here');
		passkey(from, 'asha', 'credential-of-asha');
		new AccountCodes(from.store).make(
			'join',
			'A'.repeat(22),
			{ ...ROHAN, email: 'x@example.com' },
			null,
			'http://x',
		);
		const secrets = from.accounts
			.all()
			.flatMap((a) => [a.pin?.hash, a.password?.hash].filter((h) => h !== undefined));
		expect(secrets).toHaveLength(3);
		const bytes = readFileSync(copyOf(from), 'latin1');
		for (const s of [...secrets, 'credential-of-asha', 'key-of-credential-of-asha', 'x@example.com'])
			expect(bytes.includes(s as string)).toBe(false);
		expect(bytes).toContain('rohan@example.com');
	});
});

describe('people after a copy comes in', () => {
	it('keeps this console’s own PIN and passkeys for a person both know, whatever id the other gave them', () => {
		const from = console_('111111');
		addRohan(from);
		from.accounts.setPhoto(idOf(from, 'asha'), Buffer.from('photo'));
		passkey(from, 'asha', 'made-on-the-server', 'iPhone');
		const to = console_(PIN, { ...ASHA, name: 'Asha', email: 'ASHA@example.com', login: 'asha.s' });
		passkey(to, 'asha.s', 'made-here');
		bring(to, copyOf(from));
		// The copy's name, email, login ID and picture; her PIN and this Mac's passkey as they were, her tab still open.
		expect(to.lock.accountOf(to.session)).toMatchObject({ ...ASHA, id: idOf(from, 'asha') });
		expect(to.lock.find('asha')?.account.photo).not.toBeNull();
		expect(to.lock.valid(signIn(to.lock, PIN))).toBe(true);
		expect(to.devices.of(idOf(to, 'asha')).map((d) => [d.name, d.credentialId, d.proof])).toEqual(
			expect.arrayContaining([
				['Mac', 'made-here', 'Touch ID · passkey'],
				['iPhone', null, 'Its passkey stayed on the other console: add this device again'],
			]),
		);
		// Everyone else needs a joining code.
		expect(to.lock.find('rohan')).toMatchObject({ pinSet: false });
		expect(() => signIn(to.lock, HIS_PIN, ROHAN)).toThrow('Wrong PIN or password.');
	});

	it('matches by login ID when the email differs, and keeps a person the copy does not know', () => {
		const from = console_('111111', { ...ASHA, email: 'asha@other.example' });
		const to = console_();
		const rohan = addRohan(to);
		bring(to, copyOf(from));
		expect(to.lock.accountOf(to.session)?.email).toBe('asha@other.example');
		expect(to.lock.whoIs(rohan)?.name).toBe('Rohan Das');
		expect(to.lock.valid(signIn(to.lock, HIS_PIN, ROHAN))).toBe(true);
	});

	it('drops a person without a PIN here whom the copy no longer has', () => {
		const from = console_('111111');
		const to = console_();
		to.accounts.insert(ROHAN, null);
		bring(to, copyOf(from));
		expect(to.accounts.all().map((a) => a.login)).toEqual(['asha']);
	});

	it('keeps someone removed on either console out, with their passkeys, on both', () => {
		// Moved from here to there, where Rohan and a lost phone are removed, then back.
		const here = console_();
		const rohan = addRohan(here);
		passkey(here, 'rohan', 'his-mac');
		const lost = passkey(here, 'asha', 'her-lost-phone', 'iPhone');
		const there = console_('111111');
		bring(there, copyOf(here));
		there.accounts.remove(idOf(there, 'rohan'));
		there.devices.remove(lost);
		bring(here, copyOf(there));
		expect(here.accounts.all().map((a) => a.login)).toEqual(['asha']);
		expect(here.devices.all()).toEqual([]);
		expect(here.lock.valid(rohan)).toBe(false);
		// Removed here since an older copy was made: that copy does not bring him back.
		const second = console_();
		addRohan(second);
		const older = copyOf(second);
		second.accounts.remove(idOf(second, 'rohan'));
		bring(second, older);
		expect(second.accounts.find('rohan')).toBeNull();
	});

	it('refuses, changing nothing, when two people here are one in the copy', () => {
		const from = console_('111111', { ...ASHA, login: 'rohan' });
		const to = console_();
		addRohan(to);
		expect(() => bring(to, copyOf(from))).toThrow(
			'Two people here have the email or the login ID of one person in the copy (rohan).',
		);
		expect(to.accounts.all().map((a) => a.login)).toEqual(['asha', 'rohan']);
	});

	it('works for a console whose devices were never listed', () => {
		const from = console_('111111');
		const to = console_();
		to.store.db().exec('DROP TABLE devices');
		const path = copyOf(from);
		bring(to, path);
		from.store.db().exec('DROP TABLE devices');
		expect(() => copyOf(from)).not.toThrow();
		expect(to.lock.whoIs(to.session)?.name).toBe('Asha Sen');
	});
});
