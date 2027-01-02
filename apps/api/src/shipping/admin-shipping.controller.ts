import {
	BadRequestException,
	Body,
	Controller,
	Delete,
	Get,
	Header,
	HttpCode,
	Param,
	Post,
	Query,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
	ShippingExceptionUpdate,
	ShippingExceptionWrite,
	ShippingRuleSetActivate,
	ShippingRuleSetCreate,
	ShippingRuleSetSave,
	ShippingCartTryRequest,
	ShippingSettingsWrite,
	ShippingTryRequest,
	AdminShippingOverview,
	AdminShippingRuleSetDetail,
	ShippingTryResult,
	ShippingCartTryResult,
	ShippingRuleSetActivateResult,
	ShippingException,
} from '@saha-textile/contracts';

import { Principal } from '../auth/ownership';
import { Audience, RequirePermissions, type AuthenticatedPrincipal } from '../auth/session.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { Returns } from '../common/returns.decorator';
import { API_TAGS } from '../openapi-tags';
import { ShippingAdminService } from './shipping-admin.service';
import { NotPlaceBound } from '../locations/place.decorator';
import { AddsOnce } from '../common/once/adds-once.decorator';

const actor = (principal: AuthenticatedPrincipal | undefined) => principal?.userId ?? null;

/** A delete names the revision it was asked from, so a changed rule set is never deleted unseen. */
const revisionOf = (raw: string | undefined): number => {
	const revision = Number(raw);
	if (!Number.isInteger(revision) || revision < 0) {
		throw new BadRequestException({
			issues: [{ path: 'revision', message: 'A revision is required', code: 'revision_required' }],
		});
	}
	return revision;
};

/**
 * Admin › Shipping (brief approved 2026-11-19): Overview, Rule sets and the builder, Where rules
 * apply. Reading and Try it need `shipping.index`; adding needs `shipping.create`, changing and
 * making active `shipping.edit`, deleting `shipping.destroy`.
 */
@ApiTags(API_TAGS.shipping)
@Audience('admin')
@NotPlaceBound('shipping rule sets are one setting for the whole company')
@Controller('admin/shipping')
export class AdminShippingController {
	constructor(private readonly shipping: ShippingAdminService) {}

	@Get('overview')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('shipping.index')
	@Returns(AdminShippingOverview)
	@ApiOperation({
		operationId: 'getShippingOverview',
		summary: 'Zone settings, rule sets, exception count and the checks',
	})
	overview() {
		return this.shipping.overview();
	}

	@Post('settings')
	@HttpCode(200)
	@RequirePermissions('shipping.edit')
	@Returns(AdminShippingOverview)
	@ApiOperation({
		operationId: 'saveShippingSettings',
		summary: 'Save how each zone is priced and the path for orders sent abroad',
	})
	saveSettings(
		@Body(new ZodValidationPipe(ShippingSettingsWrite)) body: ShippingSettingsWrite,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.shipping.saveSettings(body, actor(principal));
	}

	@Get('rule-sets')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('shipping.index')
	@ApiOperation({
		operationId: 'listShippingRuleSets',
		summary: 'Every rule set, pre-made and own, with where each is used',
	})
	list() {
		return this.shipping.list();
	}

	@Post('rule-sets')
	@AddsOnce<AdminShippingController>('shippingRuleSet', ({ shipping }, { id }) => shipping.detail(id))
	@HttpCode(200)
	@RequirePermissions('shipping.create')
	@Returns(AdminShippingRuleSetDetail)
	@ApiOperation({ operationId: 'createShippingRuleSet', summary: 'Start a rule set: blank, or a copy of another' })
	create(
		@Body(new ZodValidationPipe(ShippingRuleSetCreate)) body: ShippingRuleSetCreate,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.shipping.create(body, actor(principal));
	}

	@Post('try')
	@HttpCode(200)
	@RequirePermissions('shipping.index')
	@Returns(ShippingTryResult)
	@ApiOperation({
		operationId: 'tryShippingRuleSet',
		summary: 'Price rule blocks on real products without saving anything',
	})
	tryIt(@Body(new ZodValidationPipe(ShippingTryRequest)) body: ShippingTryRequest) {
		return this.shipping.tryRuleSet(body);
	}

