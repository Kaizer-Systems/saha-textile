import { randomUUID } from 'node:crypto';

import { HttpException } from '@nestjs/common';
import { LibphonenumberPhoneCodes } from '@saha-textile/adapters-geo';
import {
	AdminUserModel,
	AuthRateLimitModel,
	buildMongoConfig,
	connectMongo,
	disconnectMongo,
	getMongoose,
	MongoAdminUserAuthRepository,
	MongoAuthRateLimitRepository,
} from '@saha-textile/adapters-db-mongo';
import type { AuditLog } from '@saha-textile/contracts';
import { AUTH_RATE_LIMIT_POLICY } from '@saha-textile/core-domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { AdminAuthController } from '../src/auth/admin-auth.controller';
import { AdminSecurityService } from '../src/auth/admin-security.service';
import { AuthService } from '../src/auth/auth.service';
import { rememberDevice } from '../src/auth/known-device';
import { loadConfig } from '../src/config/app-config';

// Its own database: other test files run beside this one and empty theirs.
process.env.MONGODB_DB_NAME = 'saha_textile_it_password_tries';

/**
 * Every check of a current password, a PIN or a step-up takes one try first, raced on the replica set. Each request has
 * its own AuthService over the one test database, as two API copies would; the counter store and the admin accounts
 * with their PIN locks are the real repositories, and the password check is a stand-in that counts what it is asked.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_password_tries_it -- pnpm --filter @saha-textile/api exec vitest run test/password-tries-replica-set.test.ts
 */
function hasMongoEnv(): boolean {
	if (process.env.RUN_DB_IT !== '1') return false;
	try {
		buildMongoConfig();
		return true;
	} catch {
		return false;
	}
}

const config = loadConfig({ JWT_ACCESS_SECRET: 'a'.repeat(32), JWT_REFRESH_SECRET: 'b'.repeat(32) });
const ROUNDS = 30;
const PASSWORD = 'the-right-password';
const PIN = '482913';
const PASSWORD_HASH = 'password-hash';
const PIN_HASH = 'pin-hash';
const limitOf = (action: keyof typeof AUTH_RATE_LIMIT_POLICY) => AUTH_RATE_LIMIT_POLICY[action].identifier?.max ?? 0;

/** What the password check was asked, and what was written to the audit log. */
class Seen {
	passwords = 0;
	pins = 0;
	readonly rows: AuditLog[] = [];
	readonly audit = { append: async (row: AuditLog) => (this.rows.push(row), row) };
	readonly hasher = {
		verifyPassword: async (plain: string, hash: string) => {
			if (hash === PASSWORD_HASH) this.passwords += 1;
			if (hash === PIN_HASH) this.pins += 1;
			return (hash === PASSWORD_HASH && plain === PASSWORD) || (hash === PIN_HASH && plain === PIN);
		},
		hashPassword: async () => PASSWORD_HASH,
	};
	reasons = () => this.rows.map((row) => (row.metadata as { reason: string }).reason).sort();
}

/** One API copy's AuthService. */
const authCopy = (seen: Seen) =>
	new AuthService(
		config,
		seen.hasher as never,
		{ findAuthStateById: async (id: string) => ({ id, passwordHash: PASSWORD_HASH }) } as never,
		new MongoAdminUserAuthRepository(),
		{} as never,
		{ findById: async (id: string) => ({ id }) } as never,
		{} as never,
		{} as never,
		{} as never,
		new MongoAuthRateLimitRepository(),
		{} as never,
		{} as never,
		{} as never,
		{} as never,
		new LibphonenumberPhoneCodes(),
		seen.audit as never,
	);

/** One API copy's admin sign-in routes. */
const signInCopy = (seen: Seen) =>
	new AdminAuthController(
		authCopy(seen),
		{
			establish: async () => ({ session: { audience: 'admin', expiresAt: 'e', absoluteExpiresAt: 'a' } }),
		} as never,
		{} as never,
		{} as never,
		{} as never,
		config,
		{} as never,
		seen.audit as never,
	);

