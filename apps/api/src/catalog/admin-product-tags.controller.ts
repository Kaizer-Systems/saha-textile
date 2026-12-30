import { Body, Controller, Delete, Get, Header, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { AdminProductTagListQuery, ProductTagWrite } from '@saha-textile/contracts';

import { Principal } from '../auth/ownership';
import { Audience, RequirePermissions, type AuthenticatedPrincipal } from '../auth/session.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { NotPlaceBound } from '../locations/place.decorator';
import { API_TAGS } from '../openapi-tags';
import { ProductTagsService } from './product-tags.service';

const actor = (principal: AuthenticatedPrincipal | undefined) => principal?.userId ?? null;

/** Products › Tags: staff's own names for groups of products. No public route answers with one. */
@ApiTags(API_TAGS.catalog)
@Audience('admin')
@NotPlaceBound('tags belong to the catalogue, the same at every location')
@Controller('admin/catalog/tags')
export class AdminProductTagsController {
	constructor(private readonly tags: ProductTagsService) {}

	@Get()
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('tag.index')
	@ApiOperation({ operationId: 'listProductTags', summary: 'Every product tag, its products and what uses it' })
	list(@Query(new ZodValidationPipe(AdminProductTagListQuery)) query: AdminProductTagListQuery) {
		return this.tags.list(query);
	}

	@Get('options')
	@Header('Cache-Control', 'no-store')
	// The names the product form and list, a sale, a launch and a coupon pick from: whoever may open one may read them.
	@RequirePermissions(['tag.index', 'product.index', 'event.index', 'coupon.index'])
	@ApiOperation({ operationId: 'listProductTagOptions', summary: 'The name of every product tag' })
	options() {
		return this.tags.options();
	}

	@Get(':id')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('tag.index')
	@ApiOperation({ operationId: 'getProductTag', summary: 'One product tag for the form' })
	detail(@Param('id') id: string) {
		return this.tags.detail(id);
	}

	@Post()
	@HttpCode(200)
	@RequirePermissions('tag.create')
	@ApiOperation({ operationId: 'createProductTag', summary: 'Add a product tag' })
	create(
		@Body(new ZodValidationPipe(ProductTagWrite)) body: ProductTagWrite,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.tags.save(null, body, actor(principal));
	}

	@Post(':id')
	@HttpCode(200)
	@RequirePermissions('tag.edit')
	@ApiOperation({ operationId: 'updateProductTag', summary: 'Rename a product tag or change its description' })
	update(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(ProductTagWrite)) body: ProductTagWrite,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.tags.save(id, body, actor(principal));
	}

	@Delete(':id')
	@HttpCode(200)
	@RequirePermissions('tag.destroy')
	@ApiOperation({
		operationId: 'deleteProductTag',
		summary:
			'Delete a product tag and take it off its products; refused while a sale, launch, coupon or page uses it',
	})
	remove(@Param('id') id: string, @Principal() principal: AuthenticatedPrincipal | undefined) {
		return this.tags.remove(id, actor(principal));
	}
}
