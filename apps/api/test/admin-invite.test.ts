import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import type { AdminInvite } from '@saha-textile/contracts';
import { AccountAlreadyExistsError } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { invitations, INVITED_PASSWORD, roleOf } from './office-memory';
import { wholeRound } from './waiting-messages-copy';

/**
 * Admin invites are the ENTIRE privilege-granting surface — there is no admin self-registration — so these assert the
 * properties that make that surface safe: the token never leaves in a response, the grant is checked against the
 * inviter when it is sent AND when it is accepted, both are audited under the seven-year tier, and consumption is
 * single-use.
 */

const placeWrite = (over: object = {}) => ({ worksAt: ['loc_a'], homeLocationId: null, ...over });

describe('AdminInviteService.create', () => {
	it('persists only the token hash and mails the plaintext exactly once', async () => {
		const h = invitations();
		const invite = await h.create({ email: ' New.Admin@Example.test' });

		expect(invite.emailNormalized).toBe('new.admin@example.test');
		// The stored value is a hash, and the plaintext appears only in the message.
		const token = h.sent[0]?.variables.token;
		expect([h.sent.length, h.sent[0]?.templateKey, h.sent[0]?.destination]).toEqual([
			1,
			'admin_invite',
			'new.admin@example.test',
		]);
		expect(invite.tokenHash).toBe(`hash(${token})`);
		// The code sends the admin's accept page on this deployment (owner, 23 Dec 2026), and the token alone as well,
		// and the staff ID the account will have.
		expect(h.sent[0]?.variables).toEqual({
			invite_url: `https://admin.example/auth/accept-invite?token=${token}`,
			token,
			// The role's name as the admin shows it, never its code (templates brief question i, 23 Dec 2026).
			role: 'Packer',
			staff_id: invite.staffId,
		});
		expect(invite.staffId).toMatch(/^pete\d{4}$/);
	});

	it('names an Admin invitation’s role as the admin shows it', async () => {
		const h = invitations();
		const invite = await h.create({ roleId: 'r_admin' });
		expect([h.sent[0]?.variables.role, invite.role]).toEqual(['Administrator', 'admin']);
	});

	it('audits the grant under the seven-year tier', async () => {
		const h = invitations();
		await h.create({ extras: ['product.edit'] }, 'keeper', 'req_1');
		expect(h.rows).toMatchObject([
			{
				action: 'admin.invite.create',
				// Privilege grants are security evidence, not routine catalog churn.
				retentionTier: 'financial_security',
				severity: 'warn',
				actorUserId: 'keeper',
				requestId: 'req_1',
				metadata: { roleKey: 'packer' },
			},
		]);
		// An extra brings its module's See, and no token material is in the audit trail.
		expect(h.rows[0]?.diffs.find((diff) => diff.field === 'extras')?.after).toEqual([
			'product.edit',
			'product.index',
		]);
		expect(JSON.stringify(h.rows)).not.toContain('hash(');
	});

	it('refuses to invite an address that already has an account', async () => {
		const h = invitations();
		await expect(h.create({ email: 'packer@example.test' })).rejects.toBeInstanceOf(BadRequestException);
		expect(await h.refused(h.create({ email: 'packer@example.test' }))).toBe('account_exists');
	});

	it('refuses a second invite while the first is still live, in words rather than a 500', async () => {
		const h = invitations();
		await h.create();
		const refused = await h.create({ email: 'New.Person@Example.test' }).catch((caught: unknown) => caught);
		expect((refused as BadRequestException).getResponse()).toMatchObject({
			issues: [{ code: 'invite_pending', message: 'An invitation is already pending for that address' }],
		});
		expect([h.sent.length, h.invites.length]).toEqual([1, 1]);
		const broken = new Error('database');
		h.invitesRepo.create.mockRejectedValueOnce(broken);
		await expect(h.create({ email: 'other@example.test' })).rejects.toBe(broken);
	});

	it('revokes an expired invite, audited, so the address can be invited again', async () => {
		const h = invitations();
		const stale = await h.create();
		stale.expiresAt = new Date(Date.now() - 1000).toISOString();

		const fresh = await h.create();
		expect(fresh.id).not.toBe(stale.id);
		expect(h.rows.map((row) => [row.action, row.entityId, row.metadata])).toEqual([
			['admin.invite.create', stale.id, { roleKey: 'packer' }],
			['admin.invite.revoke', stale.id, { reason: 'expired' }],
			['admin.invite.create', fresh.id, { roleKey: 'packer' }],
		]);
		// Another request withdrew it first: no second row says so.
		fresh.expiresAt = new Date(Date.now() - 1000).toISOString();
		h.invitesRepo.revoke.mockImplementationOnce(async (_id, at) => {
			fresh.revokedAt = at;
			return false;
		});
		await h.create();
		expect(h.actions().filter((action) => action === 'admin.invite.revoke')).toHaveLength(1);
	});

	it('sets an expiry in the future', async () => {
		const invite = await invitations().create();
		const days = (Date.parse(invite.expiresAt) - Date.parse(invite.createdAt)) / 86_400_000;
		expect(days).toBe(7);
	});

	it('gives only what the inviter may give, and uses up no staff ID for a refusal', async () => {
		const h = invitations();
		h.hire('away', 'r_admin', { status: 'disabled' });
		const no = (over: object, by = 'keeper') => h.refused(h.create(over, by));
		expect(await no({ roleId: 'r_admin' })).toBe('administrator_role_by_administrator_only');
		expect(await no({ extras: ['payroll.index'] })).toBe('grant_beyond_own');
		expect(await no({ roleId: 'gone' })).toBe('role_not_found');
		expect(await no({}, 'away')).toBe('Your account is not active');
		expect(await no({}, 'nobody')).toBe('Your account is not active');
		expect([h.reservations.reserve.mock.calls.length, h.sent.length, h.rows.length]).toEqual([0, 0, 0]);
	});

	it('carries places the inviter has themselves, given only with the right to set them', async () => {
		const h = invitations();
		h.places.set('keeper', { userId: 'keeper', worksAt: ['loc_a'], looksAt: [], homeLocationId: 'loc_a' } as never);
		const invite = await h.create({ places: placeWrite() }, 'keeper');
		expect(invite.places).toEqual({ worksAt: ['loc_a'], looksAt: [], homeLocationId: 'loc_a', everyPlace: 'none' });
		expect(
			await h.refused(
				h.create({ email: 'b@example.test', places: placeWrite({ worksAt: ['loc_b'] }) }, 'keeper'),
			),
		).toBe('places_beyond_own');
		h.roles.set('r_invites', roleOf({ id: 'r_invites', permissions: ['admin_user.create', 'order.index'] }));
		h.hire('inviter', 'r_invites');
		expect(await h.refused(h.create({ email: 'b@example.test', places: placeWrite() }, 'inviter'))).toBe(
			'places_not_yours',
		);
		// The older spelling reads as "works at every location"; the new choice wins when it is sent.
		const all = await h.create({ email: 'c@example.test', places: placeWrite({ maySeeAll: true }) });
		expect(all.places?.everyPlace).toBe('work');
		const look = await h.create({
			email: 'd@example.test',
			places: placeWrite({ looksAt: ['loc_b'], everyPlace: 'look', maySeeAll: true }),
		});
		expect(look.places).toEqual({
			worksAt: ['loc_a'],
			looksAt: ['loc_b'],
			homeLocationId: 'loc_a',
			everyPlace: 'look',
		});
	});
});