const reply = { setCookie: () => reply, header: () => reply } as never;
const request = (ip: string, cookies: Record<string, string> = {}) => ({ ip, cookies, headers: {} }) as never;

/** The cookie a browser holds once the person has signed in on it. */
function browserOf(adminUserId: string): Record<string, string> {
	const cookies: Record<string, string> = {};
	const keep = { setCookie: (name: string, value: string) => (cookies[name] = value) };
	rememberDevice(request('192.0.2.1'), keep as never, config, adminUserId);
	return cookies;
}

async function operator(): Promise<{ id: string; email: string }> {
	const id = `adm_${randomUUID()}`;
	const email = `${id}@example.test`;
	await AdminUserModel.create({ _id: id, email, displayName: 'A', role: 'staff', status: 'active' } as never);
	const accounts = new MongoAdminUserAuthRepository();
	await accounts.setPasswordHash(id, PASSWORD_HASH);
	await accounts.setPinHash(id, PIN_HASH);
	return { id, email };
}

const tryFrom = (device: string) => ({ device, ip: '192.0.2.1', userAgent: undefined, requestId: null });
const proveOnCopy = (seen: Seen, id: string, password: string, device: string) =>
	new AdminSecurityService(authCopy(seen), {} as never, seen.audit as never, {} as never).confirmCurrentPassword(
		id,
		password,
		tryFrom(device),
	);
const refusedWith = (answers: readonly { ok: boolean; error?: unknown }[], status: number) =>
	answers.filter(({ error }) => error instanceof HttpException && error.getStatus() === status).length;

