import { Body, Controller, Delete, Get, Header, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
	AssetCorrection,
	AssetDisposal,
	AssetDisposalJournalled,
	AssetDisposalUndo,
	AssetLedgerTieQuery,
	AssetPurchaseUndo,
	AssetSaleNoteWrite,
	DepreciationUndo,
	FixedAssetCreate,
	FixedAssetEdit,
	RecurringEntryEdit,
	RecurringEntryWrite,
	RecurringMissedDay,
	YearMonth,
} from '@saha-textile/contracts';
import { assetRulesOn, istDay } from '@saha-textile/core-domain';

import { Principal } from '../auth/ownership';
import { Audience, RequirePermissions, type AuthenticatedPrincipal } from '../auth/session.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { API_TAGS } from '../openapi-tags';
import { AssetUndoService } from './asset-undo.service';
import { AssetsService } from './assets.service';
import { RecurringService } from './recurring.service';
import { seenRows } from '../locations/location-reach.guard';
import { AtPlace, EveryPlaceOnly, NotPlaceBound, PlaceNamed, WithinReach } from '../locations/place.decorator';
import { AddsOnce } from '../common/once/adds-once.decorator';

/** Fixed assets and their monthly depreciation (accounts brief R1–R4). */
@ApiTags(API_TAGS.accounts)
@Audience('admin')
@Controller('admin/accounts/assets')
export class AssetsController {
	constructor(
		private readonly assets: AssetsService,
		readonly recurring: RecurringService,
		private readonly undo: AssetUndoService,
	) {}

	@EveryPlaceOnly('see')
	@Get('recurring')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({ operationId: 'recurringList', summary: 'Rent and recurring entries' })
	recurringList() {
		return this.recurring.list();
	}

	@EveryPlaceOnly('act')
	@Post('recurring')
	@AddsOnce<AssetsController>('recurringEntry', ({ recurring }, { id }) => recurring.get(id))
	@RequirePermissions('accounts.edit')
	@ApiOperation({ operationId: 'recurringCreate', summary: 'Add a recurring entry' })
	recurringCreate(
		@Body(new ZodValidationPipe(RecurringEntryWrite)) body: RecurringEntryWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.recurring.create(body, principal);
	}