	@Post('try-cart')
	@HttpCode(200)
	@RequirePermissions('shipping.index')
	@Returns(ShippingCartTryResult)
	@ApiOperation({
		operationId: 'tryShippingCart',
		summary: 'Price a cart with the live settings, exceptions and active versions (the cart tester)',
	})
	tryCart(@Body(new ZodValidationPipe(ShippingCartTryRequest)) body: ShippingCartTryRequest) {
		return this.shipping.tryCart(body);
	}

	@Get('category-usage/:id')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('shipping.index')
	@ApiOperation({
		operationId: 'getShippingCategoryUsage',
		summary: 'How many products use a category’s charges, and how many set their own',
	})
	categoryUsage(@Param('id') id: string) {
		return this.shipping.categoryUsage(id);
	}

	@Get('rule-sets/:id')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('shipping.index')
	@Returns(AdminShippingRuleSetDetail)
	@ApiOperation({
		operationId: 'getShippingRuleSet',
		summary: 'One rule set with its versions, where it is used and its checks',
	})
	detail(@Param('id') id: string) {
		return this.shipping.detail(id);
	}

	@Post('rule-sets/:id')
	@HttpCode(200)
	@RequirePermissions('shipping.edit')
	@Returns(AdminShippingRuleSetDetail)
	@ApiOperation({
		operationId: 'saveShippingRuleSet',
		summary: 'Save the working copy; the active version keeps pricing checkout',
	})
	save(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(ShippingRuleSetSave)) body: ShippingRuleSetSave,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.shipping.save(id, body, actor(principal));
	}

	@Post('rule-sets/:id/activate')
	@HttpCode(200)
	@RequirePermissions('shipping.edit')
	@Returns(ShippingRuleSetActivateResult)
	@ApiOperation({
		operationId: 'activateShippingRuleSet',
		summary: 'Make the saved working copy the new active version',
	})
	activate(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(ShippingRuleSetActivate)) body: ShippingRuleSetActivate,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.shipping.activate(id, body, actor(principal));
	}

	@Delete('rule-sets/:id')
	@HttpCode(200)
	@RequirePermissions('shipping.destroy')
	@ApiOperation({ operationId: 'deleteShippingRuleSet', summary: 'Delete an own rule set that is not used anywhere' })
	async remove(
		@Param('id') id: string,
		@Query('revision') revision: string | undefined,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		await this.shipping.remove(id, revisionOf(revision), actor(principal));
		return { ok: true };
	}

	@Get('exceptions')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('shipping.index')
	@ApiOperation({ operationId: 'listShippingExceptions', summary: 'Category and product exceptions, per zone' })
	exceptions() {
		return this.shipping.listExceptions();
	}

	@Post('exceptions')
	@AddsOnce<AdminShippingController>('shippingException', ({ shipping }, { id }) => shipping.exception(id))
	@HttpCode(200)
	@RequirePermissions('shipping.create')
	@Returns(ShippingException)
	@ApiOperation({ operationId: 'createShippingException', summary: 'Add a category or product exception' })
	createException(
		@Body(new ZodValidationPipe(ShippingExceptionWrite)) body: ShippingExceptionWrite,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.shipping.saveException(null, body, actor(principal));
	}

	@Post('exceptions/:id')
	@HttpCode(200)
	@RequirePermissions('shipping.edit')
	@Returns(ShippingException)
	@ApiOperation({ operationId: 'updateShippingException', summary: 'Change an exception' })
	updateException(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(ShippingExceptionUpdate)) { expectedUpdatedAt, ...body }: ShippingExceptionUpdate,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.shipping.saveException(id, body, actor(principal), expectedUpdatedAt);
	}

	@Delete('exceptions/:id')
	@HttpCode(200)
	@RequirePermissions('shipping.destroy')
	@ApiOperation({
		operationId: 'deleteShippingException',
		summary: 'Remove an exception; the site-wide choice applies again',
	})
	async removeException(@Param('id') id: string, @Principal() principal: AuthenticatedPrincipal | undefined) {
		await this.shipping.removeException(id, actor(principal));
		return { ok: true };
	}
}
