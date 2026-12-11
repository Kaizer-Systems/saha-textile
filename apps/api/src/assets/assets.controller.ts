import { Body, Controller, Delete, Get, Header, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
	AssetDisposal,
	AssetLedgerTieQuery,
	FixedAssetEdit,
	FixedAssetWrite,
	RecurringEntryEdit,
	RecurringEntryWrite,
	YearMonth,
} from '@saha-textile/contracts';
import { assetRulesOn, istDay } from '@saha-textile/core-domain';

import { Principal } from '../auth/ownership';
import { Audience, RequirePermissions, type AuthenticatedPrincipal } from '../auth/session.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { API_TAGS } from '../openapi-tags';
import { AssetsService } from './assets.service';
import { RecurringService } from './recurring.service';

/** Fixed assets and their monthly depreciation (accounts brief R1–R4). */
@ApiTags(API_TAGS.accounts)
@Audience('admin')
@Controller('admin/accounts/assets')
export class AssetsController {
	constructor(
		private readonly assets: AssetsService,
		private readonly recurring: RecurringService,
	) {}

	@Get('recurring')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({ operationId: 'recurringList', summary: 'Rent and recurring entries (R5)' })
	recurringList() {
		return this.recurring.list();
	}

	@Post('recurring')
	@RequirePermissions('accounts.edit')
	@ApiOperation({ operationId: 'recurringCreate', summary: 'Add a recurring entry (R5)' })
	recurringCreate(
		@Body(new ZodValidationPipe(RecurringEntryWrite)) body: RecurringEntryWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.recurring.create(body, principal);
	}

	@Put('recurring/:id')
	@RequirePermissions('accounts.edit')
	@ApiOperation({ operationId: 'recurringUpdate', summary: 'Change a recurring entry (R5)' })
	recurringUpdate(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(RecurringEntryEdit)) body: RecurringEntryEdit,
	) {
		return this.recurring.update(id, body);
	}

	@Delete('recurring/:id')
	@HttpCode(204)
	@RequirePermissions('accounts.edit')
	@ApiOperation({ operationId: 'recurringDelete', summary: 'Remove a recurring entry (R5)' })
	async recurringDelete(@Param('id') id: string) {
		await this.recurring.remove(id);
	}

	@Get()
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({ operationId: 'assetsList', summary: 'The fixed asset register (R1)' })
	list() {
		return this.assets.list();
	}

	@Get('categories')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({ operationId: 'assetsCategories', summary: 'Kinds of asset with their presets (R2)' })
	categories() {
		// Dated rule data: the presets in force today.
		const rules = assetRulesOn(istDay(new Date()));
		return { categories: rules.categories, residualPercent: rules.residualPercent };
	}

	@Get('ledger-tie')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({
		operationId: 'assetsLedgerTie',
		summary: 'The register against the ledgers under Fixed assets on a day (V-14, F-06)',
	})
	ledgerTie(
		@Query(new ZodValidationPipe(AssetLedgerTieQuery)) query: AssetLedgerTieQuery,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.assets.ledgerTie(query.on, principal);
	}

	@Get('method-check')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({
		operationId: 'assetsMethodCheck',
		summary: 'Assets whose depreciation taken differs from their method (A-23)',
	})
	methodCheck() {
		return this.assets.methodCheck();
	}

	@Get('depreciation/:month')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({ operationId: 'assetsDepreciationPreview', summary: 'A month’s depreciation (R3)' })
	preview(@Param('month', new ZodValidationPipe(YearMonth)) month: string) {
		return this.assets.preview(month);
	}

	@Post('depreciation/:month')
	@HttpCode(200)
	@RequirePermissions('accounts.post')
	@ApiOperation({ operationId: 'assetsDepreciationPost', summary: 'Post a month’s depreciation once (R3)' })
	post(
		@Param('month', new ZodValidationPipe(YearMonth)) month: string,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.assets.post(month, principal);
	}

	@Get(':id')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({ operationId: 'assetsGet', summary: 'A fixed asset (R4)' })
	get(@Param('id') id: string) {
		return this.assets.get(id);
	}

	@Post()
	@RequirePermissions('accounts.post')
	@ApiOperation({ operationId: 'assetsCreate', summary: 'Add a fixed asset (R2)' })
	create(
		@Body(new ZodValidationPipe(FixedAssetWrite)) body: FixedAssetWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.assets.create(body, principal);
	}

	@Put(':id')
	@RequirePermissions('accounts.edit')
	@ApiOperation({ operationId: 'assetsUpdate', summary: 'Change a fixed asset (R4)' })
	update(@Param('id') id: string, @Body(new ZodValidationPipe(FixedAssetEdit)) body: FixedAssetEdit) {
		return this.assets.update(id, body);
	}

	@Post(':id/dispose')
	@HttpCode(200)
	@RequirePermissions('accounts.post')
	@ApiOperation({ operationId: 'assetsDispose', summary: 'Dispose of a fixed asset (R4)' })
	dispose(@Param('id') id: string, @Body(new ZodValidationPipe(AssetDisposal)) body: AssetDisposal) {
		return this.assets.dispose(id, body);
	}
}
