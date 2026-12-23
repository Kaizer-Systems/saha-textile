import type { PermissionCode } from '@saha-textile/contracts';

import { RoleModel, type RoleDoc } from '../models/index';
import { carryPermissionSplits } from './users-and-roles';

/**
 * Steps a role held before, which now ALSO ask for "Give money back" (owner, 22 and 23 Dec 2026). No split gives
 * that permission: handing out refunds is the owner's own decision, role by role. So these are listed, not granted.
 */
const NOW_ALSO_NEEDS_REFUND: readonly { held: PermissionCode; step: string }[] = [
	{ held: 'customer.update', step: "a gift card's money back to its buyer" },
	{ held: 'cash.count', step: 'a counter exchange that hands money back' },
];

/**
 * Migration 0047: the steps the place-guard build moved onto other permissions (Users and Roles round 2, on the
 * server). The splits added to `PERMISSION_SPLITS` since migration 0043 ran are carried the same way, by the same
 * step: a role made before that holds "Edit orders" gains "Make e-invoices and e-way bills" (an order's e-invoice
 * and e-way bill); one that holds the cash sheet gains "Create order" and "Returns and exchanges" (a counter sale
 * and a counter exchange, audit D-02); one that holds "Add products" gains "Change prices" (a new product's price).
 * Each role is marked per split, so a second run adds nothing and a permission the owner later takes off stays off.
 *
 * Then it lists, and changes nothing for, the roles that keep a step only by being given "Give money back".
 */
export async function carryStepsMovedByThePlaceGuard(): Promise<string> {
	const carried = await carryPermissionSplits();
	const lacking: string[] = [];
	for (const { held, step } of NOW_ALSO_NEEDS_REFUND) {
		const roles = await RoleModel.find(
			{ isSystem: false, $and: [{ permissions: held }, { permissions: { $ne: 'refund.action' } }] },
			{ key: 1 },
		)
			.lean<Pick<RoleDoc, '_id' | 'key'>[]>()
			.exec();
		if (roles.length)
			lacking.push(
				`${step} now also needs "Give money back", which these roles do not hold: ${roles.map((role) => role.key).join(', ')}`,
			);
	}
	return [
		carried,
		...(lacking.length ? lacking : ['no role loses a step that now also needs "Give money back"']),
	].join('. ');
}
