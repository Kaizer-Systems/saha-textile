import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';

import { UnauthorizedException } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	AuditLogModel,
	AuthRateLimitModel,
	AuthSessionModel,
	CustomerModel,
	MongoAdminUserAuthRepository,
	MongoAuthIdentityRepository,
	MongoAuthSessionRepository,
	MongoCustomerAuthRepository,
	MongoEmailVerificationTokenRepository,
	MongoPasswordResetTokenRepository,
} from '@saha-textile/adapters-db-mongo';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { AdminUsersService } from '../src/admin/admin-users.service';
import { CustomerLifecycleService } from '../src/admin/customer-lifecycle.service';
import { AdminAuthController } from '../src/auth/admin-auth.controller';
import { AuthService } from '../src/auth/auth.service';
import { OAuthService } from '../src/auth/oauth.service';
import { SessionService } from '../src/auth/session.service';
import { StorefrontAuthController } from '../src/auth/storefront-auth.controller';
import { addStaff, bootOn, canRun, OWNER_ID, service, shutDown } from './accuracy/boot';
import { nothingOfItStays } from './accuracy/line-with-step';

/**
 * A sign-in that was right a moment ago, and an account that changes in that moment. A new password, a switch-off and a
 * deletion end the sign-ins there are; one whose password, PIN, code or provider was checked just before must not be
 * saved just after. Every way in, in the shop and the admin, on the whole API and the replica set.
 *
 *   MONGODB_URI=... MONGODB_DB_NAME=saha_textile_sign_in_race_test RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/sign-in-race-replica-set.test.ts
 */
const DATABASE = 'saha_textile_sign_in_race_test';
const HOUR_MS = 3_600_000;
const OLD_PASSWORD = 'the-old-harbour-tram-4';
const NEW_PASSWORD = 'a-new-harbour-tram-19';
const PIN = '482916';
const LINK = 'the link of an email';

type Audience = 'storefront' | 'admin';
interface Person {
	id: string;
	email: string;
}

