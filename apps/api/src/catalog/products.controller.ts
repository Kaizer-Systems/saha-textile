import { Controller, Get, Header, Param, Query, UseInterceptors } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { CatalogSearchTrending, CatalogSearchTrendingQuery, type Product } from '@saha-textile/contracts';
import type { ProductFilter } from '@saha-textile/core-domain';

import { CatalogPublicService } from './catalog-public.service';
import { CatalogService } from './catalog.service';
import { LegacyAddressesService } from './legacy-addresses.service';
import { SearchInsightsService } from './search-insights.service';
import { Public } from '../auth/session.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { API_TAGS } from '../openapi-tags';
import { CatalogEtagInterceptor } from './catalog-etag.interceptor';
import { CatalogLocaleInterceptor } from './catalog-locale';

/** A product as the shop may have it: without its tags, which are for staff only. */
const forShop = ({ tags: _tags, ...product }: Product): Omit<Product, 'tags'> => product;

/**
 * PUBLIC catalog surface. It never accepts a `status` filter: only `live` products
 * are storefront-queryable (owner lock), and honouring a client-supplied status here
 * would let anyone read drafts and disabled products. Admin status filtering belongs
 * on the authenticated admin catalog surface (Chunk F), which passes `audience: 'admin'`.
 */
@ApiTags(API_TAGS.catalog)
@Controller('catalog/products')
/** Public catalog: browsing never requires an account (visibility is enforced by CatalogAudience). */
@Public()
@UseInterceptors(CatalogLocaleInterceptor, CatalogEtagInterceptor)
export class ProductsController {
	constructor(
		private readonly catalog: CatalogService,
		private readonly publicCatalog: CatalogPublicService,
		private readonly insights: SearchInsightsService,
		private readonly legacy: LegacyAddressesService,
	) {}

	@Get()
	@Header('Cache-Control', 'public, max-age=60, stale-while-revalidate=300')
	@ApiOperation({ operationId: 'listProducts', summary: 'List live products with filtering and pagination' })
	@ApiQuery({ name: 'page', required: false, type: Number })
	@ApiQuery({ name: 'pageSize', required: false, type: Number })
	@ApiQuery({ name: 'categoryId', required: false })
	@ApiQuery({ name: 'search', required: false })
	@ApiOkResponse({ description: 'Paginated list of live products' })
	async list(
		@Query('page') page?: string,
		@Query('pageSize') pageSize?: string,
		@Query('categoryId') categoryId?: string,
		@Query('search') search?: string,
	) {
		const filter: ProductFilter = {
			audience: 'public',
			page: page ? Number(page) : undefined,
			pageSize: pageSize ? Number(pageSize) : undefined,
			categoryId,
			search,
		};
		const found = await this.catalog.listProducts(filter);
		return { ...found, items: found.items.map(forShop) };
	}

	@Get('legacy-redirects')
	@Header('Cache-Control', 'no-store')
	@ApiOperation({ operationId: 'listLegacyRedirects', summary: 'Redirect rows for the storefront resolver' })
	legacyRedirects() {
		// Saved rows first, then retired categories' automatic rows; kept a few seconds per copy (A-06).
		return this.legacy.redirects();
	}

	@Get(':idOrSlug/relations')
	@Header('Cache-Control', 'public, max-age=60, stale-while-revalidate=300')
	@ApiOperation({
		operationId: 'productRelations',
		summary: 'Saved related, upsell, cross-sell, and bought-together cards',
	})
	relations(@Param('idOrSlug') idOrSlug: string) {
		return this.publicCatalog.relationCards(idOrSlug);
	}

	@Get(':idOrSlug/trending')
	@Header('Cache-Control', 'public, max-age=300, stale-while-revalidate=600')
	@ApiOperation({
		operationId: 'productTrending',
		summary: "Trending in this product's categories, topped up with its bestsellers",
	})
	async trending(
		@Param('idOrSlug') slug: string,
		@Query(new ZodValidationPipe(CatalogSearchTrendingQuery)) query: CatalogSearchTrendingQuery,
	): Promise<CatalogSearchTrending> {
		return CatalogSearchTrending.parse(await this.insights.trendingFor(slug, query.limit));
	}

	@Get(':idOrSlug/gallery')
	@Header('Cache-Control', 'public, max-age=60, stale-while-revalidate=300')
	@ApiOperation({ operationId: 'getProductGallery', summary: 'Gallery frames for quick view and the product page' })
	gallery(@Param('idOrSlug') idOrSlug: string) {
		return this.publicCatalog.gallery(idOrSlug);
	}

	@Get(':idOrSlug/view')
	@Header('Cache-Control', 'public, max-age=60, stale-while-revalidate=300')
	@ApiOperation({ operationId: 'getProductView', summary: 'Card and product-page read model for one live product' })
	@ApiQuery({ name: 'variant', required: false })
	view(@Param('idOrSlug') idOrSlug: string, @Query('variant') variant?: string) {
		return this.publicCatalog.page(idOrSlug, variant);
	}

	@Get(':idOrSlug')
	@ApiOperation({ operationId: 'getProduct', summary: 'Get a single product by id or slug' })
	async get(@Param('idOrSlug') idOrSlug: string) {
		return forShop(await this.catalog.getProduct(idOrSlug));
	}
}