describe('AdminInviteService.resend', () => {
	it('ends the old link and starts a new one with the same person, role, places and staff ID, once', async () => {
		const h = invitations();
		const old = await h.create({ places: placeWrite() }, 'boss');
		const fresh = await h.service.resend(old.id, 'boss', 'req_2');
		expect(fresh).toMatchObject({
			emailNormalized: old.emailNormalized,
			firstName: 'Test',
			staffId: old.staffId,
			roleId: 'r_packer',
			places: old.places,
			invitedByUserId: 'boss',
		});
		expect([fresh?.id === old.id, old.revokedAt !== null, h.sent.length]).toEqual([false, true, 2]);
		expect(h.sent[1]?.variables.token).not.toBe(h.sent[0]?.variables.token);
		expect(h.rows.slice(1).map((row) => [row.action, row.metadata])).toEqual([
			['admin.invite.revoke', { reason: 'sent_again' }],
			['admin.invite.create', { roleKey: 'packer', resendOf: old.id }],
		]);
		// The second press finds the old one withdrawn: nothing is sent.
		expect(await h.service.resend(old.id, 'boss')).toBeNull();
		expect([h.sent.length, h.invites.length]).toEqual([2, 2]);
	});

	it('does nothing for one that is gone or from before the roles build, and checks who presses it', async () => {
		const h = invitations();
		const old = await h.create({ extras: ['payroll.index'] });
		expect(await h.service.resend('gone', 'boss')).toBeNull();
		expect(await h.refused(h.service.resend(old.id, 'keeper'))).toBe('grant_beyond_own');
		old.roleId = null;
		expect(await h.service.resend(old.id, 'boss')).toBeNull();
		expect(h.sent).toHaveLength(1);
	});

	it('sends an invitation from before staff IDs without one', async () => {
		const h = invitations();
		const old = await h.create();
		old.staffId = null;
		await h.service.resend(old.id, 'boss');
		expect(h.sent[1]?.variables).not.toHaveProperty('staff_id');
	});
});

