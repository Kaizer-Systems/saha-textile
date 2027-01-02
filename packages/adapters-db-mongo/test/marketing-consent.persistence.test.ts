import { Coupon, consentWording, type MarketingConsent, type MarketingConsentEvent } from '@saha-textile/contracts';
import {
	ConsentRecordTakenError,
	RepeatedConsentRequestError,
	WelcomeCouponTakenError,
	applyOfferChange,
	emptyOfferRecord,
} from '@saha-textile/core-domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import { addNewsletterConfirmTemplate } from '../src/migrations/newsletter-confirm-template';
import {
	CouponModel,
	CustomerModel,
	EmailVerificationTokenModel,
	MarketingConsentEventModel,
	MarketingConsentModel,
	NotificationTemplateModel,
	PasswordResetTokenModel,
	TermsAcceptanceModel,
} from '../src/models/index';
import {
	MongoCustomerAuthRepository,
	MongoEmailVerificationTokenRepository,
	MongoPasswordResetTokenRepository,
} from '../src/repositories/auth.repository';
import {
	MongoMarketingConsentRepository,
	MongoTermsAcceptanceRepository,
} from '../src/repositories/marketing-consent.repository';
import { MongoCouponRepository } from '../src/repositories/orders-build.repository';
import { MongoTransactionManager } from '../src/transaction-manager';
import { hasMongoEnv, insertRaw, runPrefix } from './mongo-test-env';

const P = runPrefix('consent');
const NOW = '2026-12-23T06:00:00.000Z';

/**
 * Marketing consent on the replica set (consent brief, approved 23 Dec 2026): one record per person, its add-only
 * history written in the same transaction, the once-per rules, the senders' lists, the terms rows, the activation and
 * verify-email links that can say why they did nothing, the welcome coupon mark, and migration 0033. Only this suite's
 * rows are touched, and they are removed afterwards.
 */