	@EveryPlaceOnly('act')
	@Put('recurring/:id')
	@RequirePermissions('accounts.edit')
	@ApiOperation({ operationId: 'recurringUpdate', summary: 'Change a recurring entry' })
	recurringUpdate(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(RecurringEntryEdit)) body: RecurringEntryEdit,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.recurring.update(id, body, principal);
	}

	@EveryPlaceOnly('act')
	@Post('recurring/:id/missed')
	@HttpCode(200)
	@RequirePermissions('accounts.edit')
	@ApiOperation({
		operationId: 'recurringMissedDay',
		summary: 'Make the draft of a day a recurring entry missed, or let the day go',
	})
	recurringMissedDay(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(RecurringMissedDay)) body: RecurringMissedDay,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.recurring.answerMissed(id, body, principal);
	}

	@EveryPlaceOnly('act')
	@Delete('recurring/:id')
	@HttpCode(204)
	@RequirePermissions('accounts.edit')
	@ApiOperation({ operationId: 'recurringDelete', summary: 'Remove a recurring entry' })
	async recurringDelete(@Param('id') id: string, @Principal() principal?: AuthenticatedPrincipal) {
		await this.recurring.remove(id, principal);
	}

	@WithinReach('see')
	@Get()
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({ operationId: 'assetsList', summary: 'The fixed asset register' })
	async list(@Principal() principal?: AuthenticatedPrincipal) {
		// The register at the locations the person may see.
		return seenRows(principal, await this.assets.list(), (asset) => [asset.locationId]);
	}

	@NotPlaceBound('the asset categories and their rates are rule data of the whole company')
	@Get('categories')
	@Header('Cache-Control', 'no-store')
	// An expense bill's line for equipment names the kind of asset it is: Enter expense bills is enough to read the
	// list. It holds the law's presets (names, useful lives, rates), nothing of the company's own assets.
	@RequirePermissions(['accounts.index', 'expense_bill.create'])
	@ApiOperation({ operationId: 'assetsCategories', summary: 'Kinds of asset with their presets' })
	categories() {
		// Dated rule data: the presets in force today.
		const rules = assetRulesOn(istDay(new Date()));
		return { categories: rules.categories, residualPercent: rules.residualPercent };
	}

	@EveryPlaceOnly('see')
	@Get('ledger-tie')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({
		operationId: 'assetsLedgerTie',
		summary: 'The register against the ledgers under Fixed assets on a day',
	})
	ledgerTie(
		@Query(new ZodValidationPipe(AssetLedgerTieQuery)) query: AssetLedgerTieQuery,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.assets.ledgerTie(query.on, principal);
	}

	@EveryPlaceOnly('see')
	@Get('method-check')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({
		operationId: 'assetsMethodCheck',
		summary: 'Written-down-value assets charged less than their method in earlier months',
	})
	methodCheck() {
		return this.assets.methodCheck();
	}

	@EveryPlaceOnly('see')
	@Get('depreciation/:month')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({ operationId: 'assetsDepreciationPreview', summary: 'A month’s depreciation' })
	preview(@Param('month', new ZodValidationPipe(YearMonth)) month: string) {
		return this.assets.preview(month);
	}

	@EveryPlaceOnly('act')
	@Post('depreciation/:month')
	@HttpCode(200)
	@RequirePermissions('accounts.post')
	@ApiOperation({ operationId: 'assetsDepreciationPost', summary: 'Post a month’s depreciation once' })
	post(
		@Param('month', new ZodValidationPipe(YearMonth)) month: string,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.assets.post(month, principal);
	}

	@EveryPlaceOnly('act')
	@Post('depreciation/:month/undo')
	@HttpCode(200)
	@RequirePermissions('accounts.post')
	@ApiOperation({
		operationId: 'assetsDepreciationUndo',
		summary: 'Undo the latest month’s depreciation, in the books and on each asset',
	})
	async undoMonth(
		@Param('month', new ZodValidationPipe(YearMonth)) month: string,
		@Body(new ZodValidationPipe(DepreciationUndo)) body: DepreciationUndo,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		await this.undo.undoMonth(month, body, principal);
		return this.assets.preview(month);
	}

	@AtPlace('fixedAsset', 'see')
	@Get(':id')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({ operationId: 'assetsGet', summary: 'A fixed asset' })
	get(@Param('id') id: string) {
		return this.assets.get(id);
	}

	@PlaceNamed('act', 'body', 'locationId')
	@Post()
	@RequirePermissions('accounts.post')
	@ApiOperation({ operationId: 'assetsCreate', summary: 'Add a fixed asset' })
	create(
		@Body(new ZodValidationPipe(FixedAssetCreate)) body: FixedAssetCreate,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.assets.add(body, principal);
	}

	@AtPlace('fixedAsset', 'act')
	@PlaceNamed('act', 'body', 'locationId', { required: false })
	@Put(':id')
	@RequirePermissions('accounts.edit')
	@ApiOperation({ operationId: 'assetsUpdate', summary: 'Change a fixed asset' })
	update(@Param('id') id: string, @Body(new ZodValidationPipe(FixedAssetEdit)) body: FixedAssetEdit) {
		return this.assets.update(id, body);
	}

	@AtPlace('fixedAsset', 'act')
	@Post(':id/purchase/undo')
	@HttpCode(200)
	@RequirePermissions('accounts.post')
	@ApiOperation({
		operationId: 'assetsPurchaseUndo',
		summary: 'Undo the purchase posted for an asset, which then leaves the register',
	})
	undoPurchase(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(AssetPurchaseUndo)) body: AssetPurchaseUndo,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.undo.undoPurchase(id, body, principal);
	}

	@AtPlace('fixedAsset', 'act')
	@Post(':id/dispose')
	@HttpCode(200)
	@RequirePermissions('accounts.post')
	@ApiOperation({ operationId: 'assetsDispose', summary: 'Sell or scrap a fixed asset and post it to the books' })
	dispose(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(AssetDisposal)) body: AssetDisposal,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.assets.dispose(id, body, principal);
	}

	@AtPlace('fixedAsset', 'see')
	@Post(':id/dispose/preview')
	@HttpCode(200)
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.post')
	@ApiOperation({ operationId: 'assetsDisposePreview', summary: 'What a disposal comes to, before it is posted' })
	disposePreview(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(AssetDisposal)) body: AssetDisposal,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.assets.disposalPreview(id, body, principal);
	}

	@AtPlace('fixedAsset', 'act')
	@Post(':id/dispose/journalled')
	@HttpCode(200)
	@RequirePermissions('accounts.post')
	@ApiOperation({
		operationId: 'assetsDisposeJournalled',
		summary: 'Name the hand journal that already holds a disposal',
	})
	disposeJournalled(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(AssetDisposalJournalled)) body: AssetDisposalJournalled,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.assets.disposalJournalled(id, body, principal);
	}

	@AtPlace('fixedAsset', 'act')
	@Post(':id/dispose/undo')
	@HttpCode(200)
	@RequirePermissions('accounts.post')
	@ApiOperation({ operationId: 'assetsDisposeUndo', summary: 'Undo a disposal and put the asset back in use' })
	disposeUndo(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(AssetDisposalUndo)) body: AssetDisposalUndo,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.assets.undoDisposal(id, body, principal);
	}

	@AtPlace('fixedAsset', 'act')
	@Post(':id/dispose/credit-note')
	@HttpCode(200)
	@RequirePermissions('accounts.post')
	@ApiOperation({
		operationId: 'assetsDisposeCreditNote',
		summary: 'Take a sold asset back with the credit note given to its buyer',
	})
	disposeCreditNote(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(AssetSaleNoteWrite)) body: AssetSaleNoteWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.assets.creditNote(id, body, principal);
	}

	@AtPlace('fixedAsset', 'act')
	@Post(':id/correct')
	@HttpCode(200)
	@RequirePermissions('accounts.post')
	@ApiOperation({
		operationId: 'assetsCorrect',
		summary: 'Move the cost of an asset entered by mistake to the right ledger',
	})
	correct(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(AssetCorrection)) body: AssetCorrection,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.assets.correct(id, body, principal);
	}
}
