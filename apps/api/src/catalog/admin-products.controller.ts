import { Body, Controller, Get, Header, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
	AdminProductListQuery,
	DiscontinueProduct,
	ProductBulkDiscontinueWrite,
	ProductBulkTagsWrite,
	ProductBulkWrite,
	ProductBundleWrite,
	ProductCreate,
	ProductMerchandisingWrite,
} from '@saha-textile/contracts';

import { Principal } from '../auth/ownership';
import { Audience, RequirePermissions, type AuthenticatedPrincipal } from '../auth/session.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { API_TAGS } from '../openapi-tags';
import { CatalogService } from './catalog.service';
import { ProductBuilderService } from './product-builder.service';
import { ProductBulkService } from './product-bulk.service';
import { ProductTagsService } from './product-tags.service';
import { NotPlaceBound } from '../locations/place.decorator';
import { priceNotAllowed, productRightsOf } from './product-rights';
import { AddsEachOnce, AddsOnce } from '../common/once/adds-once.decorator';

@ApiTags(API_TAGS.catalog)
@Audience('admin')
@NotPlaceBound('products belong to the catalogue, the same at every location; stock by location has its own routes')
@Controller('admin/catalog/products')
export class AdminProductsController {
	constructor(
		private readonly catalog: CatalogService,
		private readonly builder: ProductBuilderService,
		private readonly bulk: ProductBulkService,
		private readonly tags: ProductTagsService,
	) {}

	@Get()
	@Header('Cache-Control', 'no-store')
	// The product list is also what a commission rule's Product condition picks from: whoever may write commission
	// rules (Edit payroll or Pay payroll, as the commission routes ask) may read it. Changing a product has its own codes.
	@RequirePermissions(['product.index', 'payroll.edit', 'payroll.post'])
	@ApiOperation({ operationId: 'listAdminProducts', summary: 'List products for the admin, every status' })
	list(@Query(new ZodValidationPipe(AdminProductListQuery)) query: AdminProductListQuery) {
		return this.catalog.adminList(query);
	}

	@Get('replacement-targets')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('product.edit')
	@ApiOperation({
		operationId: 'listReplacementTargets',
		summary: 'Live products and collections a discontinued product may point to',
	})
	replacementTargets() {
		return this.catalog.replacementTargets();
	}

	@Get(':idOrSlug')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('product.index')
	@ApiOperation({ operationId: 'getAdminProduct', summary: 'Read one product and its variants for the admin form' })
	detail(@Param('idOrSlug') idOrSlug: string) {
		return this.catalog.adminDetail(idOrSlug);
	}

	@Post()
	@AddsOnce<AdminProductsController>('product', ({ builder }, { id }) => builder.created(id))
	@HttpCode(200)
	@RequirePermissions('product.create')
	@ApiOperation({ operationId: 'createProduct', summary: 'Add a product; it starts disabled' })
	create(
		@Body(new ZodValidationPipe(ProductCreate)) body: ProductCreate,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		// Field rule (ROLES-A change 5): a new product's price is a price; without Change prices it starts at 0.
		if (body.basePriceINR > 0 && !productRightsOf(principal).price) throw priceNotAllowed('basePriceINR');
		return this.builder.create(body, principal?.userId ?? null);
	}

	// ── Bulk actions on the product list (product bulk actions brief, 2026-11-19) ──
	// Up to 200 products; each answers for itself. `dryRun` says what would happen and changes nothing.

	@Post('bulk/go-live')
	@HttpCode(200)
	@Header('Cache-Control', 'no-store')
	// Users and Roles round 2: putting products live or taking them off the shop has its own permission.
	@RequirePermissions('product.publish')
	@ApiOperation({
		operationId: 'bulkGoLiveProducts',
		summary: 'Go Live for many products, each checked as on the form',
	})
	bulkGoLive(
		@Body(new ZodValidationPipe(ProductBulkWrite)) body: ProductBulkWrite,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.bulk.goLive(body, principal?.userId ?? null);
	}

	@Post('bulk/take-off')
	@HttpCode(200)
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('product.publish')
	@ApiOperation({ operationId: 'bulkTakeOffProducts', summary: 'Take live products off the shop' })
	bulkTakeOff(
		@Body(new ZodValidationPipe(ProductBulkWrite)) body: ProductBulkWrite,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.bulk.takeOff(body, principal?.userId ?? null);
	}