describe.runIf(hasMongoEnv())('marketing consent (rs0)', () => {
	const consents = new MongoMarketingConsentRepository();
	const terms = new MongoTermsAcceptanceRepository();
	const transactions = new MongoTransactionManager();

	beforeAll(async () => {
		await connectMongo();
		await Promise.all([
			MarketingConsentModel.syncIndexes(),
			MarketingConsentEventModel.syncIndexes(),
			TermsAcceptanceModel.syncIndexes(),
			CouponModel.syncIndexes(),
		]);
	});

	afterAll(async () => {
		const mine = { $regex: `^${P}` };
		await Promise.all([
			MarketingConsentModel.deleteMany({ _id: mine }).exec(),
			MarketingConsentEventModel.deleteMany({ _id: mine }).exec(),
			TermsAcceptanceModel.deleteMany({ _id: mine }).exec(),
			CouponModel.deleteMany({ _id: mine }).exec(),
			PasswordResetTokenModel.deleteMany({ _id: mine }).exec(),
			EmailVerificationTokenModel.deleteMany({ _id: mine }).exec(),
		]);
		await disconnectMongo();
	});

	const turnOn = (record: MarketingConsent, eventId: string, requestKey: string | null = null) =>
		applyOfferChange(
			record,
			{
				channels: ['email', 'sms'],
				action: 'on',
				source: 'signup',
				addresses: { email: `${P}a@x.in`, sms: '+919876543210' },
				wording: {
					key: 'offers_box',
					date: '2026-12-23',
					locale: 'en',
					text: 'Send me offers by email and SMS.',
				},
				admin: { staffId: 'adm_1', staffName: 'Manager', how: 'phone', note: null },
				requestKey,
			},
			{ eventId, now: NOW },
		)!;

	it('keeps one record per customer with its history row, written together', async () => {
		const record = emptyOfferRecord({ customerId: `${P}cus_1` }, `${P}mc_1`, NOW);
		const first = turnOn(record, `${P}mce_1`, `${P}rk_1`);
		await transactions.withTransaction(() => consents.save(first.record, first.event, true));

		const stored = await consents.findByCustomer(`${P}cus_1`);
		expect(stored).toEqual(first.record);
		expect(await consents.findById(`${P}mc_1`)).toEqual(first.record);
		expect(await consents.findEvent(`${P}mce_1`)).toEqual(first.event);
		expect(await consents.findEvent(`${P}none`)).toBeNull();
		expect(await consents.findById(`${P}none`)).toBeNull();

		// A second record for the same customer loses to the unique index.
		const twin = emptyOfferRecord({ customerId: `${P}cus_1` }, `${P}mc_twin`, NOW);
		await expect(consents.save(twin, null, true)).rejects.toBeInstanceOf(ConsentRecordTakenError);

		// The same request again writes nothing, and the record write in its transaction never happens.
		const again = applyOfferChange(
			first.record,
			{
				channels: ['email'],
				action: 'off',
				source: 'account',
				addresses: { email: `${P}a@x.in` },
				requestKey: `${P}rk_1`,
			},
			{ eventId: `${P}mce_again`, now: NOW },
		)!;
		await expect(
			transactions.withTransaction(() => consents.save(again.record, again.event, false)),
		).rejects.toBeInstanceOf(RepeatedConsentRequestError);
		expect((await consents.findByCustomer(`${P}cus_1`))?.email.state).toBe('on');

		// An update keeps the record and adds the row.
		const stop = applyOfferChange(
			first.record,
			{ channels: ['email'], action: 'off', source: 'email_link', addresses: { email: `${P}a@x.in` } },
			{ eventId: `${P}mce_2`, now: '2026-12-23T07:00:00.000Z' },
		)!;
		await consents.save(stop.record, stop.event, false);
		expect((await consents.findByCustomer(`${P}cus_1`))?.email).toMatchObject({
			state: 'off',
			eventId: `${P}mce_2`,
		});

		const history = await consents.listEvents(`${P}mc_1`, { page: 1, pageSize: 1 });
		expect(history.total).toBe(2);
		expect(history.items.map((row) => row.id)).toEqual([`${P}mce_2`]);
		expect((await consents.listEvents(`${P}mc_1`, {})).items).toHaveLength(2);
		await expect(
			consents.save(twin, { ...stop.event, id: `${P}x`, requestKey: null }, true),
		).rejects.toBeInstanceOf(ConsentRecordTakenError);
		// Anything but a lost race goes through unchanged.
		await expect(
			consents.save(twin, { ...stop.event, id: `${P}y`, requestKey: null, source: 'elsewhere' as never }, true),
		).rejects.toMatchObject({ name: 'ValidationError' });
		await expect(
			consents.save(
				{
					...twin,
					id: `${P}mc_bad`,
					customerId: `${P}cus_bad`,
					sms: { ...twin.sms, state: 'waiting' as never },
				},
				null,
				true,
			),
		).rejects.toMatchObject({ name: 'ValidationError' });
	});

	it('keeps a waiting guest by email, lists records with offers on, and removes a guest that joined', async () => {
		const guest = emptyOfferRecord({ guestEmail: `${P}g@x.in` }, `${P}mc_g`, NOW);
		const waiting = applyOfferChange(
			guest,
			{
				channels: ['email'],
				action: 'waiting',
				source: 'newsletter_box',
				addresses: { email: `${P}g@x.in` },
				wording: consentWording('newsletter_popup', 'bn'),
			},
			{ eventId: `${P}mce_g1`, now: NOW },
		)!;
		await consents.save(waiting.record, waiting.event, true);
		// The popup's title and line come back as they were saved, one under the other.
		expect((await consents.findEvent(`${P}mce_g1`))?.wording).toEqual(consentWording('newsletter_popup', 'bn'));
		const stored = await consents.findByGuestEmail(`${P}g@x.in`);
		expect(stored?.expireAt).toBe(waiting.record.expireAt);
		expect(await consents.findByGuestEmail(`${P}nobody@x.in`)).toBeNull();
		expect(await consents.findByCustomer(`${P}nobody`)).toBeNull();

		const listed = await consents.listOn('email', null, 500);
		const mine = listed.filter((row) => row.id.startsWith(P));
		expect(mine.map((row) => row.id)).not.toContain(`${P}mc_g`);
		const sms = await consents.listOn('sms', `${P}mc_0`, 500);
		expect(sms.map((row) => row.id)).toContain(`${P}mc_1`);
		expect(await consents.listOn('sms', `${P}mc_1`, 500)).not.toContainEqual(
			expect.objectContaining({ id: `${P}mc_1` }),
		);

		await consents.remove(`${P}mc_g`);
		expect(await consents.findById(`${P}mc_g`)).toBeNull();
	});

	it('maps a history row without words or staff', async () => {
		const event: MarketingConsentEvent = {
			id: `${P}mce_bare`,
			consentId: `${P}mc_1`,
			channels: ['sms'],
			action: 'off',
			source: 'contact_change',
			destinations: { email: null, sms: '+919000000000' },
			wording: null,
			ipHash: null,
			userAgentHash: null,
			admin: null,
			requestKey: null,
			at: NOW,
		};
		const record = (await consents.findById(`${P}mc_1`)) as MarketingConsent;
		await consents.save(record, event, false);
		expect(await consents.findEvent(`${P}mce_bare`)).toEqual(event);
		// The same row again, with no request key, is still told apart as repeated (by its id).
		await expect(consents.save(record, event, false)).rejects.toMatchObject({ requestKey: `${P}mce_bare` });
	});

	it('keeps one terms row per request', async () => {
		const row = {
			id: `${P}ta_1`,
			customerId: `${P}cus_1`,
			at: NOW,
			termsVersion: 3,
			privacyVersion: 2,
			source: 'signup' as const,
			ipHash: 'h',
			requestKey: `${P}trk_1`,
		};
		expect(await terms.append(row)).toEqual(row);
		await expect(terms.append({ ...row, id: `${P}ta_2` })).rejects.toBeInstanceOf(RepeatedConsentRequestError);
		// Anything but a repeated request is the caller's mistake and goes through unchanged.
		await expect(
			terms.append({ ...row, id: `${P}ta_3`, requestKey: `${P}trk_3`, source: 'elsewhere' as never }),
		).rejects.toMatchObject({ name: 'ValidationError' });
		expect(await terms.listForCustomer(`${P}cus_1`)).toEqual([row]);
	});
});

