import { Inject, Injectable } from '@nestjs/common';
import type { OrderLine } from '@saha-textile/contracts';
import type { CategoryRepository, ProductRepository } from '@saha-textile/core-domain';

import { returnableNow } from '../catalog/returnable-now';
import { CATEGORY_REPOSITORY, PRODUCT_REPOSITORY } from '../infra/tokens';

/**
 * Freezes on each line of a sale whether the buyer may return it (owner decision H2: "an order line freezes the answer
 * at purchase"), and that its quantity is a length when it is cloth sold by the metre. Everything that makes order lines
 * passes them through here: the shop's checkout, Create order, lines added to an open order, and the counter, a counter
 * exchange's new bill included.
 */
@Injectable()
export class ReturnableAtSale {
	constructor(
		@Inject(PRODUCT_REPOSITORY) private readonly products: Pick<ProductRepository, 'findById'>,
		@Inject(CATEGORY_REPOSITORY) private readonly categories: Pick<CategoryRepository, 'findById'>,
	) {}

	/**
	 * The lines, each with its own product's answer of this moment: a set's pieces, free items and extras each have their
	 * own, never the set's. Copied value, kept as sold on purpose: a later change to the product or its category never
	 * changes what the buyer was told when they bought it. `soldBy` is copied the same way, though nothing can change it
	 * once an order has the product (P11). The reads run one after the other, because a counter exchange sells inside a
	 * transaction and a session takes one operation at a time.
	 */
	async onLines(lines: readonly OrderLine[]): Promise<OrderLine[]> {
		const answers = new Map<string, Pick<OrderLine, 'returnable' | 'soldBy'>>();
		const out: OrderLine[] = [];
		for (const line of lines) {
			let answer = answers.get(line.productId);
			if (!answer) {
				const product = await this.products.findById(line.productId, 'admin');
				answer = {
					returnable: await returnableNow(product ?? { returnable: null, categoryIds: [] }, this.categories),
					...(product?.soldBy === 'metre' ? { soldBy: product.soldBy } : {}),
				};
				answers.set(line.productId, answer);
			}
			out.push({ ...line, ...answer });
		}
		return out;
	}
}