const later = (ms: number) => new Date(Date.now() + ms).toISOString();
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe.skipIf(!canRun())('a sign-in and a change of the account at one moment', { timeout: 120_000 }, () => {
	let app: NestFastifyApplication;
	const customers = new MongoCustomerAuthRepository();
	const staff = new MongoAdminUserAuthRepository();
	const reply = { setCookie: () => reply, clearCookie: () => reply, header: () => reply } as never;
	const request = () =>
		({ ip: `10.2.${Math.floor(Math.random() * 250)}.7`, cookies: {}, headers: {}, query: {} }) as never;
	const actor = { actorUserId: OWNER_ID, requestId: null };
	let hash: { password: string; pin: string };

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		const auth = service(app, AuthService);
		hash = { password: await auth.hashPassword(OLD_PASSWORD), pin: await auth.hashPassword(PIN) };
	}, 240_000);
	beforeEach(() => {
		// What the code and the provider answer is proved elsewhere; here both have just said yes.
		vi.spyOn(service(app, AuthService), 'tryOtp').mockImplementation(async ({ identifier }) => ({
			userId: (await customers.findAuthStateByIdentifier(identifier))?.id ?? null,
		}));
		vi.spyOn(service(app, OAuthService), 'verify').mockImplementation(async ({ credential }) => ({
			identity: { provider: 'google', subject: credential } as never,
			guestCartId: null,
		}));
	});
	afterEach(() => vi.restoreAllMocks());
	afterAll(() => shutDown(app));

	async function shopper(over: object = {}): Promise<Person> {
		const id = `cus_${randomUUID()}`;
		const email = `${id}@example.test`;
		await CustomerModel.create({ _id: id, email, emailVerified: true, displayName: 'Ananya Das', ...over });
		await customers.setPasswordHash(id, hash.password);
		await new MongoAuthIdentityRepository().link({
			...{ id: `aid_${id}`, subjectType: 'customer', subjectId: id, provider: 'google', providerSubject: id },
			...{ email, emailVerified: true, linkedAt: later(0), lastLoginAt: null },
		} as never);
		return { id, email };
	}
	async function operator(): Promise<Person> {
		const id = `adm_${randomUUID()}`;
		await addStaff(app, id, 'Tuli', [], []);
		await staff.setPasswordHash(id, hash.password);
		await staff.setPinHash(id, hash.pin);
		return { id, email: `${id}@example.test` };
	}
	const live = (me: Person) => AuthSessionModel.countDocuments({ userId: me.id, revokedAt: null });

	const shop = () => service(app, StorefrontAuthController);
	const office = () => service(app, AdminAuthController);
	const WAYS: [name: string, audience: Audience, open: (me: Person) => Promise<unknown>][] = [
		[
			'a password in the shop',
			'storefront',
			(me) => shop().login({ identifier: me.email, password: OLD_PASSWORD } as never, request(), reply),
		],
		[
			'an emailed code',
			'storefront',
			(me) => shop().verifyOtp({ identifier: me.email, code: '135790' } as never, request(), reply),
		],
		[
			'Google',
			'storefront',
			(me) => shop().verifyGoogle({ stateId: 'state', credential: me.id } as never, request(), reply),
		],
		[
			LINK,
			'storefront',
			async (me) => {
				const token = randomUUID();
				await new MongoEmailVerificationTokenRepository().create({
					...{ id: `evt_${randomUUID()}`, userId: me.id, emailNormalized: me.email, consumedAt: null },
					tokenHash: service(app, AuthService).hash(token),
					...{ createdAt: later(0), expiresAt: later(HOUR_MS), usableUntil: later(HOUR_MS) },
				});
				return shop().verifyEmail({ token }, request(), reply);
			},
		],
		[
			'a password in the admin',
			'admin',
			(me) => office().login({ identifier: me.email, password: OLD_PASSWORD } as never, request(), reply),
		],
		['a PIN', 'admin', (me) => office().pinLogin({ identifier: me.email, pin: PIN } as never, request(), reply)],
	];
	const personOf = (audience: Audience) => (audience === 'admin' ? operator() : shopper());

	async function reset(me: Person, audience: Audience): Promise<void> {
		const token = `${randomUUID()}${randomUUID()}`;
		const auth = service(app, AuthService);
		await new MongoPasswordResetTokenRepository().create({
			...{ id: `prt_${randomUUID()}`, userId: me.id, tokenHash: auth.hash(token), audience, sentTo: me.email },
			...{ ipHash: null, userAgentHash: null, createdAt: later(0), expiresAt: later(HOUR_MS), consumedAt: null },
			...{ purpose: 'password_reset', channel: null, usableUntil: null },
		});
		expect(await auth.completePasswordReset(token, NEW_PASSWORD, audience)).toEqual({ userId: me.id });
	}
	const endAccount = (me: Person, audience: Audience): Promise<unknown> =>
		audience === 'admin'
			? service(app, AdminUsersService).setStatus(OWNER_ID, me.id, 'disabled', 'left', null)
			: service(app, CustomerLifecycleService).softDelete(me.id, actor);

	/** Runs `meanwhile` once, between the check of a sign-in and the save of its session. */
	function betweenCheckAndSave(meanwhile: () => Promise<unknown>): void {
		const establish = SessionService.prototype.establish;
		let ran = false;
		vi.spyOn(service(app, SessionService), 'establish').mockImplementation(async function (
			this: SessionService,
			input,
		) {
			if (!ran) {
				ran = true;
				await meanwhile();
			}
			return establish.call(this, input);
		});
	}

	describe.each(WAYS)('%s', (name, audience, open) => {
		it('opens a session, more than one at once too', async () => {
			const me = await personOf(audience);
			const both = await raceAtOnce(2, () => open(me));
			expect(both.filter(({ ok }) => !ok)).toEqual([]);
			expect(await live(me)).toBe(2);
		});

		it('opens nothing once a new password was saved since the check', async () => {
			const me = await personOf(audience);
			betweenCheckAndSave(() => reset(me, audience));
			await expect(open(me)).rejects.toBeInstanceOf(UnauthorizedException);
			expect(await live(me)).toBe(0);
		});

		it('opens nothing once the account was switched off or deleted since the check', async () => {
			const me = await personOf(audience);
			betweenCheckAndSave(() => endAccount(me, audience));
			await expect(open(me)).rejects.toBeInstanceOf(UnauthorizedException);
			expect(await live(me)).toBe(0);
		});

		it('is ended by a new password that is saved while the session is being saved', async () => {
			const me = await personOf(audience);
			const create = MongoAuthSessionRepository.prototype.create;
			const elsewhere = AsyncLocalStorage.snapshot();
			let resetting: Promise<void> = Promise.resolve();
			vi.spyOn(MongoAuthSessionRepository.prototype, 'create').mockImplementationOnce(async function (
				this: MongoAuthSessionRepository,
				session,
			) {
				resetting = elsewhere(() => reset(me, audience));
				await wait(1_000);
				return create.call(this, session);
			});
			await open(me);
			await resetting;
			expect(await live(me)).toBe(0);
		});

		// A link proves the address when it is opened, so one opened after the new password signs in rightly.
		it.skipIf(name === LINK)('waits for a new password that is being saved, and is refused', async () => {
			const me = await personOf(audience);
			const revoke = MongoAuthSessionRepository.prototype.revokeAllForUser;
			const elsewhere = AsyncLocalStorage.snapshot();
			let opening: Promise<unknown> = Promise.resolve();
			vi.spyOn(MongoAuthSessionRepository.prototype, 'revokeAllForUser').mockImplementationOnce(async function (
				this: MongoAuthSessionRepository,
				...args
			) {
				opening = elsewhere(() => open(me).catch((error: unknown) => error));
				await wait(1_000);
				return revoke.apply(this, args);
			});
			await reset(me, audience);
			expect(await opening).toBeInstanceOf(UnauthorizedException);
			expect(await live(me)).toBe(0);
		});
	});

	it('twenty sign-ins of one account at once all open a session', async () => {
		for (const audience of ['storefront', 'admin'] as const) {
			const me = await personOf(audience);
			const state = await (audience === 'admin' ? staff : customers).findAuthStateById(me.id);
			const user = { id: me.id, role: null, tokenVersion: state?.tokenVersion ?? -1, permissionsVersion: 0 };
			const all = await raceAtOnce(20, () =>
				service(app, SessionService).establish({ user, audience, request: request(), reply }),
			);
			expect(all.filter(({ ok }) => !ok)).toEqual([]);
			expect(await live(me)).toBe(20);
		}
	});

	it('a refused sign-in with the old password leaves the PIN suspended, and its line says it failed', async () => {
		const me = await operator();
		betweenCheckAndSave(() => reset(me, 'admin'));
		const [, , open] = WAYS[4] as (typeof WAYS)[number];
		await expect(open(me)).rejects.toThrow('Invalid credentials');
		expect((await staff.findAuthStateById(me.id))?.pinRevalidationRequiredAt).not.toBeNull();
		const lines = await AuditLogModel.find({ action: /^signin\./, entityId: me.id }).lean();
		expect(lines.map(({ action }) => action)).toEqual(['signin.failed']);
	});

	it('the session, the time of the sign-in and its line are saved together', async () => {
		const me = await operator();
		const [, , open] = WAYS[4] as (typeof WAYS)[number];
		await nothingOfItStays([MongoAdminUserAuthRepository.prototype, 'recordSuccessfulLogin'], () => open(me), [
			AuthRateLimitModel,
		]);
		await open(me);
		expect(await live(me)).toBe(1);
		const buyer = await shopper();
		const [, , enter] = WAYS[0] as (typeof WAYS)[number];
		await nothingOfItStays([MongoCustomerAuthRepository.prototype, 'recordSuccessfulLogin'], () => enter(buyer), [
			AuthRateLimitModel,
		]);
		await enter(buyer);
		expect((await CustomerModel.findById(buyer.id).lean())?.lastLoginAt).toBeInstanceOf(Date);
	});

	it('an account saved before the version was kept signs in, and its last change keeps its day', async () => {
		const me = await shopper();
		await CustomerModel.collection.updateOne({ _id: me.id as never }, { $unset: { tokenVersion: 1 } });
		const before = await CustomerModel.findById(me.id).lean();
		expect(await customers.holdForSignIn(me.id, 0)).toBe(true);
		expect(await customers.holdForSignIn(me.id, 1)).toBe(false);
		expect((await CustomerModel.findById(me.id).lean())?.updatedAt).toEqual(before?.updatedAt);
	});
});