describe.runIf(hasMongoEnv())('account links that say why they did nothing (rs0)', () => {
	const resets = new MongoPasswordResetTokenRepository();
	const verifications = new MongoEmailVerificationTokenRepository();
	const transactions = new MongoTransactionManager();
	const at = '2026-12-23T06:00:00.000Z';
	const later = (hours: number) => new Date(Date.parse(at) + hours * 3_600_000).toISOString();

	beforeAll(async () => {
		await connectMongo();
	});

	afterAll(async () => {
		const mine = { $regex: `^${P}` };
		await PasswordResetTokenModel.deleteMany({ _id: mine }).exec();
		await EmailVerificationTokenModel.deleteMany({ _id: mine }).exec();
		await disconnectMongo();
	});

	const link = (suffix: string, extra: Record<string, unknown> = {}) => ({
		id: `${P}${suffix}`,
		userId: `${P}cus_link`,
		tokenHash: `${P}hash_${suffix}`,
		audience: 'storefront' as const,
		ipHash: null,
		userAgentHash: null,
		createdAt: at,
		expiresAt: later(48 + 30 * 24),
		consumedAt: null,
		purpose: 'activation' as const,
		channel: 'email' as const,
		sentTo: null,
		usableUntil: later(48),
		...extra,
	});

	it('claims an activation link once, ends the others as used or expired, and never resets a password with one', async () => {
		await resets.create(link('a_email'));
		await resets.create(link('a_sms', { channel: 'sms' }));
		await resets.create(link('a_old', { createdAt: at }));

		// An activation link never resets a password.
		expect(await resets.consume(`${P}hash_a_email`, later(1))).toBeNull();

		const claimed = await transactions.withTransaction(async () => {
			const won = await resets.claimActivation(`${P}hash_a_email`, later(1));
			await resets.endActivations(`${P}cus_link`, later(1), 'used', won?.id);
			return won;
		});
		expect(claimed).toMatchObject({ purpose: 'activation', channel: 'email', consumedAt: later(1) });
		expect(await resets.claimActivation(`${P}hash_a_email`, later(1))).toBeNull();
		expect((await resets.findByHash(`${P}hash_a_sms`))?.consumedAt).toBe(later(1));
		expect(await resets.findByHash(`${P}nothing`)).toBeNull();

		// A newer link ends the older ones' usable time: they read as expired, not used.
		await resets.create(link('b_1', { userId: `${P}cus_b` }));
		await resets.create(link('b_2', { userId: `${P}cus_b` }));
		expect(await resets.endActivations(`${P}cus_b`, later(2), 'expired', `${P}b_2`)).toBe(1);
		const ended = await resets.findByHash(`${P}hash_b_1`);
		expect(ended).toMatchObject({ consumedAt: null, usableUntil: later(2) });
		expect(await resets.claimActivation(`${P}hash_b_1`, later(3))).toBeNull();
		expect(await resets.endActivations(`${P}cus_b`, later(3), 'expired')).toBe(1);

		// Past its usable time it is not claimed, though the row stays.
		await resets.create(link('c_late', { userId: `${P}cus_c` }));
		expect(await resets.claimActivation(`${P}hash_c_late`, later(49))).toBeNull();
		expect(await resets.findByHash(`${P}hash_c_late`)).not.toBeNull();
	});

	it('ends every link of a customer staff block, a new password and "verify your email" too, and nobody else’s', async () => {
		const mine = `${P}cus_d`;
		const verify = (name: string, userId: string) => ({
			id: `${P}${name}`,
			userId,
			emailNormalized: `${name}@example.com`,
			tokenHash: `${P}hash_${name}`,
			createdAt: at,
			expiresAt: later(24 * 31),
			consumedAt: null,
			usableUntil: later(48),
		});
		await resets.create(link('d_link', { userId: mine }));
		await resets.create(link('d_password', { userId: mine, purpose: 'password_reset', channel: null }));
		await resets.create(link('d_used', { userId: mine, consumedAt: later(0.5) }));
		await resets.create(link('e_link', { userId: `${P}cus_e` }));
		for (const [name, userId] of [
			['d_verify', mine],
			['e_verify', `${P}cus_e`],
		] as const)
			await verifications.create(verify(name, userId));
		await transactions.withTransaction(async () => {
			expect(await resets.expireAllForUser(mine, later(1))).toBe(2);
			expect(await verifications.expireAllForUser(mine, later(1))).toBe(1);
		});
		// They read "expired", not "already used", and are ended once.
		const ended = { consumedAt: null, usableUntil: later(1) };
		expect(await resets.findByHash(`${P}hash_d_link`)).toMatchObject(ended);
		expect(await resets.findByHash(`${P}hash_d_password`)).toMatchObject(ended);
		expect(await verifications.findByHash(`${P}hash_d_verify`)).toMatchObject(ended);
		expect(await resets.claimActivation(`${P}hash_d_link`, later(2))).toBeNull();
		expect(await resets.consume(`${P}hash_d_password`, later(2))).toBeNull();
		expect(await verifications.consume(`${P}hash_d_verify`, later(2))).toBeNull();
		expect(await resets.expireAllForUser(mine, later(2))).toBe(0);
		expect(await verifications.expireAllForUser(mine, later(2))).toBe(0);
		// What is used stays used, and another customer's links work on.
		expect(await resets.findByHash(`${P}hash_d_used`)).toMatchObject({ consumedAt: later(0.5) });
		expect(await resets.claimActivation(`${P}hash_e_link`, later(2))).not.toBeNull();
		expect(await verifications.consume(`${P}hash_e_verify`, later(2))).not.toBeNull();
	});

	it('turns a waiting account on once, and never one staff blocked', async () => {
		const customers = new MongoCustomerAuthRepository();
		await insertRaw(CustomerModel, { _id: `${P}cus_wait`, status: 'pending' });
		await insertRaw(CustomerModel, { _id: `${P}cus_blocked`, status: 'disabled' });
		try {
			expect(await customers.activatePending(`${P}cus_wait`, later(1))).toBe(true);
			expect(await customers.activatePending(`${P}cus_wait`, later(2))).toBe(false);
			expect(await customers.activatePending(`${P}cus_blocked`, later(2))).toBe(false);
			const statuses = await CustomerModel.find({ _id: { $in: [`${P}cus_wait`, `${P}cus_blocked`] } })
				.sort({ _id: 1 })
				.lean<Array<{ status: string; activatedAt?: Date }>>()
				.exec();
			expect(statuses.map((row) => [row.status, row.activatedAt?.toISOString()])).toEqual([
				['disabled', undefined],
				['active', later(1)],
			]);
		} finally {
			await CustomerModel.deleteMany({ _id: { $in: [`${P}cus_wait`, `${P}cus_blocked`] } }).exec();
		}
	});

	it('reads a reset row written before 23 Dec as a reset link usable until its TTL', async () => {
		await insertRaw(PasswordResetTokenModel, {
			_id: `${P}legacy`,
			userId: `${P}cus_l`,
			tokenHash: `${P}hash_legacy`,
			audience: 'storefront',
			ipHash: null,
			userAgentHash: null,
			createdAt: new Date(at),
			expiresAt: new Date(later(1)),
			consumedAt: null,
		});
		expect(await resets.findByHash(`${P}hash_legacy`)).toMatchObject({
			purpose: 'password_reset',
			channel: null,
			usableUntil: null,
		});
		expect(await resets.consume(`${P}hash_legacy`, later(2))).toBeNull();
		expect((await resets.consume(`${P}hash_legacy`, at))?.purpose).toBe('password_reset');
		await resets.create(link('reset_new', { purpose: 'password_reset', channel: null, usableUntil: null }));
		expect((await resets.consume(`${P}hash_reset_new`, at))?.id).toBe(`${P}reset_new`);
	});

	it('reads a verify-email link without spending it, and stops it at its usable time', async () => {
		const row = {
			id: `${P}v_1`,
			userId: `${P}cus_v`,
			emailNormalized: `${P}v@x.in`,
			tokenHash: `${P}hash_v_1`,
			createdAt: at,
			expiresAt: later(24 + 30 * 24),
			consumedAt: null,
			usableUntil: later(24),
		};
		await verifications.create(row);
		expect(await verifications.findByHash(`${P}hash_v_1`)).toEqual(row);
		expect(await verifications.consume(`${P}hash_v_1`, later(25))).toBeNull();
		expect((await verifications.consume(`${P}hash_v_1`, later(1)))?.consumedAt).toBe(later(1));
		expect(await verifications.findByHash(`${P}missing`)).toBeNull();
		await verifications.create({ ...row, id: `${P}v_2`, tokenHash: `${P}hash_v_2`, usableUntil: null });
		expect((await verifications.findByHash(`${P}hash_v_2`))?.usableUntil).toBeNull();
	});
});

