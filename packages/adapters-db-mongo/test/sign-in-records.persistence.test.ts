import type { AdminInvite, OtpChallenge } from '@saha-textile/contracts';
import { InvitePendingError } from '@saha-textile/core-domain';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import {
	AdminInviteModel,
	AdminUserModel,
	AuthRateLimitModel,
	OtpChallengeModel,
	PinCredentialModel,
	pinCredentialId,
} from '../src/models/index';
import {
	MongoAdminInviteRepository,
	MongoAdminUserAuthRepository,
	MongoAuthRateLimitRepository,
	MongoOtpChallengeRepository,
} from '../src/repositories/auth.repository';
import { MongoTransactionManager } from '../src/transaction-manager';

import { hasMongoEnv } from './mongo-test-env';
import { allStored, type Doc, ownDatabase, put, refuseNext, stored } from './own-database';
import { AT, NOW } from './row-fixtures';

/** Codes, invites, attempt limits and an account's standing: what the server's own guards refuse and count. */
const at = (minutes: number) => new Date(Date.parse(NOW) + minutes * 60_000).toISOString();

describe.skipIf(!hasMongoEnv())('sign-in records under their guards (integration, rs0)', () => {
	ownDatabase('sign_in');
	beforeAll(async () => {
		for (const model of [AdminInviteModel, AdminUserModel, AuthRateLimitModel, OtpChallengeModel])
			await model.createIndexes();
	}, 120_000);
	afterEach(() => vi.restoreAllMocks());
	const transactions = new MongoTransactionManager();

	describe('one open code for an address', () => {
		const codes = new MongoOtpChallengeRepository();
		const challenge = (id: string, codeHash: string): OtpChallenge => ({
			id,
			identifier: 'hash-of-address',
			purpose: 'login',
			channel: 'email',
			codeHash,
			userId: null,
			attempts: 0,
			maxAttempts: 5,
			resendCount: 0,
			lastSentAt: NOW,
			ipHash: null,
			userAgentHash: null,
			createdAt: NOW,
			expiresAt: at(10),
			consumedAt: null,
			blockedAt: null,
		});

		it('writes again when another request opened the code a moment before', async () => {
			await codes.upsertActive(challenge('c1', 'first'));
			refuseNext(OtpChallengeModel, 'findOneAndUpdate', 11000);
			expect(await codes.upsertActive(challenge('c2', 'second'))).toEqual(challenge('c1', 'second'));
			expect((await allStored(OtpChallengeModel)).map((row) => [row['_id'], row['codeHash']])).toEqual([
				['c1', 'second'],
			]);
		});

		it('passes on any other refusal and writes nothing', async () => {
			refuseNext(OtpChallengeModel, 'findOneAndUpdate', 13, 'not authorized');
			await expect(codes.upsertActive(challenge('c1', 'first'))).rejects.toThrow('not authorized');
			expect(await allStored(OtpChallengeModel)).toEqual([]);
		});
	});

	describe('invites', () => {
		const invites = new MongoAdminInviteRepository();
		const invite = (id: string, over: Partial<AdminInvite> = {}): AdminInvite => ({
			id,
			emailNormalized: 'chitra@example.test',
			role: 'staff',
			permissions: [],
			roleId: null,
			extras: [],
			places: null,
			firstName: null,
			surname: null,
			staffId: null,
			invitedByUserId: 'owner',
			tokenHash: `hash-${id}`,
			createdAt: AT,
			expiresAt: at(60),
			acceptedAt: null,
			revokedAt: null,
			...over,
		});

		it('keeps one waiting invite for an address and says so for the second', async () => {
			const places = { worksAt: ['loc1'], looksAt: [], homeLocationId: 'loc1', everyPlace: 'none' as const };
			const first = invite('i1', { places, roleId: 'packer', extras: ['order.index'], staffId: 'stch0001' });
			await invites.create(first);
			await expect(invites.create(invite('i2'))).rejects.toThrow(InvitePendingError);
			expect(await invites.findById('i1')).toEqual(first);
			expect(await invites.findById('i2')).toBeNull();

			vi.spyOn(AdminInviteModel, 'create').mockRejectedValueOnce(
				Object.assign(new Error('not authorized'), { code: 13 }),
			);
			await expect(invites.create(invite('i3', { emailNormalized: 'dipa@example.test' }))).rejects.toThrow(
				'not authorized',
			);

			// Withdrawn, the address can be invited again, in the transaction that asks.
			expect(await invites.revoke('i1', NOW)).toBe(true);
			await transactions.withTransaction(async (context) => {
				await invites.create(invite('i2'), context);
				expect(await invites.findById('i2', context)).toEqual(invite('i2'));
				expect(await invites.findById('i2')).toBeNull();
				expect((await invites.listPending(context)).map((one) => one.id)).toEqual(['i2']);
			});
			expect((await invites.listPending()).map((one) => one.id)).toEqual(['i2']);
		});
	});

	describe('attempts in a window', () => {
		const limits = new MongoAuthRateLimitRepository();
		const key = 'ip:login:203.0.113.7';
		const row = () => stored(AuthRateLimitModel, key);

		it('takes a place while there is one, refuses past the limit, and starts again when the window ends', async () => {
			expect(await limits.take(key, 2, 600, NOW)).toEqual({ allowed: true, count: 1 });
			expect(await limits.take(key, 2, 600, at(1))).toEqual({ allowed: true, count: 2 });
			expect(await row()).toEqual({
				_id: key,
				key,
				scope: 'ip',
				action: 'login',
				blockedUntil: null,
				count: 2,
				firstSeenAt: new Date(NOW),
				lastSeenAt: new Date(at(1)),
				expiresAt: new Date(at(10)),
			});
			const full = await row();
			expect(await limits.take(key, 2, 600, at(2))).toEqual({ allowed: false, count: 2 });
			expect(await row()).toEqual(full);
			expect(await limits.take(key, 2, 600, at(10))).toEqual({ allowed: true, count: 1 });
			expect(await row()).toMatchObject({ firstSeenAt: new Date(at(10)), expiresAt: new Date(at(20)) });
		});

		it('never lets more through than the limit, however many ask at once', async () => {
			const answers = await Promise.all(Array.from({ length: 12 }, () => limits.take(key, 3, 600, NOW)));
			expect(answers.filter((answer) => answer.allowed)).toHaveLength(3);
			expect(await row()).toMatchObject({ count: 3 });
		});

		it('asks once more when another request made the row first', async () => {
			await limits.take(key, 5, 600, NOW);
			refuseNext(AuthRateLimitModel, 'findOneAndUpdate', 11000);
			expect(await limits.take(key, 5, 600, at(1))).toEqual({ allowed: true, count: 2 });
		});

		it('passes on any other refusal, the first time and the second', async () => {
			refuseNext(AuthRateLimitModel, 'findOneAndUpdate', 13, 'not authorized');
			await expect(limits.take(key, 5, 600, NOW)).rejects.toThrow('not authorized');
			vi.restoreAllMocks();
			refuseNext(AuthRateLimitModel, 'findOneAndUpdate', 11000);
			refuseNext(AuthRateLimitModel, 'findOneAndUpdate', 13, 'still not authorized');
			await expect(limits.take(key, 5, 600, NOW)).rejects.toThrow('still not authorized');
			expect(await row()).toBeNull();
		});

		it('gives a place back inside the window, never below none and never after it', async () => {
			await limits.take(key, 5, 600, NOW);
			await limits.giveBack(key, at(1));
			await limits.giveBack(key, at(2));
			expect(await row()).toMatchObject({ count: 0 });
			await limits.take(key, 5, 600, at(3));
			await limits.giveBack(key, at(10));
			expect(await row()).toMatchObject({ count: 1 });
		});
	});

	describe('an account’s standing', () => {
		const accounts = new MongoAdminUserAuthRepository();
		const person = (id: string, over: Doc = {}): Doc => ({ _id: id, role: 'staff', status: 'active', ...over });
		const numbers = async () =>
			(await allStored(AdminUserModel)).map((one) => [
				one['_id'],
				one['role'],
				one['status'],
				one['permissionsVersion'],
			]);

		it('reads who a person is, with an empty name as none', async () => {
			await put(
				AdminUserModel,
				person('u1', {
					email: 'asha@example.test',
					staffId: 'stas0001',
					displayName: ' Asha ',
					firstName: 'Asha',
					surname: 'Das',
					updatedAt: new Date('2026-12-30T06:00:00.000Z'),
				}),
				person('u2', { status: 'disabled', displayName: '  ' }),
			);
			expect(await accounts.findStanding('u1')).toEqual({
				id: 'u1',
				role: 'staff',
				status: 'active',
				email: 'asha@example.test',
				staffId: 'stas0001',
				displayName: 'Asha',
				firstName: 'Asha',
				surname: 'Das',
				updatedAt: '2026-12-30T06:00:00.000Z',
			});
			expect(await transactions.withTransaction((context) => accounts.findStanding('u2', context))).toEqual({
				id: 'u2',
				role: 'staff',
				status: 'disabled',
				email: null,
				staffId: null,
				displayName: null,
				firstName: null,
				surname: null,
				updatedAt: null,
			});
			expect(await accounts.findStanding('gone')).toBeNull();
			expect(await accounts.activeAmong(['u1', 'u2', 'gone'])).toEqual(['u1']);
			expect(await accounts.activeAmong([])).toEqual([]);
		});

		it('changes a level or a status only from what was read, and asks for fresh permissions', async () => {
			await put(AdminUserModel, person('u1'), person('u2', { permissionsVersion: 4 }), person('u3'));
			await accounts.setLevel('u1', 'admin');
			expect(await accounts.changeStatus('u2', 'active', 'disabled')).toBe(true);
			expect(await accounts.changeStatus('u2', 'active', 'disabled')).toBe(false);
			expect(await accounts.bumpPermissionsVersions(['u2', 'u3', 'gone'])).toBe(2);
			expect(await accounts.bumpPermissionsVersions([])).toBe(0);
			expect(await numbers()).toEqual([
				['u1', 'admin', 'active', 1],
				['u2', 'staff', 'disabled', 5],
				['u3', 'staff', 'active', 1],
			]);
		});

		it('counts a PIN attempt before it is checked, locks at the limit and starts again after the lock', async () => {
			const attempt = (now: string) =>
				accounts.reservePinAttempt({ adminUserId: 'u1', maxAttempts: 3, lockUntil: at(15), now });
			const pin = () => stored(PinCredentialModel, pinCredentialId('u1'));
			expect(await attempt(NOW)).toBeNull();
			await accounts.setPinHash('u1', 'hash-of-pin');
			expect([await attempt(NOW), await attempt(at(1))]).toEqual([1, 2]);
			expect(await pin()).toMatchObject({ failedPinAttempts: 2, pinLockedUntil: null });
			expect(await attempt(at(2))).toBe(3);
			expect(await pin()).toMatchObject({ failedPinAttempts: 3, pinLockedUntil: new Date(at(15)) });
			// Locked: no attempt is taken, and none is counted.
			expect(await attempt(at(3))).toBeNull();
			expect(await pin()).toMatchObject({ failedPinAttempts: 3 });
			expect(await attempt(at(15))).toBe(1);
			expect(await pin()).toMatchObject({ failedPinAttempts: 1, pinLockedUntil: null });
		});
	});
});
