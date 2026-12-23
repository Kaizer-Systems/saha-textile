import { ForbiddenException } from '@nestjs/common';

import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { codedRefusal } from '../common/coded-refusal';

/**
 * The two rights a product save is checked against field by field (Users and Roles round 2; ROLES-A change 5:
 * "Change prices" and "Put products live or take them off" could be walked around through the plain product save,
 * which asks only for Edit products). The route still asks for its own permission; these are judged inside the
 * save, on what the save would CHANGE against what is stored, so someone without the right may still save the form
 * as long as the prices and the live state come back as they were.
 */
export interface ProductRights {
	/** Change prices: a product's and a variant's MRP and selling price, add-on prices, a bundle's pricing. */
	price: boolean;
	/** Put products live or take them off the shop: the status and Show on shop. */
	publish: boolean;
}

export const productRightsOf = (principal: Pick<AuthenticatedPrincipal, 'permissions'> | undefined): ProductRights => ({
	price: principal?.permissions.includes('product.price') ?? false,
	publish: principal?.permissions.includes('product.publish') ?? false,
});

/** A save that would change a price without Change prices. */
export const priceNotAllowed = (field: string): ForbiddenException =>
	new ForbiddenException(
		codedRefusal('product_price_not_allowed', 'Changing a price needs the Change prices permission.', field, {
			permission: 'product.price',
		}),
	);

/** A save that would put a product live, take it off or hide it without the permission for it. */
export const publishNotAllowed = (field: string): ForbiddenException =>
	new ForbiddenException(
		codedRefusal(
			'product_publish_not_allowed',
			'Putting a product live or taking it off the shop needs its own permission.',
			field,
			{ permission: 'product.publish' },
		),
	);