describe.runIf(hasMongoEnv())('the welcome coupon mark (rs0)', () => {
	const coupons = new MongoCouponRepository();
	const transactions = new MongoTransactionManager();

	beforeAll(async () => {
		await connectMongo();
		await CouponModel.syncIndexes();
		await CouponModel.deleteMany({ newsletterWelcome: true, _id: { $not: { $regex: `^${P}` } } }).exec();
	});

	afterAll(async () => {
		await CouponModel.deleteMany({ _id: { $regex: `^${P}` } }).exec();
		await NotificationTemplateModel.deleteOne({ _id: `${P}tpl` }).exec();
		await disconnectMongo();
	});

	const coupon = (suffix: string, extra: Partial<Coupon> = {}): Coupon =>
		Coupon.parse({
			id: `${P}${suffix}`,
			code: `${suffix.toUpperCase()}${P.slice(5, 9).toUpperCase()}`,
			title: suffix,
			kind: 'percentOff',
			value: 5,
			...extra,
		});

	it('moves the mark in one transaction, and lets only one coupon hold it', async () => {
		await coupons.save(coupon('w1', { newsletterWelcome: true }), null);
		expect((await coupons.findWelcome())?.id).toBe(`${P}w1`);
		const list = await coupons.list({ q: 'W1', filter: 'all', page: 1, pageSize: 50 }, new Date());
		expect(list.items.find((row) => row.id === `${P}w1`)?.newsletterWelcome).toBe(true);
		const welcomeOnly = await coupons.list({ filter: 'all', welcome: true, page: 1, pageSize: 5 }, new Date());
		expect(welcomeOnly.items.map((row) => row.id)).toEqual([`${P}w1`]);

		await expect(coupons.save(coupon('w2', { newsletterWelcome: true }), null)).rejects.toBeInstanceOf(
			WelcomeCouponTakenError,
		);
		await expect(
			coupons.save(coupon('w3', { code: (await coupons.findById(`${P}w1`))!.code }), null),
		).rejects.toMatchObject({ name: 'DuplicateCouponCodeError' });

		const moved = await transactions.withTransaction(async () => {
			const from = await coupons.clearWelcome(`${P}w2`, 'adm_1');
			await coupons.save(coupon('w2', { newsletterWelcome: true }), null);
			return from;
		});
		expect(moved).toEqual([(await coupons.findById(`${P}w1`))!.code]);
		expect((await coupons.findWelcome())?.id).toBe(`${P}w2`);
		const old = await coupons.findById(`${P}w1`);
		expect(old).toMatchObject({ newsletterWelcome: false, enabled: true, revision: 1 });
		expect(await coupons.clearWelcome(`${P}w2`, 'adm_1')).toEqual([]);
		await coupons.clearWelcome('nobody', 'adm_1');
		expect(await coupons.findWelcome()).toBeNull();
	});

	it('adds the newsletter confirmation email row once (migration 0033)', async () => {
		await NotificationTemplateModel.deleteOne({ key: 'newsletter_confirm', channel: 'email' }).exec();
		expect(await addNewsletterConfirmTemplate(() => new Date(NOW))).toMatch(/^added/);
		const row = await NotificationTemplateModel.findOne({ key: 'newsletter_confirm', channel: 'email' })
			.lean<{ status: string; emailTemplateId: string | null; category: string }>()
			.exec();
		expect(row).toMatchObject({ status: 'draft', emailTemplateId: null, category: 'transactional' });
		await NotificationTemplateModel.updateOne(
			{ key: 'newsletter_confirm', channel: 'email' },
			{ $set: { emailTemplateId: 'saha_textile_email_newsletter_confirm' } },
		).exec();
		expect(await addNewsletterConfirmTemplate()).toMatch(/already there$/);
		expect(
			(
				await NotificationTemplateModel.findOne({ key: 'newsletter_confirm', channel: 'email' })
					.lean<{ emailTemplateId: string | null }>()
					.exec()
			)?.emailTemplateId,
		).toBe('saha_textile_email_newsletter_confirm');
	});
});
