import { mainCategoryId, type Product } from '@saha-textile/contracts';
import { type CategoryRepository, productReturnable } from '@saha-textile/core-domain';

/**
 * Whether a buyer may return a product as things stand now, as the product form's Setup tab shows it (core
 * `productReturnable`). Its main category is read only when the product follows it.
 */
export async function returnableNow(
	product: Pick<Product, 'returnable' | 'categoryIds'>,
	categories: Pick<CategoryRepository, 'findById'> | null | undefined,
): Promise<boolean> {
	const id = product.returnable === null ? mainCategoryId(product.categoryIds) : null;
	return productReturnable(product.returnable, (id && (await categories?.findById(id))) || null);
}
