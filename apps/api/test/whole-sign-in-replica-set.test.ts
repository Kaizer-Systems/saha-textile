import { randomUUID } from 'node:crypto';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	AdminUserModel,
	AuditLogModel,
	AuthSessionModel,
	CartModel,
	CustomerModel,
	MongoAdminUserAuthRepository,
	MongoAuditLogRepository,
	MongoAuthIdentityRepository,
	MongoAuthSessionRepository,
	MongoCartRepository,
	MongoCustomerAuthRepository,
	MongoEmailVerificationTokenRepository,
	MongoLegalPageRepository,
	MongoMarketingConsentRepository,
	MongoPasswordResetTokenRepository,
	MongoPendingContactChangeRepository,
	MongoPendingSignupRepository,
	OtpChallengeModel,
	PendingSignupModel,
} from '@saha-textile/adapters-db-mongo';
import { Cart } from '@saha-textile/contracts';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { AdminUsersService } from '../src/admin/admin-users.service';
import { CustomerLifecycleService } from '../src/admin/customer-lifecycle.service';
import { ActivationService } from '../src/auth/activation.service';
import { AdminAuthController } from '../src/auth/admin-auth.controller';
import { AuthService } from '../src/auth/auth.service';
import type { AuthenticatedPrincipal } from '../src/auth/session.guard';
import { SessionService } from '../src/auth/session.service';
import { StorefrontAuthController } from '../src/auth/storefront-auth.controller';
import { CartController } from '../src/cart/cart.controller';
import { CartService } from '../src/cart/cart.service';
import { cookieNames } from '../src/common/cookies';
import { APP_CONFIG, type AppConfig } from '../src/config/app-config';
import { MarketingConsentService } from '../src/consent/marketing-consent.service';
import { StorefrontContactController } from '../src/storefront/storefront-contact.controller';
import { addStaff, bootOn, canRun, OWNER_ID, service, shutDown } from './accuracy/boot';
import { nothingOfItStays } from './accuracy/line-with-step';

/**
 * Whoever can sign in, changed whole or not at all, on the whole API and the replica set. A server that stops between
 * two saves of such a change leaves everything as it was: the link still opens, the old password still counts, nobody
 * who should be signed out stays signed in beside a new password, address or status.
 *
 *   MONGODB_URI=... MONGODB_DB_NAME=saha_textile_whole_sign_in_test RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/whole-sign-in-replica-set.test.ts
 */
const DATABASE = 'saha_textile_whole_sign_in_test';
const HOUR_MS = 3_600_000;
const OLD_PASSWORD = 'the-old-harbour-tram-4';
const NEW_PASSWORD = 'a-new-harbour-tram-19';