describe.runIf(hasMongoEnv())('every check of a current password takes a try first (rs0)', () => {
	beforeAll(async () => {
		await connectMongo();
		await getMongoose().connection.db?.dropDatabase();
		await Promise.all([AuthRateLimitModel.syncIndexes(), AdminUserModel.syncIndexes()]);
	}, 180_000);

	afterAll(async () => {
		await getMongoose().connection.db?.dropDatabase();
		await disconnectMongo();
	}, 180_000);

	it('looks at exactly the limit of thirty wrong passwords sent together from one open screen', async () => {
		const seen = new Seen();
		const { id } = await operator();
		const max = limitOf('admin_known_device');

		const answers = await raceAtOnce(30, (index) => proveOnCopy(seen, id, `guess-${index}`, 'dev_1'));

		expect(seen.passwords).toBe(max);
		expect(refusedWith(answers, 403)).toBe(max);
		expect(refusedWith(answers, 429)).toBe(30 - max);
		// Every wrong password is a row; the twenty that were not looked at are one.
		expect(seen.reasons()).toEqual(['too_many_attempts', ...Array<string>(max).fill('wrong_password')]);
		// The right password waits like any other now, and another browser of theirs is not touched.
		await expect(proveOnCopy(seen, id, PASSWORD, 'dev_1')).rejects.toBeInstanceOf(HttpException);
		await expect(proveOnCopy(seen, id, PASSWORD, 'dev_2')).resolves.toBeUndefined();
	}, 240_000);

	it('gives the last try to one of two sent at the same moment, admin and shop, every time', async () => {
		for (let round = 0; round < ROUNDS; round += 1) {
			const seen = new Seen();
			const id = `adm_${randomUUID()}`;
			const customer = `cus_${randomUUID()}`;
			for (let used = 1; used < limitOf('admin_known_device'); used += 1)
				await authCopy(seen).reserveRateLimitAttempt('admin_known_device', `${id}:dev_1`);
			for (let used = 1; used < limitOf('step_up'); used += 1)
				await authCopy(seen).reserveRateLimitAttempt('step_up', customer);

			const admin = await raceAtOnce(2, () => proveOnCopy(seen, id, 'guess', 'dev_1'));
			expect([refusedWith(admin, 403), refusedWith(admin, 429)]).toEqual([1, 1]);

			seen.passwords = 0;
			const shop = await raceAtOnce(2, () => authCopy(seen).assertStepUp(customer, { password: 'guess' }));
			expect(seen.passwords).toBe(1);
			expect(refusedWith(shop, 429)).toBe(1);
		}
	}, 240_000);

	it('looks at exactly the limit of thirty step-ups sent together, and a right one gives the tries back', async () => {
		const seen = new Seen();
		const id = `cus_${randomUUID()}`;
		const max = limitOf('step_up');
		await authCopy(seen).assertStepUp(id, { password: PASSWORD });
		seen.passwords = 0;

		const answers = await raceAtOnce(30, (index) =>
			authCopy(seen).assertStepUp(id, { password: `guess-${index}` }),
		);

		expect(seen.passwords).toBe(max);
		expect(refusedWith(answers, 429)).toBe(30 - max);
		expect(seen.reasons()).toEqual(['too_many_attempts', ...Array<string>(max).fill('wrong_password')]);
	}, 240_000);

	it('lets a person in on a browser they have signed in on, however many guesses strangers send', async () => {
		for (let round = 0; round < ROUNDS; round += 1) {
			const seen = new Seen();
			const { id, email } = await operator();
			const cookies = browserOf(id);
			const guesses = 12;
			// The person's own right password, sent in the middle of the strangers' guesses.
			const answers = await raceAtOnce(guesses + 1, (index) =>
				index === 6
					? signInCopy(seen).login(
							{ identifier: email, password: PASSWORD } as never,
							request('192.0.2.1', cookies),
							reply,
						)
					: signInCopy(seen).login(
							{ identifier: email, password: `guess-${index}` } as never,
							request(`198.51.100.${index}`),
							reply,
						),
			);
			expect(answers.map((answer) => answer.ok)).toEqual(answers.map((_answer, index) => index === 6));
			// For everybody else the account's tries are spent: not even the right password signs in.
			await expect(
				signInCopy(seen).login(
					{ identifier: email, password: PASSWORD } as never,
					request('203.0.113.9'),
					reply,
				),
			).rejects.toBeInstanceOf(HttpException);
		}
	}, 240_000);

	it('keeps a PIN locked for strangers, and open where the person has signed in', async () => {
		for (let round = 0; round < ROUNDS; round += 1) {
			const seen = new Seen();
			const { id, email } = await operator();
			await raceAtOnce(8, (index) =>
				signInCopy(seen).pinLogin(
					{ identifier: email, pin: `11111${index}` } as never,
					request(`198.51.100.${index}`),
					reply,
				),
			);
			expect(seen.pins).toBe(5);
			const signIn = (cookies: Record<string, string>) =>
				signInCopy(seen).pinLogin(
					{ identifier: email, pin: PIN } as never,
					request('192.0.2.1', cookies),
					reply,
				);
			await expect(signIn(browserOf(id))).resolves.toMatchObject({ user: { id } });
			// Signing in there did not lift the lock that holds the strangers off.
			await expect(signIn({})).rejects.toBeInstanceOf(HttpException);
		}
	}, 240_000);

	it('looks at exactly five of thirty wrong PINs from one browser, then locks PIN use there', async () => {
		const seen = new Seen();
		const { id } = await operator();
		const account = await new MongoAdminUserAuthRepository().findAuthStateById(id);
		const answers = await raceAtOnce(30, (index) =>
			authCopy(seen).verifyAdminPin(account, `1111${10 + index}`, true, 'dev_1'),
		);
		expect(seen.pins).toBe(5);
		expect(answers.filter((answer) => answer.ok && answer.value === 'invalid')).toHaveLength(4);
		expect(await authCopy(seen).verifyAdminPin(account, PIN, true, 'dev_1')).toBe('locked');
		// The lock runs from the fifth try: it holds after the count's own window is over.
		await AuthRateLimitModel.updateOne(
			{ _id: `identifier:admin_known_device_pin:${authCopy(seen).hash(`${id}:dev_1`)}` },
			{ $set: { expiresAt: new Date(Date.now() - 1000) } },
		);
		expect(await authCopy(seen).verifyAdminPin(account, PIN, true, 'dev_1')).toBe('locked');
		// The right password ends it.
		await authCopy(seen).clearDevicePinTries(id, 'dev_1');
		expect(await authCopy(seen).verifyAdminPin(account, PIN, true, 'dev_1')).toBe('ok');
	}, 240_000);
});
