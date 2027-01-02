/** What a rule or a coupon covers by category (a price zone's category rule, a coupon for categories). */
export interface CategoryScope {
	categoryIds: readonly string[];
	/** Off: only products filed directly in one of the categories. On: also those in a category under it. */
	includeSubcategories: boolean;
}

/**
 * Whether the scope covers a product. `paths` holds each of the product's categories with its parents, the category
 * itself first: so the first of a path is where the product is filed, and the rest are the categories above it.
 */
export function coversCategory(scope: CategoryScope, paths: ReadonlyArray<readonly string[]>): boolean {
	return paths.some((path) =>
		path.some((id, index) => scope.categoryIds.includes(id) && (index === 0 || scope.includeSubcategories)),
	);
}