describe('AdminInviteService.accept', () => {
	it('creates the account with the invited role and a verified address', async () => {
		const h = invitations();
		const invite = await h.create({ extras: ['product.edit'], places: placeWrite({ looksAt: ['loc_b'] }) });
		const user = await h.accept();

		expect(user).toMatchObject({
			role: 'staff',
			// Redeeming the link proves control of the mailbox it was sent to.
			emailVerified: true,
			email: 'new.person@example.test',
			displayName: 'Test Person',
			staffId: invite.staffId,
			adminProfile: { invitedByUserId: 'boss' },
		});
		expect(await h.holds(user.id)).toEqual(['order.index', 'product.edit', 'product.index']);
		expect(h.places.get(user.id)).toMatchObject({
			worksAt: ['loc_a'],
			looksAt: ['loc_b'],
			homeLocationId: 'loc_a',
			maySeeAll: false,
			maySwitch: true,
		});
		expect(h.usersRepo.setPasswordHash).toHaveBeenCalledWith(
			user.id,
			`argon2(${INVITED_PASSWORD})`,
			expect.anything(),
		);
		expect([
			h.usersRepo.setPinHash.mock.calls.length,
			h.usersRepo.setPreferredLoginMethod.mock.calls.length,
		]).toEqual([0, 0]);
	});

	it('sets a PIN, and signing in with it first, only when one is given; a one-word name has no trailing space', async () => {
		const h = invitations();
		await h.create({ surname: '' });
		const user = await h.accept({ pin: '482915', preferredLoginMethod: 'pin' });
		expect(user.displayName).toBe('Test');
		expect(h.usersRepo.setPinHash).toHaveBeenCalledWith(user.id, 'argon2(482915)', expect.anything());
		expect(h.usersRepo.setPreferredLoginMethod).toHaveBeenCalledWith(user.id, 'pin', expect.anything());
		await h.create({ email: 'second@example.test' });
		await h.accept({ preferredLoginMethod: 'pin' });
		expect(h.usersRepo.setPreferredLoginMethod).toHaveBeenCalledTimes(1);
	});

	it('refuses an invalid, expired, revoked or already-used token identically', async () => {
		const h = invitations();
		await expect(h.accept({ token: 'nope' })).rejects.toBeInstanceOf(UnauthorizedException);
		// Turned away before the slow hashing.
		expect(h.auth.hashPassword).not.toHaveBeenCalled();
		const words = 'Invalid or expired invitation';
		const invite = await h.create();
		invite.expiresAt = new Date(Date.now() - 1000).toISOString();
		await expect(h.accept()).rejects.toThrow(words);
		invite.expiresAt = new Date(Date.now() + 60_000).toISOString();
		await h.accept();
		await expect(h.accept()).rejects.toThrow(words);
		const other = await h.create({ email: 'other@example.test' });
		await h.service.revoke(other.id, 'boss');
		await expect(h.accept()).rejects.toThrow(words);
	});

	it('audits the acceptance', async () => {
		const h = invitations();
		await h.create();
		const user = await h.accept();
		expect(h.rows.at(-1)).toMatchObject({
			action: 'admin.invite.accept',
			actorUserId: user.id,
			targetUserId: user.id,
			metadata: { roleKey: 'packer' },
		});
	});

	it('says so when the address got an account since the invitation was sent', async () => {
		const h = invitations();
		await h.create();
		h.adminUsersRepo.create.mockRejectedValueOnce(new AccountAlreadyExistsError());
		expect(await h.refused(h.accept())).toBe('account_exists');
		const broken = new Error('database');
		h.invites[0]!.acceptedAt = null;
		h.adminUsersRepo.create.mockRejectedValueOnce(broken);
		await expect(h.accept()).rejects.toBe(broken);
	});

	describe('checks the grant again, as things are now', () => {
		/** Undoes what the failed transaction wrote, as the database would. */
		const invited = async (over: object = {}, by = 'keeper') => {
			const h = invitations();
			h.places.set('keeper', {
				userId: 'keeper',
				worksAt: ['loc_a'],
				looksAt: [],
				homeLocationId: 'loc_a',
			} as never);
			const invite = await h.create(over, by);
			const run = h.transactions.withTransaction;
			h.transactions.withTransaction = async (work) => {
				const before = { ...invite };
				try {
					return await run(work);
				} catch (error) {
					Object.assign(invite, before);
					throw error;
				}
			};
			return { h, invite };
		};
		type Office = Awaited<ReturnType<typeof invited>>;
		const VOID: [string, (it: Office) => unknown, object?][] = [
			['the inviter was switched off', ({ h }) => (h.people.get('keeper')!.status = 'disabled')],
			['the inviter’s account is gone', ({ h }) => h.people.delete('keeper')],
			['the role was deleted', ({ h }) => h.roles.delete('r_packer')],
			[
				'the inviter lost a permission the role carries',
				({ h }) => h.roles.set('r_packer', roleOf({ id: 'r_packer', permissions: ['payroll.index'] })),
			],
			[
				'the inviter lost an extra it carries',
				({ h }) => h.roles.set('r_store', roleOf({ id: 'r_store', permissions: ['order.index'] })),
				{ extras: ['product.edit'] },
			],
			[
				'the inviter may no longer set places',
				({ h }) => h.roles.set('r_store', roleOf({ id: 'r_store', permissions: ['order.index'] })),
				{ places: placeWrite() },
			],
			['the inviter left that place', ({ h }) => h.places.delete('keeper'), { places: placeWrite() }],
			['it is from before the roles build', ({ invite }) => (invite.roleId = null)],
			['it carries no name', ({ invite }) => (invite.firstName = null)],
			['it carries no surname at all', ({ invite }) => (invite.surname = null)],
			['it carries no staff ID', ({ invite }) => (invite.staffId = null)],
		];

		it.each(VOID)('is void when %s', async (_why, change, over) => {
			const it = await invited(over);
			change(it);
			expect(await it.h.refused(it.h.accept())).toBe('invitation_void');
			expect(it.invite.revokedAt).toEqual(expect.any(String));
			expect(it.h.rows.at(-1)).toMatchObject({
				action: 'admin.invite.revoke',
				actorUserId: 'keeper',
				metadata: { reason: 'grant_no_longer_stands' },
			});
			expect([...it.h.people.keys()].filter((id) => id.startsWith('adm_'))).toEqual([]);
		});

		it('writes no row when someone withdrew it at that moment', async () => {
			const { h } = await invited();
			h.roles.delete('r_packer');
			h.invitesRepo.revoke.mockResolvedValueOnce(false);
			expect(await h.refused(h.accept())).toBe('invitation_void');
			expect(h.actions()).toEqual(['admin.invite.create']);
		});

		it('gives an extra its See where the role lost it, and nothing for a code no longer in the registry', async () => {
			const { h, invite } = await invited({ extras: ['order.edit'] }, 'boss');
			expect(invite.extras).toEqual(['order.edit']);
			h.roles.set('r_packer', roleOf({ id: 'r_packer', key: 'packer' }));
			(invite.extras as string[]).push('warp_drive.use');
			const user = await h.accept();
			expect(
				h.extras.filter((row) => row.userId === user.id).map((row) => [row.code, row.givenByUserId]),
			).toEqual([
				['order.edit', 'boss'],
				['order.index', 'boss'],
			]);
		});
	});
});

