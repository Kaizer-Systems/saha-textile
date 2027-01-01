import { ExtraAlreadyGivenError } from '@saha-textile/core-domain';
import { describe, expect, it } from 'vitest';

import { AT, office, roleOf } from './office-memory';

/**
 * Role definitions (Users and Roles, 23 Dec 2026): making or changing a role is a grant like any other, so it needs what
 * it adds; its holders re-read what they hold in the same transaction; and only a role nobody holds is deleted.
 */
describe('RolesService', () => {
	const NEW = { key: 'catalog-editor', label: 'Catalog editor', baseRole: 'staff', permissions: ['product.index'] };

	it('lists and reads', async () => {
		const o = office();
		expect((await o.rolesService.list()).map((role) => role.key)).toEqual([
			'administrator',
			'store-manager',
			'packer',
		]);
		expect((await o.rolesService.get('r_packer')).label).toBe('Packer');
		expect(await o.refused(o.rolesService.get('gone'))).toBe('role_not_found');
	});

	describe('create', () => {
		it('persists and audits a new role', async () => {
			const o = office();
			const created = await o.rolesService.create('keeper', NEW as never, 'req_1');
			expect([created.key, created.description, o.roles.get(created.id)?.label]).toEqual([
				'catalog-editor',
				null,
				'Catalog editor',
			]);
			expect(o.rows).toMatchObject([
				{
					action: 'admin.role.create',
					entityType: 'role',
					actorUserId: 'keeper',
					severity: 'warn',
					retentionTier: 'financial_security',
					requestId: 'req_1',
				},
			]);
		});

		/** A caller who could set this would be minting a role this page then refuses to delete. */
		it('never accepts isSystem from the caller', async () => {
			const o = office();
			const created = await o.rolesService.create('boss', { ...NEW, isSystem: true } as never, null);
			expect(created.isSystem).toBe(false);
		});

		it('answers 409 rather than letting the unique index surface as a 500', async () => {
			const o = office();
			expect(await o.refused(o.rolesService.create('boss', { ...NEW, key: 'packer' } as never, null))).toBe(
				'role_key_taken',
			);
			expect(o.rolesRepo.create).not.toHaveBeenCalled();
		});

		it('refuses a permission or a level beyond the actor’s own, and an actor no longer active', async () => {
			const o = office();
			const make = (actor: string, over: object) =>
				o.refused(o.rolesService.create(actor, { ...NEW, ...over } as never, null));
			expect(await make('keeper', { permissions: ['payroll.index'] })).toBe('grant_beyond_own');
			expect(await make('keeper', { baseRole: 'admin' })).toBe('grant_above_own_level');
			o.hire('away', 'r_admin', { status: 'disabled' });
			expect([await make('away', {}), await make('nobody', {})]).toEqual([
				'Your account is not active',
				'Your account is not active',
			]);
		});
	});

	describe('update', () => {
		it('refuses a system role with a reason rather than a silent miss', async () => {
			const o = office();
			expect(
				await o.refused(
					o.rolesService.update('boss', 'r_admin', { expectedUpdatedAt: AT, label: 'Hijacked' }, null),
				),
			).toBe('system_role_closed');
			expect(o.rolesRepo.update).not.toHaveBeenCalled();
		});

		it('answers 404 for a role that does not exist, or went while it was being changed', async () => {
			const o = office();
			expect(
				await o.refused(o.rolesService.update('boss', 'missing', { expectedUpdatedAt: AT, label: 'X' }, null)),
			).toBe('role_not_found');
			o.rolesRepo.update.mockResolvedValueOnce(null);
			expect(
				await o.refused(o.rolesService.update('boss', 'r_packer', { expectedUpdatedAt: AT, label: 'X' }, null)),
			).toBe('role_not_found');
		});

		/** Otherwise the holders' screens would keep showing what they could do a moment ago. */
		it('invalidates every live holder when the permission set changes', async () => {
			const o = office();
			o.hire('second', 'r_packer');
			o.hire('third', 'r_packer');
			const result = await o.rolesService.update(
				'boss',
				'r_packer',
				{ expectedUpdatedAt: AT, permissions: ['product.index', 'order.index'] },
				null,
			);
			expect([result.invalidatedSessions, result.role.permissions]).toEqual([
				3,
				['product.index', 'order.index'],
			]);
			expect(['packer', 'second', 'third', 'keeper'].map((id) => o.people.get(id)?.permissionsVersion)).toEqual([
				2, 2, 2, 1,
			]);
			expect(o.rows.at(-1)).toMatchObject({ action: 'admin.role.update', metadata: {} });
		});

		/** The other half: a rename must not force everyone through a token rotation. */
		it('does not invalidate anybody for a new name or description', async () => {
			const o = office();
			const result = await o.rolesService.update(
				'boss',
				'r_packer',
				{ expectedUpdatedAt: AT, label: 'Renamed', description: 'Packs' } as never,
				null,
			);
			expect([result.invalidatedSessions, o.people.get('packer')?.permissionsVersion]).toEqual([0, 1]);
			expect(o.rolesRepo.update).toHaveBeenCalledWith(
				'r_packer',
				{ label: 'Renamed', description: 'Packs' },
				expect.anything(),
			);
		});

		it('does not invalidate when the same permissions are resent in another order', async () => {
			const o = office();
			const { permissions } = o.roles.get('r_store') as { permissions: string[] };
			const result = await o.rolesService.update(
				'boss',
				'r_store',
				{ expectedUpdatedAt: AT, permissions: [...permissions].reverse() } as never,
				null,
			);
			expect(result.invalidatedSessions).toBe(0);
		});

		/** All the form's ticks are sent, so an older form would give back what somebody took away meanwhile. */
		it('refuses a form filled from an older copy, before it asks what may be given, and writes nothing', async () => {
			const o = office();
			const copy = AT;
			o.roles.set('r_packer', roleOf({ id: 'r_packer', permissions: [], updatedAt: '2026-01-02T00:00:00.000Z' }));
			for (const permissions of [['order.index'], ['settings.edit']])
				expect(
					await o.refused(
						o.rolesService.update(
							'keeper',
							'r_packer',
							{ expectedUpdatedAt: copy, permissions } as never,
							null,
						),
					),
				).toBe('stale_revision');
			expect(o.roles.get('r_packer')?.permissions).toEqual([]);
			expect([o.rolesRepo.update.mock.calls, o.rows]).toEqual([[], []]);
		});

		/** One transaction: a holder that can't be written fails the whole change, so nobody is left half reached. */
		it('fails as a whole when a holder cannot be written, with no audit row', async () => {
			const o = office();
			o.usersRepo.bumpPermissionsVersions.mockRejectedValueOnce(new Error('write conflict'));
			expect(
				await o.refused(
					o.rolesService.update('boss', 'r_packer', { expectedUpdatedAt: AT, permissions: [] }, null),
				),
			).toBe('write conflict');
			expect(o.rows).toEqual([]);
		});

		it('leaves a See with each holder whose extra needs it, and says how many before the save', async () => {
			const o = office();
			// Two people hold an order extra on this role; one of them has the See by another role as well.
			o.extra('packer', 'order.edit');
			o.hire('second', 'r_packer');
			o.extra('second', 'order.edit');
			o.roles.set('r_more', roleOf({ id: 'r_more', permissions: ['order.index'] }));
			o.give('second', 'r_more');
			o.hire('third', 'r_packer');
			o.extra('third', 'product.edit');
			expect(await o.rolesService.seeKept('r_packer', ['order.index'])).toEqual({ people: 1 });
			const result = await o.rolesService.update(
				'boss',
				'r_packer',
				{ expectedUpdatedAt: AT, permissions: [] },
				'req_1',
			);
			expect(result.invalidatedSessions).toBe(3);
			expect(await o.holds('packer')).toEqual(expect.arrayContaining(['order.edit', 'order.index']));
			expect(o.rows).toMatchObject([
				{
					action: 'admin.user.extra.give',
					targetUserId: 'packer',
					metadata: { reason: 'see_kept_for_extras', sees: ['order.index'], roleKey: 'packer' },
				},
				{ action: 'admin.role.update', metadata: { peopleKeepingSee: 1 } },
			]);
		});

		it('is run once more when another request gave the same See at that moment, and skips a person gone', async () => {
			const o = office();
			o.extra('packer', 'order.edit');
			o.extrasRepo.give.mockRejectedValueOnce(new ExtraAlreadyGivenError('packer', 'order.index'));
			await o.rolesService.update('boss', 'r_packer', { expectedUpdatedAt: AT, permissions: [] }, null);
			expect(o.rolesRepo.update).toHaveBeenCalledTimes(2);
			o.usersRepo.findStanding.mockResolvedValue(null);
			o.roles.set('r_packer', { ...o.roles.get('r_packer'), permissions: ['order.index'] } as never);
			o.extras.splice(0, o.extras.length);
			o.extra('packer', 'order.edit');
			expect(await o.rolesService.seeKept('r_packer', ['order.index'])).toEqual({ people: 0 });
		});
	});

	describe('delete', () => {
		it('refuses a system role', async () => {
			const o = office();
			expect(await o.refused(o.rolesService.remove('boss', 'r_admin', null))).toBe('system_role_closed');
			expect(o.rolesRepo.deleteById).not.toHaveBeenCalled();
		});

		/** With one role per person, deleting a role in use would leave its holders with none. */
		it('refuses a role someone still holds, and deletes one nobody holds, audited', async () => {
			const o = office();
			expect(await o.refused(o.rolesService.remove('boss', 'r_packer', null))).toBe('role_in_use');
			o.roles.set('r_old', roleOf({ id: 'r_old', key: 'old', permissions: ['order.index'] }));
			expect(await o.rolesService.remove('boss', 'r_old', null)).toEqual({ invalidatedSessions: 0 });
			expect([o.roles.has('r_old'), o.rows.map((row) => row.action)]).toEqual([false, ['admin.role.delete']]);
			// The role's own record is written first, so it can't be given and deleted at the same moment.
			expect(o.rolesRepo.markHoldersChanging).toHaveBeenLastCalledWith('r_old', expect.anything());
		});

		it('answers 404 for a role that does not exist, or went at that moment', async () => {
			const o = office();
			expect(await o.refused(o.rolesService.remove('boss', 'missing', null))).toBe('role_not_found');
			o.roles.set('r_old', roleOf({ id: 'r_old' }));
			o.rolesRepo.deleteById.mockResolvedValueOnce(false);
			expect(await o.refused(o.rolesService.remove('boss', 'r_old', null))).toBe('role_not_found');
		});
	});
});
