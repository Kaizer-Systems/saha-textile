import { randomUUID } from 'node:crypto';

import { PaymentRequest } from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import { MongoTransactionManager } from '../src/transaction-manager';
import { PaymentRequestModel } from '../src/models/orders-build.model';
import { MongoPaymentRequestRepository } from '../src/repositories/orders-build.repository';
import { hasMongoEnv, runPrefix } from './mongo-test-env';

/**
 * The cancel claim on a payment request (B1b's race test, 19 Dec 2026): one conditional write that only one caller
 * wins, given back by its holder only, and taken over once the holder's time has run out on the database's clock.
 */
describe.runIf(hasMongoEnv())('a payment request’s cancel claim (rs0)', () => {
	const P = runPrefix('reqclaim');
	const requests = new MongoPaymentRequestRepository();

	const request = (key: string, status = 'active') =>
		PaymentRequest.parse({
			id: `${P}${key}`,
			orderId: `${P}order`,
			number: `CLAIM-${key}/Q1`,
			gateway: 'paypal',
			currency: 'USD',
			amount: 10,
			amountINR: 900,
			rateFromINR: 0.011,
			markupPercent: 6,
			gatewayRequestId: `${P}inv_${key}`,
			gatewayUrl: null,
			tokenHash: `${P}hash_${key}_${randomUUID()}`,
			sentTo: { email: null, mobile: null },
			expiresAt: '2099-01-01T00:00:00Z',
			status,
			createdBy: 'adm',
			createdAt: new Date().toISOString(),
		});

	beforeAll(async () => {
		await connectMongo();
	});

	afterAll(async () => {
		await PaymentRequestModel.deleteMany({ _id: new RegExp(`^${P}`) }).exec();
		await disconnectMongo();
	});

	it('lets one of two callers at once claim the request, and refuses one that is not active', async () => {
		await requests.save(request('one'));
		const [first, second] = await Promise.all([
			requests.claimCancel(`${P}one`, 'copy-a', 60_000),
			requests.claimCancel(`${P}one`, 'copy-b', 60_000),
		]);
		expect([first, second].filter(Boolean)).toHaveLength(1);
		expect((first ?? second)?.id).toBe(`${P}one`);
		const stored = await PaymentRequestModel.findById(`${P}one`)
			.lean<{ cancelClaimBy: string; cancelClaimUntil: Date }>()
			.exec();
		expect(['copy-a', 'copy-b']).toContain(stored?.cancelClaimBy);
		expect(stored?.cancelClaimUntil.getTime()).toBeGreaterThan(Date.now() + 50_000);
		await requests.save(request('done', 'cancelled'));
		expect(await requests.claimCancel(`${P}done`, 'copy-a', 60_000)).toBeNull();
		expect(await requests.claimCancel(`${P}missing`, 'copy-a', 60_000)).toBeNull();
	});

	it('gives the claim back only for its holder, so the request can be claimed again', async () => {
		await requests.save(request('two'));
		expect(await requests.claimCancel(`${P}two`, 'copy-a', 60_000)).not.toBeNull();
		await requests.releaseCancel(`${P}two`, 'copy-b');
		expect(await requests.claimCancel(`${P}two`, 'copy-b', 60_000)).toBeNull();
		await requests.releaseCancel(`${P}two`, 'copy-a');
		expect(await requests.claimCancel(`${P}two`, 'copy-b', 60_000)).not.toBeNull();
	});

	it('lets a claim whose time ran out on the database’s clock be taken over', async () => {
		await requests.save(request('three'));
		// A copy that stopped mid-cancel: its claim already ended by the database's clock.
		expect(await requests.claimCancel(`${P}three`, 'copy-stopped', -1)).not.toBeNull();
		expect(await requests.claimCancel(`${P}three`, 'copy-b', 60_000)).not.toBeNull();
		const stored = await PaymentRequestModel.findById(`${P}three`).lean<{ cancelClaimBy: string }>().exec();
		expect(stored?.cancelClaimBy).toBe('copy-b');
		// A later save of the request leaves the claim where it is.
		await requests.save({ ...request('three'), lastCheckedAt: new Date().toISOString() });
		expect(await requests.claimCancel(`${P}three`, 'copy-c', 60_000)).toBeNull();
	});

	it('ends a request once, in the caller’s transaction, and only while it is active', async () => {
		const tx = new MongoTransactionManager();
		await requests.save(request('four'));
		const end = (to: Parameters<typeof requests.endActive>[1]) =>
			tx.withTransaction((context) => requests.endActive(`${P}four`, to, context));
		const failed = new Error('the rest of the step failed');
		await expect(
			tx.withTransaction(async (context) => {
				expect(await requests.endActive(`${P}four`, { status: 'paid' }, context)).toBe(true);
				throw failed;
			}),
		).rejects.toBe(failed);
		expect((await requests.findById(`${P}four`))?.status).toBe('active');
		const ends = await Promise.all([end({ status: 'replaced', replacedBy: `${P}new` }), end({ status: 'paid' })]);
		expect([...ends].sort()).toEqual([false, true]);
		const stored = await requests.findById(`${P}four`);
		expect(stored).toMatchObject(
			ends[0] ? { status: 'replaced', replacedBy: `${P}new` } : { status: 'paid', replacedBy: null },
		);
		expect(await end({ status: 'paid' })).toBe(false);
	});
});