describe('what became of an invitation’s email', () => {
	it.each([
		['sent', 'sent', 0],
		['failed', 'failed', 0],
		['suppressed_channel_disabled', 'not_sent', 0],
		['queued', 'waiting', 1],
	])('is told as it is (%s)', async (status, emailStatus, left) => {
		const h = invitations();
		h.notifications.send.mockResolvedValue({ status } as never);
		const invite = await h.create();
		expect([invite.emailStatus, h.waiting.rows.size]).toEqual([emailStatus, left]);
		h.waiting.rows.clear();
		expect(await h.service.resend(invite.id, 'boss')).toMatchObject({ emailStatus });
		expect(h.waiting.rows.size).toBe(left);
	});
});

describe('an invitation whose email a stopped server did not send', () => {
	/** Saved, and then the server stops; `round` is another copy looking for what was left. */
	const left = async () => {
		const h = invitations();
		h.notifications.send.mockRejectedValueOnce(new Error('the server stopped'));
		expect(await h.create()).toMatchObject({ emailStatus: 'waiting' });
		const [invite] = h.invites as [AdminInvite];
		expect([h.sent, [...h.waiting.rows.keys()]]).toEqual([[], [`admin_invite:${invite.id}`]]);
		const round = () => {
			h.waiting.rows.forEach((row) => (row.heldUntil = 0));
			return h.waiting.service.round(wholeRound);
		};
		return { ...h, invite, round };
	};

	it('is emailed by another copy, with a link that opens it', async () => {
		const h = await left();
		expect(JSON.stringify([...h.waiting.rows.values()])).not.toMatch(/secret|example\.test/);
		expect(await h.round()).toBe('finished 1');
		expect(h.sent).toMatchObject([
			{ destination: 'new.person@example.test', idempotencyKey: `admin_invite:${h.invite.id}` },
		]);
		expect(await h.accept()).toMatchObject({ email: 'new.person@example.test' });
	});

	it('has the link it was made with, when the server’s key changed in between', async () => {
		const h = await left();
		h.auth.messageSecrets.mockImplementationOnce((id: string) => ['made with the new key', `secret-of-${id}`]);
		await h.round();
		expect(h.sent[0]?.variables.token).toBe(`secret-of-${h.invite.id}`);
	});

	it('is left to the copy that is sending it', async () => {
		const h = await left();
		h.notifications.send.mockResolvedValueOnce({ status: 'queued' } as never);
		expect(await h.round()).toBeUndefined();
		expect(h.waiting.rows.size).toBe(1);
	});

	it('is not emailed any more when its link would open nothing', async () => {
		for (const over of [
			(invite: AdminInvite) => (invite.acceptedAt = invite.createdAt),
			(invite: AdminInvite) => (invite.revokedAt = invite.createdAt),
			(invite: AdminInvite) => (invite.expiresAt = invite.createdAt),
			(invite: AdminInvite) => (invite.id = 'another'),
			(invite: AdminInvite) => (invite.roleId = 'gone'),
			(invite: AdminInvite) => (invite.tokenHash = 'made with a key that is gone'),
		]) {
			const h = await left();
			over(h.invite);
			expect(await h.round()).toBe('finished 1');
			expect([h.sent, h.waiting.rows.size]).toEqual([[], 0]);
		}
	});
});