	@Post('bulk/discontinue')
	@HttpCode(200)
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('product.publish')
	@ApiOperation({
		operationId: 'bulkDiscontinueProducts',
		summary: 'Discontinue many products, one redirect for all',
	})
	bulkDiscontinue(
		@Body(new ZodValidationPipe(ProductBulkDiscontinueWrite)) body: ProductBulkDiscontinueWrite,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.bulk.discontinue(body, principal?.userId ?? null);
	}

	@Post('bulk/duplicate')
	@AddsEachOnce('product')
	@HttpCode(200)
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('product.create')
	@ApiOperation({ operationId: 'bulkDuplicateProducts', summary: 'Copy products as products that are not live yet' })
	bulkDuplicate(
		@Body(new ZodValidationPipe(ProductBulkWrite)) body: ProductBulkWrite,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.bulk.duplicate(body, principal?.userId ?? null);
	}

	@Post('bulk/delete')
	@HttpCode(200)
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('product.destroy')
	@ApiOperation({
		operationId: 'bulkDeleteProducts',
		summary: 'Delete products that were never live, stocked or ordered; the rest are refused',
	})
	bulkDelete(
		@Body(new ZodValidationPipe(ProductBulkWrite)) body: ProductBulkWrite,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.bulk.delete(body, principal?.userId ?? null);
	}

	@Post('bulk/tags')
	@HttpCode(200)
	@Header('Cache-Control', 'no-store')
	// The tags on a product are part of the product: the same permission as saving them from its form.
	@RequirePermissions('product.edit')
	@ApiOperation({
		operationId: 'bulkTagProducts',
		summary: 'Put tags on many products and take others off; a dry run names the tags they have',
	})
	bulkTags(
		@Body(new ZodValidationPipe(ProductBulkTagsWrite)) body: ProductBulkTagsWrite,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.tags.change(body, principal?.userId ?? null);
	}

	@Post(':idOrSlug/go-live')
	@HttpCode(200)
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('product.publish')
	@ApiOperation({
		operationId: 'goLiveProduct',
		summary: 'Put a product on sale, or list what stops it. The form and the list both call this',
	})
	goLive(@Param('idOrSlug') idOrSlug: string, @Principal() principal: AuthenticatedPrincipal | undefined) {
		return this.builder.goLive(idOrSlug, principal?.userId ?? null);
	}

	@Get(':idOrSlug/bundle')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('product.index')
	@ApiOperation({ operationId: 'getProductBundle', summary: "Read a bundle product's groups" })
	bundle(@Param('idOrSlug') idOrSlug: string) {
		return this.builder.bundle(idOrSlug);
	}

	@Post(':idOrSlug/bundle')
	@HttpCode(200)
	@RequirePermissions('product.edit')
	@ApiOperation({ operationId: 'saveProductBundle', summary: "Save a bundle product's groups" })
	saveBundle(
		@Param('idOrSlug') idOrSlug: string,
		@Body(new ZodValidationPipe(ProductBundleWrite)) body: ProductBundleWrite,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.builder.saveBundle(idOrSlug, body, principal?.userId ?? null);
	}

	@Post(':idOrSlug/discontinue')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('product.publish')
	@ApiOperation({ operationId: 'discontinueProduct', summary: 'Discontinue a product and write its redirect' })
	discontinue(
		@Param('idOrSlug') idOrSlug: string,
		@Body(new ZodValidationPipe(DiscontinueProduct)) body: DiscontinueProduct,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.catalog.discontinue(idOrSlug, body.replacementPath ?? null, principal?.userId ?? null);
	}

	@Post(':idOrSlug')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('product.edit')
	@ApiOperation({ operationId: 'updateProductMerchandising', summary: 'Save the product form fields' })
	update(
		@Param('idOrSlug') idOrSlug: string,
		@Body(new ZodValidationPipe(ProductMerchandisingWrite)) body: ProductMerchandisingWrite,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		// The save asks for Edit products; its prices and its live state are checked field by field inside.
		return this.catalog.updateMerchandising(idOrSlug, body, principal?.userId ?? null, productRightsOf(principal));
	}
}
