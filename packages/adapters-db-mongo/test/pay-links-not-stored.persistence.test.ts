import { PaymentRequest } from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { connectMongo, disconnectMongo } from '../src/connection';
import { blankStoredPayLinks } from '../src/migrations/pay-links-not-stored';
import { PaymentRequestModel } from '../src/models/orders-build.model';
import { MongoPaymentRequestRepository } from '../src/repositories/orders-build.repository';
import { hasMongoEnv, insertRaw, runPrefix } from './mongo-test-env';

/**
 * Our pay link is never stored (the token is worked out from the request's id with a server key), on the replica set:
 * a save keeps no link and never changes the token's hash, a new token is given by one guarded write that one of
 * several callers at once wins, and release step 0073 blanks the links stored before, once.
 */
describe.runIf(hasMongoEnv())('a payment request’s link is not stored (rs0)', () => {
	const P = runPrefix('paylink');
	const requests = new MongoPaymentRequestRepository();
	const row = (key: string) =>
		PaymentRequestModel.collection.findOne({ _id: `${P}${key}` } as never) as Promise<{
			tokenHash: string;
			ourUrl?: string | null;
			status: string;
		} | null>;

	const request = (key: string, over: Partial<PaymentRequest> = {}) =>
		PaymentRequest.parse({
			id: `${P}${key}`,
			orderId: `${P}order_${key}`,
			number: `LINK-${key}/Q1`,
			gateway: 'ccavenue',
			currency: 'INR',
			amount: 900,
			amountINR: 900,
			rateFromINR: 1,
			markupPercent: 0,
			gatewayRequestId: null,
			gatewayUrl: null,
			tokenHash: `${P}hash_${key}`,
			sentTo: { email: null, mobile: null },
			expiresAt: '2099-01-01T00:00:00.000Z',
			status: 'active',
			createdBy: 'adm',
			createdAt: new Date().toISOString(),
			...over,
		});

	/** A request as the older code stored it: its whole link beside the hash. */
	const stored = (key: string, over: Record<string, unknown> = {}) => {
		const { id, ...rest } = request(key);
		return insertRaw(PaymentRequestModel, {
			_id: id,
			...rest,
			ourUrl: `https://shop.example.test/pay/${key}-token`,
			gatewayKey: null,
			...over,
		});
	};

	beforeAll(async () => {
		await connectMongo();
		await PaymentRequestModel.syncIndexes();
	});

	afterAll(async () => {
		await PaymentRequestModel.deleteMany({ _id: new RegExp(`^${P}`) }).exec();
		await disconnectMongo();
	});

	it('stores no link whatever the caller holds, and hands none out from a row that has one', async () => {
		await requests.save(request('new', { ourUrl: 'https://shop.example.test/pay/held-by-the-caller' }));
		expect(await row('new')).toMatchObject({ ourUrl: null, tokenHash: `${P}hash_new` });
		await stored('old');
		for (const read of [
			await requests.findById(`${P}old`),
			await requests.findByTokenHash(`${P}hash_old`),
			(await requests.listByOrder(`${P}order_old`))[0],
		]) {
			expect(read).toMatchObject({ id: `${P}old`, ourUrl: null });
		}
	});

	it('gives a new token to one of several callers at once, and a save from an older copy keeps it', async () => {
		await stored('race');
		const before = (await requests.findById(`${P}race`)) as PaymentRequest;
		const outcomes = await raceAtOnce(6, () =>
			requests.rekeyToken(`${P}race`, `${P}hash_race`, `${P}hash_race_new`),
		);
		expect(outcomes.filter((outcome) => outcome.ok && outcome.value)).toHaveLength(1);
		expect(outcomes.filter((outcome) => !outcome.ok)).toHaveLength(0);
		expect(await row('race')).toMatchObject({ tokenHash: `${P}hash_race_new`, ourUrl: null });
		expect(await requests.findByTokenHash(`${P}hash_race`)).toBeNull();
		expect((await requests.findByTokenHash(`${P}hash_race_new`))?.id).toBe(`${P}race`);

		// A copy read before the new token (a status change, a send's record) is saved afterwards: the hash stays.
		await requests.save({ ...before, status: 'cancelled', ourUrl: 'https://shop.example.test/pay/race-token' });
		expect(await row('race')).toMatchObject({ tokenHash: `${P}hash_race_new`, ourUrl: null, status: 'cancelled' });
		// A guard that no longer matches changes nothing.
		expect(await requests.rekeyToken(`${P}race`, `${P}hash_race`, `${P}hash_other`)).toBe(false);
		expect(await requests.rekeyToken(`${P}missing`, `${P}hash_race`, `${P}hash_other`)).toBe(false);
	});

	it('release step 0073 blanks the stored links once, and a second run changes nothing', async () => {
		await stored('open');
		await stored('ended', { status: 'expired', expiresAt: '2026-01-01T00:00:00.000Z' });
		await requests.save(request('worked-out'));
		const mine = { _id: new RegExp(`^${P}`), ourUrl: { $type: 'string' } };
		const held = await PaymentRequestModel.countDocuments(mine).exec();
		expect(held).toBeGreaterThanOrEqual(2);

		const first = await blankStoredPayLinks(new Date('2026-12-24T00:00:00.000Z'));
		expect(first).toMatch(/^\d+ stored payment links? blanked; \d+ of them on a request still open/);
		expect(Number(first.split(' ')[0])).toBeGreaterThanOrEqual(held);
		expect(await PaymentRequestModel.countDocuments(mine).exec()).toBe(0);
		// Only the link went: the hash a customer's link is found by, and the rest of the request, are as they were.
		expect(await row('open')).toMatchObject({ ourUrl: null, tokenHash: `${P}hash_open`, status: 'active' });
		expect(await row('ended')).toMatchObject({ ourUrl: null, tokenHash: `${P}hash_ended`, status: 'expired' });
		expect((await requests.findByTokenHash(`${P}hash_open`))?.id).toBe(`${P}open`);

		const after = await PaymentRequestModel.find({ _id: new RegExp(`^${P}`) })
			.lean()
			.exec();
		expect(await blankStoredPayLinks(new Date('2026-12-24T00:00:00.000Z'))).toBe(
			'0 stored payment links blanked; 0 of them on a request still open, which gets a new link the first time it is sent again',
		);
		expect(
			await PaymentRequestModel.find({ _id: new RegExp(`^${P}`) })
				.lean()
				.exec(),
		).toEqual(after);
	});
});