describe('the invitations waiting', () => {
	it('are listed with the role’s name and never the token', async () => {
		const h = invitations();
		expect(await h.service.listPending()).toEqual([]);
		const invite = await h.create({ extras: ['product.index'] });
		h.invites.push({ ...(invite as AdminInvite), id: 'inv_old', roleId: null }, {
			...(invite as AdminInvite),
			id: 'inv_gone',
			roleId: 'gone',
		} as AdminInvite);
		const waiting = await h.service.listPending();
		expect(waiting.map((one) => [one.id, one.roleLabel])).toEqual([
			[invite.id, 'Packer'],
			['inv_old', null],
			['inv_gone', null],
		]);
		expect(waiting[0]).toMatchObject({ emailNormalized: 'new.person@example.test', extras: ['product.index'] });
		expect(JSON.stringify(waiting)).not.toContain('hash(');
	});

	it('are withdrawn once, audited', async () => {
		const h = invitations();
		const invite = await h.create();
		await h.service.revoke(invite.id, 'boss', 'req_3');
		await h.service.revoke(invite.id, 'boss');
		await h.service.revoke('gone', 'boss');
		expect(h.rows.slice(1)).toMatchObject([
			{ action: 'admin.invite.revoke', entityId: invite.id, requestId: 'req_3', metadata: {} },
		]);
	});
});