const later = (ms: number) => new Date(Date.now() + ms).toISOString();
const newPhone = () => `+9198${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;

describe.skipIf(!canRun())('a change of who can sign in is one step', { timeout: 120_000 }, () => {
	let app: NestFastifyApplication;
	const customers = new MongoCustomerAuthRepository();
	const staff = new MongoAdminUserAuthRepository();
	const reply = { setCookie: () => reply, clearCookie: () => reply, header: () => reply } as never;
	const request = (body: Record<string, unknown> = {}) =>
		({ ip: `10.1.${Math.floor(Math.random() * 250)}.7`, cookies: {}, headers: {}, query: {}, ...body }) as never;

	beforeAll(async () => {
		app = await bootOn(DATABASE);
	}, 240_000);
	afterEach(() => vi.restoreAllMocks());
	afterAll(() => shutDown(app));

	/** A shopper, signed in on this browser and on another. */
	async function shopper(over: Record<string, unknown> = {}) {
		const id = `cus_${randomUUID()}`;
		const [email, phone] = [`${id}@example.test`, newPhone()];
		await CustomerModel.create({
			_id: id,
			email,
			emailVerified: true,
			phone,
			phoneVerified: true,
			displayName: 'Ananya Das',
			status: 'active',
			tokenVersion: 0,
			...over,
		});
		await customers.setPasswordHash(id, await service(app, AuthService).hashPassword(OLD_PASSWORD));
		return { id, email, phone, here: await signedIn(id, 'storefront'), there: await signedIn(id, 'storefront') };
	}

	async function signedIn(userId: string, audience: 'storefront' | 'admin'): Promise<string> {
		const id = `ses_${randomUUID()}`;
		await AuthSessionModel.create({
			_id: id,
			userId,
			audience,
			refreshTokenHash: `refresh-${id}`,
			refreshFamilyId: `fam_${id}`,
			csrfSecretHash: `csrf-${id}`,
			device: { label: 'Phone', userAgentHash: 'ua' },
			createdAt: new Date(),
			lastSeenAt: new Date(),
			expiresAt: new Date(Date.now() + HOUR_MS),
			absoluteExpiresAt: new Date(Date.now() + 24 * HOUR_MS),
			revokedAt: null,
		});
		return id;
	}
	const live = async (userId: string) =>
		(await AuthSessionModel.find({ userId, revokedAt: null }).sort({ _id: 1 }).lean()).map((one) =>
			String(one._id),
		);

	const person = (userId: string, sessionId: string) =>
		({ userId, sessionId, audience: 'storefront', role: null, permissions: [] }) as never as AuthenticatedPrincipal;
	const here = (me: { id: string; here: string }) => person(me.id, me.here);

	/** Whether the account's password is this one. */
	const passwordIs = (state: Parameters<AuthService['verifyPassword']>[0], plain: string) =>
		service(app, AuthService).verifyPassword(state, plain);

	/** A link as it lies in a mailbox: its token, and the row that knows its hash. */
	async function link(
		userId: string,
		kind: { audience?: 'storefront' | 'admin'; purpose?: 'password_reset' | 'activation'; sentTo: string },
	): Promise<string> {
		const token = `${randomUUID()}${randomUUID()}`.replace(/-/g, '');
		await new MongoPasswordResetTokenRepository().create({
			id: `prt_${randomUUID()}`,
			userId,
			tokenHash: service(app, AuthService).hash(token),
			audience: kind.audience ?? 'storefront',
			ipHash: null,
			userAgentHash: null,
			createdAt: later(0),
			expiresAt: later(HOUR_MS),
			consumedAt: null,
			purpose: kind.purpose ?? 'password_reset',
			channel: kind.purpose === 'activation' ? 'email' : null,
			sentTo: kind.sentTo,
			usableUntil: null,
		});
		return token;
	}

	/** The pages a shopper accepts with a new account. */
	async function pagesToAccept(): Promise<void> {
		for (const slug of ['terms-conditions', 'privacy-policy'] as const)
			await new MongoLegalPageRepository().createIfMissing({
				slug,
				title: { en: 'Terms' },
				content: { en: '<p>Terms</p>' },
				metaTitle: {},
				metaDescription: {},
				metaImageAssetId: null,
				metaImageVersionId: null,
				version: 1,
				updatedAt: later(0),
				updatedBy: null,
			});
	}

	/** A sign-up whose email and phone are both proved, in the browser that holds its cookie. */
	async function signup(value: { email: string; phone: string }) {
		const proved = (of: string) => ({ value: of, verified: true, locked: false, sends: 1, lastSentAt: later(0) });
		const sessionKey = `psk_${randomUUID()}`;
		await new MongoPendingSignupRepository().start({
			id: `psu_${randomUUID()}`,
			sessionKey,
			origin: 'password',
			email: proved(value.email),
			phone: proved(value.phone),
			displayName: 'Asha Sen',
			marketingOptIn: false,
			guestCartId: null,
			provider: null,
			providerSubject: null,
			createdAt: later(0),
			expiresAt: later(HOUR_MS),
			absoluteExpiresAt: later(HOUR_MS),
		});
		const cookie = cookieNames(app.get<AppConfig>(APP_CONFIG, { strict: false })).signup;
		return {
			request: request({ cookies: { [cookie]: sessionKey } }),
			open: async () => (await PendingSignupModel.countDocuments({ sessionKey })) === 1,
		};
	}

	describe('a sign-up', () => {
		const accept = { termsAccepted: true, offers: true, password: NEW_PASSWORD } as never;
		const newcomer = () => ({ email: `new-${randomUUID()}@example.test`, phone: newPhone() });

		it('spends its codes with the account they make, and a stop leaves Sign Up to be pressed again', async () => {
			await pagesToAccept();
			const who = newcomer();
			const mine = await signup(who);
			const press = () => service(app, StorefrontAuthController).finaliseSignup(accept, mine.request, reply);
			await nothingOfItStays([MongoCustomerAuthRepository.prototype, 'setPasswordHash'], press);
			await nothingOfItStays([MongoMarketingConsentRepository.prototype, 'save'], press);
			expect(await mine.open()).toBe(true);

			const { user } = await press();
			expect(user.email).toBe(who.email);
			expect(await mine.open()).toBe(false);
			expect(await live(user.id)).toHaveLength(1);
			expect(await passwordIs(await customers.findAuthStateById(user.id), NEW_PASSWORD)).toBe(true);
			expect(await service(app, MarketingConsentService).offersOf(user.id)).toEqual({ email: true, sms: true });
			await expect(press()).rejects.toMatchObject({ status: 400 });
			expect(await CustomerModel.countDocuments({ email: who.email })).toBe(1);
		});

		it('that finds an account spends its code with the session, once for two presses', async () => {
			const me = await shopper();
			const mine = await signup({ email: me.email, phone: newPhone() });
			const press = () =>
				service(app, StorefrontAuthController).signInFromSignup({ field: 'email' }, mine.request, reply);
			await nothingOfItStays([MongoAuthSessionRepository.prototype, 'create'], press);
			await nothingOfItStays([MongoPendingSignupRepository.prototype, 'consume'], press);
			expect(await mine.open()).toBe(true);

			const presses = await raceAtOnce(2, press);
			expect(presses.filter((one) => one.ok)).toHaveLength(1);
			expect(await live(me.id)).toHaveLength(3);
			expect(await mine.open()).toBe(false);
		});
	});

	describe('a new password from a link', () => {
		it('in the shop: link, password and sessions together, and the same link works after a stop', async () => {
			const me = await shopper();
			const token = await link(me.id, { sentTo: me.email });
			const reset = () =>
				service(app, StorefrontAuthController).resetPassword(
					{ token, newPassword: NEW_PASSWORD } as never,
					request(),
					reply,
				);
			await nothingOfItStays([MongoCustomerAuthRepository.prototype, 'setPasswordHash'], reset);
			await nothingOfItStays([MongoAuthSessionRepository.prototype, 'revokeAllForUser'], reset);
			expect(await live(me.id)).toHaveLength(2);

			await reset();
			const after = await customers.findAuthStateById(me.id);
			expect(await passwordIs(after, NEW_PASSWORD)).toBe(true);
			expect(await live(me.id)).toEqual([]);
			await expect(reset()).rejects.toMatchObject({ status: 401 });
		});

		it('in the admin: the PIN is held back with it', async () => {
			const id = `adm_${randomUUID()}`;
			await addStaff(app, id, 'Riya', [], []);
			await staff.setPasswordHash(id, await service(app, AuthService).hashPassword(OLD_PASSWORD));
			await staff.setPinHash(id, 'the-hash-of-a-pin');
			await signedIn(id, 'admin');
			const token = await link(id, { audience: 'admin', sentTo: `${id}@example.test` });
			const reset = () =>
				service(app, AdminAuthController).resetPassword({ token, newPassword: NEW_PASSWORD } as never, reply);
			await nothingOfItStays([MongoAdminUserAuthRepository.prototype, 'setPinRevalidationRequired'], reset);
			await nothingOfItStays([MongoAuthSessionRepository.prototype, 'revokeAllForUser'], reset);

			await reset();
			const after = await staff.findAuthStateById(id);
			expect(await passwordIs(after, NEW_PASSWORD)).toBe(true);
			expect(after).toMatchObject({
				pinHash: 'the-hash-of-a-pin',
				pinRevalidationRequiredAt: expect.any(String),
			});
			expect(await live(id)).toEqual([]);
		});

		it('turns on an account staff made, in the step that sets its first password', async () => {
			const me = await shopper({ status: 'pending', emailVerified: false });
			const token = await link(me.id, { sentTo: me.email });
			const activate = () => service(app, AuthService).activateCustomer(token, NEW_PASSWORD);
			await nothingOfItStays([MongoCustomerAuthRepository.prototype, 'activatePending'], activate);
			await nothingOfItStays([MongoCustomerAuthRepository.prototype, 'markEmailVerified'], activate);

			expect(await activate()).toEqual({ userId: me.id });
			expect(await CustomerModel.findById(me.id).lean()).toMatchObject({
				...{ status: 'active', emailVerified: true, activatedAt: expect.any(Date) },
			});
			expect(await passwordIs(await customers.findAuthStateById(me.id), NEW_PASSWORD)).toBe(true);
			expect(await activate()).toBeNull();
		});

		it('is set once when the link is used four times at that moment', async () => {
			const me = await shopper();
			const token = await link(me.id, { sentTo: me.email });
			const versionBefore = (await customers.findAuthStateById(me.id))!.tokenVersion;
			const uses = await raceAtOnce(4, () =>
				service(app, AuthService).completePasswordReset(token, NEW_PASSWORD, 'storefront'),
			);
			expect(uses.map((one) => one.ok && one.value).filter(Boolean)).toEqual([{ userId: me.id }]);
			expect((await customers.findAuthStateById(me.id))!.tokenVersion).toBe(versionBefore + 1);
		});

		it('leaves a link used that was opened on the wrong page, or whose address the account has left', async () => {
			const me = await shopper();
			const auth = service(app, AuthService);
			for (const [token, page] of [
				[await link(me.id, { sentTo: me.email }), 'admin'],
				[await link(me.id, { sentTo: 'left@example.test' }), 'storefront'],
			] as const) {
				expect(await auth.completePasswordReset(token, NEW_PASSWORD, page)).toBeNull();
				const row = await new MongoPasswordResetTokenRepository().findByHash(auth.hash(token));
				expect(row?.consumedAt).toEqual(expect.any(String));
			}
			expect(await live(me.id)).toHaveLength(2);
		});
	});

	describe('a link that proves an address', () => {
		it('"verify your email" can be opened again when the mark was not saved', async () => {
			const me = await shopper({ emailVerified: false });
			const auth = service(app, AuthService);
			const token = randomUUID();
			await new MongoEmailVerificationTokenRepository().create({
				id: `evt_${randomUUID()}`,
				userId: me.id,
				emailNormalized: me.email,
				tokenHash: auth.hash(token),
				createdAt: later(0),
				expiresAt: later(HOUR_MS),
				consumedAt: null,
				usableUntil: later(HOUR_MS),
			});
			const open = () => service(app, ActivationService).verifyEmail(token);
			await nothingOfItStays([MongoCustomerAuthRepository.prototype, 'markEmailVerified'], open);
			expect(await open()).toEqual({ userId: me.id });
			expect((await customers.findAuthStateById(me.id))?.emailVerified).toBe(true);
		});

		it('activates the account together with the password typed there', async () => {
			const me = await shopper({ status: 'pending', emailVerified: false });
			const token = await link(me.id, { purpose: 'activation', sentTo: me.email });
			await pagesToAccept();
			const activate = () =>
				service(app, ActivationService).activate(
					{
						token,
						termsAccepted: true,
						offers: true,
						password: NEW_PASSWORD,
						passwordConfirm: NEW_PASSWORD,
					},
					{ locale: 'en' },
				);
			await nothingOfItStays([MongoCustomerAuthRepository.prototype, 'setPasswordHash'], activate);
			expect(await activate()).toEqual({ userId: me.id });
			const after = await customers.findAuthStateById(me.id);
			expect(after).toMatchObject({ status: 'active', emailVerified: true });
			expect(await passwordIs(after, NEW_PASSWORD)).toBe(true);
			expect(await service(app, MarketingConsentService).offersOf(me.id)).toEqual({ email: true, sms: true });
		});
	});

	describe('a shopper’s own change', () => {
		it('of the password signs the other device out with it, never this one', async () => {
			const me = await shopper();
			const change = () =>
				service(app, StorefrontAuthController).setPassword(
					{ newPassword: NEW_PASSWORD, password: OLD_PASSWORD } as never,
					here(me),
				);
			await nothingOfItStays([MongoAuthSessionRepository.prototype, 'revokeOthers'], change);
			await change();
			expect(await passwordIs(await customers.findAuthStateById(me.id), NEW_PASSWORD)).toBe(true);
			expect(await live(me.id)).toEqual([me.here]);
		});

		it('of the email signs the other device out with it', async () => {
			const me = await shopper();
			const auth = service(app, AuthService);
			const wanted = `new-${me.email}`;
			await new MongoPendingContactChangeRepository().start({
				id: `pcc_${randomUUID()}`,
				customerId: me.id,
				field: 'email',
				newValue: wanted,
				sends: 1,
				lastSentAt: later(0),
				createdAt: later(0),
				expiresAt: later(HOUR_MS),
				absoluteExpiresAt: later(HOUR_MS),
			});
			// The code itself is tried and used before the step: a wrong one must count as a try.
			vi.spyOn(auth, 'tryOtp').mockResolvedValue({ userId: me.id });
			const confirm = () =>
				service(app, StorefrontContactController).confirm({ code: '135790' }, here(me), request(), reply);
			await nothingOfItStays([MongoAuthSessionRepository.prototype, 'revokeOthers'], confirm, [
				OtpChallengeModel,
			]);
			expect((await confirm()).email).toBe(wanted);
			expect(await live(me.id)).toEqual([me.here]);
		});
	});

	it('a sign-out in the admin ends the session with its record, or neither', async () => {
		const id = `adm_${randomUUID()}`;
		await addStaff(app, id, 'Mitali', [], []);
		const cookies: Record<string, string> = {};
		const browser = {
			...{ header: () => browser, clearCookie: () => browser },
			setCookie: (name: string, value: string) => ((cookies[name] = value), browser),
		} as never;
		const sent = () => request({ cookies, cookieAudience: 'admin', headers: { 'user-agent': 'Chrome' } });
		const { session } = await service(app, SessionService).establish({
			user: { id, role: 'staff', tokenVersion: 0, permissionsVersion: 0 },
			...{ audience: 'admin' as const, reply: browser, request: sent() },
		});
		const signOut = () => service(app, AdminAuthController).logout(sent(), reply);
		await nothingOfItStays([MongoAuditLogRepository.prototype, 'append'], signOut);
		expect(await live(id)).toEqual([session.id]);
		await signOut();
		expect(await live(id)).toEqual([]);
		expect(await AuditLogModel.countDocuments({ action: 'signin.signout', entityId: id })).toBe(1);
	});

	describe('a bag filled before signing in', () => {
		const shop = () => service(app, StorefrontAuthController);
		const line = (productId: string, quantity: number) => ({ id: `line_${randomUUID()}`, productId, quantity });
		const bag = (over: object) =>
			new MongoCartRepository().save(Cart.parse({ id: `cart_${randomUUID()}`, ...over }));
		const bagsOf = async (userId: string) =>
			(await CartModel.find({ userId }).lean()).map((one) =>
				Object.fromEntries((one.lines as Cart['lines']).map((row) => [row.productId, row.quantity])),
			);

		const gift = {
			...line('gift-card', 1),
			variationId: 'gcd_puja',
			giftCard: {
				designId: 'gcd_puja',
				amount: 5_000,
				delivery: 'send',
				recipientName: 'Riya',
				recipientContact: 'riya@example.test',
				recipientMobile: { countryCallingCode: '91', number: '9830012345' },
				message: 'For your new home',
				fromName: 'Ananya',
			},
		};

		/** A browser that keeps the cookies it is given and sends those it has, with the bag it filled as a guest. */
		async function guest(more: { id: string }[] = []) {
			const cookies: Record<string, string> = {};
			const lives: Record<string, number | undefined> = {};
			const given = {
				request: { cookieAudience: 'storefront' },
				setCookie: (name: string, value: string, options: { maxAge?: number }) => {
					if (value) cookies[name] = value;
					else delete cookies[name];
					lives[name] = options.maxAge;
					return given;
				},
				header: () => given,
			};
			const sent = () => request({ cookies: { ...cookies } });
			const answer = given as never;
			const names = cookieNames(app.get<AppConfig>(APP_CONFIG, { strict: false }));
			const { raw, hash } = service(app, CartService).mintGuestToken();
			const lines = [line('prod_saree', 2), line('prod_blouse', 1), ...more];
			const { id } = await bag({ guestToken: hash, lines });
			cookies[names.guest] = raw;
			return {
				raw,
				token: () => cookies[names.guest],
				holds: (token: string) => (cookies[names.guest] = token),
				waits: async () => (await CartModel.findById(id).lean())?.userId === null,
				cookies: () => Object.keys(cookies),
				/** How many seconds the browser keeps the bag's cookie, and the session's; undefined: until it closes. */
				lives: () => [lives[names.guest], lives[names.refresh]],
				signIn: (identifier: string, rememberMe = false) =>
					shop().login({ identifier, password: OLD_PASSWORD, rememberMe } as never, sent(), answer),
				readBag: (person?: AuthenticatedPrincipal) =>
					service(app, CartController).current(sent(), person, answer),
				takeOut: (lineId: string, person?: AuthenticatedPrincipal) =>
					service(app, CartController).removeLine(lineId, sent(), person, answer),
				firstLine: lines[0]?.id ?? '',
				renew: () => shop().refresh(sent(), answer),
				end: (sessionId: string, by: AuthenticatedPrincipal) =>
					shop().revokeSession(sessionId, by, sent(), answer),
				reset: (token: string) =>
					shop().resetPassword({ token, newPassword: NEW_PASSWORD } as never, sent(), answer),
				signOut: () => shop().logout(sent(), answer),
			};
		}

		it.each(['findByGuestToken', 'adoptGuestCart'] as const)(
			'stays this browser’s when the database does not answer at the sign-in (%s), and the next renewal joins it once',
			async (asked) => {
				const me = await shopper();
				await bag({ userId: me.id, lines: [line('prod_saree', 1)] });
				const here = await guest();
				vi.spyOn(MongoCartRepository.prototype, asked).mockRejectedValueOnce(
					new Error('the database did not answer'),
				);
				expect((await here.signIn(me.email)).user).toMatchObject({ id: me.id });
				expect(here.token()).toBe(here.raw);
				expect(await here.waits()).toBe(true);
				expect(await bagsOf(me.id)).toEqual([{ prod_saree: 1 }]);
				await here.renew();
				expect(here.token()).toBeUndefined();
				expect(await bagsOf(me.id)).toEqual([{ prod_saree: 3, prod_blouse: 1 }]);
				await here.renew();
				expect(await bagsOf(me.id)).toEqual([{ prod_saree: 3, prod_blouse: 1 }]);
			},
		);

		it('joins once when two sign-ins, or two renewals, are sent at the same moment', async () => {
			const me = await shopper();
			const here = await guest();
			const signIns = await raceAtOnce(2, () => here.signIn(me.email));
			expect(signIns.filter((one) => !one.ok)).toEqual([]);
			expect(await bagsOf(me.id)).toEqual([{ prod_saree: 2, prod_blouse: 1 }]);

			const other = await shopper();
			const there = await guest();
			vi.spyOn(MongoCartRepository.prototype, 'adoptGuestCart').mockRejectedValueOnce(
				new Error('the database did not answer'),
			);
			await there.signIn(other.email);
			// The second one's session cookie was used already, so it may be refused; the bag has joined either way.
			const renewals = await raceAtOnce(2, () => there.renew());
			expect(renewals.filter((one) => one.ok).length).toBeGreaterThan(0);
			expect(await bagsOf(other.id)).toEqual([{ prod_saree: 2, prod_blouse: 1 }]);
		});

		/** Somebody signed in on a browser whose bag could not join; `failures` times in all it can't. */
		async function waiting(failures: number, more: { id: string }[] = [], rememberMe = false) {
			const me = await shopper();
			const here = await guest(more);
			const join = vi.spyOn(MongoCartRepository.prototype, 'adoptGuestCart');
			for (let times = 0; times < failures; times += 1)
				join.mockRejectedValueOnce(new Error('the database did not answer'));
			await here.signIn(me.email, rememberMe);
			expect(here.token()).toBe(here.raw);
			const session = (await live(me.id)).find((one) => one !== me.here && one !== me.there) as string;
			return { me, here, session, person: person(me.id, session) };
		}

		it('keeps its cookie no longer than the session it waits for, and 30 days for a guest who never signed in', async () => {
			const remembered = await waiting(1, [gift], true);
			const [bagFor = 0, sessionFor = 0] = remembered.here.lives();
			expect(sessionFor).toBeGreaterThan(0);
			expect(bagFor).toBeGreaterThan(sessionFor - 60);
			expect(bagFor).toBeLessThanOrEqual(sessionFor);
			// A change of the bag while it waits doesn't lengthen that.
			const own = line('prod_dhoti', 1);
			await bag({ userId: remembered.me.id, lines: [own] });
			await remembered.here.takeOut(own.id, remembered.person);
			expect(remembered.here.lives()[0]).toBe(bagFor);

			const untilClosed = await waiting(1, [gift]);
			expect(untilClosed.here.lives()).toEqual([undefined, undefined]);

			const never = await guest([gift]);
			await never.readBag();
			await never.takeOut(never.firstLine);
			expect([never.token(), never.lives()[0]]).toEqual([never.raw, 30 * 24 * 3600]);
		});

		it('joins the next time the bag is read, and not before the database answers', async () => {
			const { me, here, person: signedInHere } = await waiting(2, [gift]);
			await here.readBag(signedInHere);
			expect([here.token(), await bagsOf(me.id)]).toEqual([here.raw, []]);
			const view = await here.readBag(signedInHere);
			expect(here.token()).toBeUndefined();
			expect([view.ofAccount, view.count]).toEqual([true, 4]);
			await here.readBag(signedInHere);
			expect(await bagsOf(me.id)).toEqual([{ prod_saree: 2, prod_blouse: 1, 'gift-card': 1 }]);
		});

		const past = new Date(Date.now() - HOUR_MS);
		const actor = { actorUserId: OWNER_ID, requestId: null };
		type Left = Awaited<ReturnType<typeof waiting>>;
		const ends: [string, (left: Left) => Promise<unknown>][] = [
			[
				'ended from another device',
				({ me, session }) => shop().revokeSession(session, person(me.id, me.there), request(), reply),
			],
			['ended with all the others', ({ me }) => shop().revokeOtherSessions(person(me.id, me.there))],
			[
				'ended by a new password',
				async ({ me }) =>
					shop().resetPassword(
						{ token: await link(me.id, { sentTo: me.email }), newPassword: NEW_PASSWORD } as never,
						request(),
						reply,
					),
			],
			['closed by staff', ({ me }) => service(app, CustomerLifecycleService).softDelete(me.id, actor)],
			['idle too long', ({ session }) => AuthSessionModel.updateOne({ _id: session }, { expiresAt: past })],
			['run out', ({ session }) => AuthSessionModel.updateOne({ _id: session }, { absoluteExpiresAt: past })],
		];

		it.each(ends)(
			'goes with a session that was %s: the renewal is refused, and nobody finds it',
			async (_how, end) => {
				const left = await waiting(1, [gift]);
				await end(left);
				expect(left.here.token()).toBe(left.here.raw);
				await expect(left.here.renew()).rejects.toMatchObject({ status: 401 });
				expect(left.here.cookies()).toEqual([]);
				const next = await shopper();
				await left.here.signIn(next.email);
				expect([await bagsOf(next.id), await left.here.waits()]).toEqual([[], true]);
			},
		);

		it.each(ends)(
			'goes too when somebody else signs in there before that renewal (session %s)',
			async (_how, end) => {
				const left = await waiting(1, [gift]);
				await end(left);
				const next = await shopper();
				await left.here.signIn(next.email);
				expect(left.here.token()).toBeUndefined();
				expect([await bagsOf(next.id), await left.here.waits()]).toEqual([[], true]);
			},
		);

		it('joins after all when the same person signs in again on that browser', async () => {
			const left = await waiting(1, [gift]);
			await shop().revokeSession(left.session, person(left.me.id, left.me.there), request(), reply);
			await left.here.signIn(left.me.email);
			expect(left.here.token()).toBeUndefined();
			expect(await bagsOf(left.me.id)).toEqual([{ prod_saree: 2, prod_blouse: 1, 'gift-card': 1 }]);
		});

		it('joins before the session ends when it is ended, or the password changed, in that browser itself', async () => {
			const own = await waiting(1, [gift]);
			await own.here.end(own.session, own.person);
			const reset = await waiting(1, [gift]);
			await reset.here.reset(await link(reset.me.id, { sentTo: reset.me.email }));
			for (const { me, here } of [own, reset]) {
				expect(here.cookies()).toEqual([]);
				expect(await bagsOf(me.id)).toEqual([{ prod_saree: 2, prod_blouse: 1, 'gift-card': 1 }]);
			}
		});

		it('stays when the database does not answer at the renewal: that is not the end of a session', async () => {
			const { me, here } = await waiting(1, [gift]);
			const held = here.cookies();
			for (const asked of ['findByRefreshTokenHash', 'rotate'] as const) {
				vi.spyOn(MongoAuthSessionRepository.prototype, asked).mockRejectedValueOnce(
					new Error('the database did not answer'),
				);
				await expect(here.renew()).rejects.toThrow('the database did not answer');
				expect([here.cookies(), here.token()]).toEqual([held, here.raw]);
			}
			await here.renew();
			expect(here.token()).toBeUndefined();
			expect(await bagsOf(me.id)).toEqual([{ prod_saree: 2, prod_blouse: 1, 'gift-card': 1 }]);
		});

		it('joins at the sign-out, and the next person on that browser finds nothing of it', async () => {
			const { me, here } = await waiting(1);
			await here.signOut();
			expect(here.token()).toBeUndefined();
			expect(await live(me.id)).toHaveLength(2);
			const next = await shopper();
			await here.signIn(next.email);
			expect(await bagsOf(next.id)).toEqual([]);
			expect(await bagsOf(me.id)).toEqual([{ prod_saree: 2, prod_blouse: 1 }]);
		});

		it('never holds a sign-out up: when it can’t join then either, its cookie goes and nobody gets it', async () => {
			const { me, here } = await waiting(2);
			await here.signOut();
			expect(here.token()).toBeUndefined();
			expect(await live(me.id)).toHaveLength(2);
			const next = await shopper();
			await here.signIn(next.email);
			expect([await bagsOf(me.id), await bagsOf(next.id)]).toEqual([[], []]);
			expect(await here.waits()).toBe(true);
		});

		it('joins once when Sign out is pressed twice, at the same moment or after a session that could not be ended', async () => {
			const both = await waiting(1);
			expect((await raceAtOnce(2, () => both.here.signOut())).every((one) => one.ok)).toBe(true);
			expect(await bagsOf(both.me.id)).toEqual([{ prod_saree: 2, prod_blouse: 1 }]);
			await both.here.signOut();
			expect(await bagsOf(both.me.id)).toEqual([{ prod_saree: 2, prod_blouse: 1 }]);

			const again = await waiting(1);
			vi.spyOn(MongoAuthSessionRepository.prototype, 'revoke').mockRejectedValueOnce(
				new Error('the database did not answer'),
			);
			await expect(again.here.signOut()).rejects.toThrow('the database did not answer');
			expect(again.here.token()).toBe(again.here.raw);
			expect(await live(again.me.id)).toHaveLength(3);
			await again.here.signOut();
			expect(again.here.token()).toBeUndefined();
			expect(await live(again.me.id)).toHaveLength(2);
			expect(await bagsOf(again.me.id)).toEqual([{ prod_saree: 2, prod_blouse: 1 }]);
		});

		it('stays a guest’s who was never signed in: a sign-out has nothing to end', async () => {
			const here = await guest();
			await here.signOut();
			expect(here.token()).toBe(here.raw);
			expect(await here.waits()).toBe(true);
		});

		it('is not asked for again: a cookie nobody knows, or of a bag that was joined, goes at the next renewal', async () => {
			const me = await shopper();
			const here = await guest();
			await here.signIn(me.email);
			for (const token of [here.raw, 'a-token-nobody-knows']) {
				here.holds(token);
				await here.renew();
				expect(here.token()).toBeUndefined();
			}
			expect(await bagsOf(me.id)).toEqual([{ prod_saree: 2, prod_blouse: 1 }]);
		});
	});

	describe('staff', () => {
		const actor = { actorUserId: OWNER_ID, requestId: null };

		it('switch a person off together with every place they are signed in', async () => {
			const id = `adm_${randomUUID()}`;
			await addStaff(app, id, 'Tuli', [], []);
			await signedIn(id, 'admin');
			const off = () => service(app, AdminUsersService).setStatus(OWNER_ID, id, 'disabled', 'left', null);
			await nothingOfItStays([MongoAuthSessionRepository.prototype, 'revokeAllForUser'], off);
			await off();
			expect((await AdminUserModel.findById(id).lean())?.status).toBe('disabled');
			expect(await live(id)).toEqual([]);
		});

		async function reachable() {
			const me = await shopper();
			const offers = service(app, MarketingConsentService);
			await offers.setFromAccount(me.id, { channel: 'email', on: true }, { locale: 'en' });
			await new MongoAuthIdentityRepository().link({
				id: `aid_${randomUUID()}`,
				subjectType: 'customer',
				subjectId: me.id,
				provider: 'google',
				providerSubject: `google-${me.id}`,
				email: me.email,
				emailVerified: true,
				linkedAt: later(0),
				lastLoginAt: null,
			} as never);
			const token = await link(me.id, { sentTo: me.email });
			return { me, token, offers };
		}

		it('delete a customer with the offers, sessions and links', async () => {
			const { me, token, offers } = await reachable();
			const remove = () => service(app, CustomerLifecycleService).softDelete(me.id, actor);
			await nothingOfItStays([MongoMarketingConsentRepository.prototype, 'save'], remove);
			await nothingOfItStays([MongoAuthSessionRepository.prototype, 'revokeAllForUser'], remove);
			await nothingOfItStays([MongoPasswordResetTokenRepository.prototype, 'revokeAllForUser'], remove);
			expect((await remove()).status).toBe('deleted');
			expect(await offers.offersOf(me.id)).toEqual({ email: false, sms: false });
			expect(await live(me.id)).toEqual([]);
			expect(await service(app, AuthService).completePasswordReset(token, NEW_PASSWORD, 'storefront')).toBeNull();
			// Brought back, the account has no session of before: the person signs in again.
			await service(app, CustomerLifecycleService).restore(me.id, actor);
			expect(await live(me.id)).toEqual([]);
		});

		it('change a customer’s sign-in email with the offers and sessions of the old one', async () => {
			const { me, token, offers } = await reachable();
			const email = `corrected-${me.email}`;
			const change = () => service(app, CustomerLifecycleService).changeSignInAddress(me.id, { email }, actor);
			await nothingOfItStays([MongoMarketingConsentRepository.prototype, 'save'], change);
			await nothingOfItStays([MongoAuthSessionRepository.prototype, 'revokeAllForUser'], change);
			expect((await change()).email).toBe(email);
			expect((await offers.offersOf(me.id)).email).toBe(false);
			expect(await live(me.id)).toEqual([]);
			expect(await service(app, AuthService).completePasswordReset(token, NEW_PASSWORD, 'storefront')).toBeNull();
		});
	});
});
