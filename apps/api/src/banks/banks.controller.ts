import { Body, Controller, Get, Header, Param, Post, Put, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
	BankAccountEdit,
	BankAccountWrite,
	BankLayoutWrite,
	BankLineLink,
	BankLineQuery,
	BankTransferWrite,
	BookEntryQuery,
	BrsQuery,
	DraftConfirm,
	DraftsConfirm,
	IfscQuery,
	LocationBanksWrite,
	MatchRuleSave,
	ReconcilePeriod,
	ReconcileQuery,
	StatementPreviewWrite,
	StatementSaveWrite,
	type BankAccountChoices,
	type BankAccountList,
} from '@saha-textile/contracts';

import { Principal } from '../auth/ownership';
import { Audience, RequirePermissions, type AuthenticatedPrincipal } from '../auth/session.guard';
import { AddsOnce } from '../common/once/adds-once.decorator';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { API_TAGS } from '../openapi-tags';
import { seesBooks } from '../ledger/may-post';
import { BanksService } from './banks.service';
import { ReconcileService } from './reconcile.service';
import { StatementsService } from './statements.service';
import { AtPlace, NotPlaceBound, PlaceNamed, WithinReach } from '../locations/place.decorator';

/** A rule or a layout sent without an id is a new one; with one it is saved over the one there is. */
const isNew = (body: unknown): boolean => !(body as { id?: string | null } | null)?.id;

/** Bank accounts, their statements and reconciling them (accounts brief BA1–BA10). */
@ApiTags(API_TAGS.accounts)
@Audience('admin')
@Controller('admin/accounts/banks')
export class BanksController {
	constructor(
		private readonly banks: BanksService,
		private readonly statements: StatementsService,
		private readonly reconcile: ReconcileService,
	) {}

	@NotPlaceBound('the matching rules of bank statements are one setting for the whole company')
	@Get('matching-rules')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({ operationId: 'bankMatchRules', summary: 'How statement lines are matched' })
	matchRules() {
		return this.reconcile.rulesShown();
	}

	@NotPlaceBound('the matching rules of bank statements are one setting for the whole company')
	@Put('matching-rules')
	@AddsOnce<BanksController>('bankMatchRule', ({ reconcile }, { id }) => reconcile.rule(id), { when: isNew })
	@RequirePermissions('accounts.edit')
	@ApiOperation({ operationId: 'bankMatchRuleSave', summary: 'Add or change a matching rule' })
	saveMatchRule(
		@Body(new ZodValidationPipe(MatchRuleSave)) body: MatchRuleSave,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.reconcile.saveRule(body, principal);
	}

	@AtPlace('bankAccount', 'see')
	@Get(':id/reconcile')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({ operationId: 'bankReconcile', summary: 'Statement lines with their suggested matches' })
	reconcileView(@Param('id') id: string, @Query(new ZodValidationPipe(ReconcileQuery)) query: ReconcileQuery) {
		return this.reconcile.view(id, query);
	}

	@AtPlace('bankAccount', 'see')
	@Get(':id/reconcile/entries')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({
		operationId: 'bankReconcileEntries',
		summary: 'Entries of the books a line can be linked to',
	})
	reconcileEntries(@Param('id') id: string, @Query(new ZodValidationPipe(BookEntryQuery)) query: BookEntryQuery) {
		return this.reconcile.findEntries(id, query.q);
	}

	@AtPlace('bankAccount', 'see')
	@Get(':id/brs')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({
		operationId: 'bankReconciliationStatement',
		summary: 'Bank reconciliation statement as at a day',
	})
	brs(@Param('id') id: string, @Query(new ZodValidationPipe(BrsQuery)) query: BrsQuery) {
		return this.reconcile.brs(id, query.asAt);
	}

	@AtPlace('bankAccount', 'act')
	@Post(':id/reconcile/accept-sure')
	@RequirePermissions('accounts.edit')
	@ApiOperation({ operationId: 'bankAcceptSure', summary: 'Accept every sure match in the period' })
	acceptSure(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(ReconcilePeriod)) body: ReconcilePeriod,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.reconcile.acceptSure(id, body, principal);
	}

	@AtPlace('bankAccount', 'act')
	@Post(':id/lines/:lineId/accept')
	@RequirePermissions('accounts.edit')
	@ApiOperation({ operationId: 'bankLineAccept', summary: 'Accept a line’s suggested match' })
	acceptLine(
		@Param('id') id: string,
		@Param('lineId') lineId: string,
		@Body(new ZodValidationPipe(ReconcilePeriod)) body: ReconcilePeriod,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.reconcile.accept(id, lineId, body, principal);
	}

	@AtPlace('bankAccount', 'act')
	@Post(':id/lines/:lineId/confirm')
	@RequirePermissions('accounts.post')
	@ApiOperation({
		operationId: 'bankLineConfirmDraft',
		summary: 'Post a line’s draft entry, as drafted or edited, and match the line',
	})
	confirmDraft(
		@Param('id') id: string,
		@Param('lineId') lineId: string,
		@Body(new ZodValidationPipe(DraftConfirm)) body: DraftConfirm,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.reconcile.confirm(id, lineId, body, principal);
	}

	@AtPlace('bankAccount', 'act')
	@Post(':id/reconcile/confirm-drafts')
	@RequirePermissions('accounts.post')
	@ApiOperation({
		operationId: 'bankConfirmDrafts',
		summary: 'Post the draft entries ticked in the list, each as drafted',
	})
	confirmDrafts(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(DraftsConfirm)) body: DraftsConfirm,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.reconcile.confirmMany(id, body, principal);
	}

	@AtPlace('bankAccount', 'act')
	@Post(':id/lines/:lineId/reject')
	@RequirePermissions('accounts.edit')
	@ApiOperation({ operationId: 'bankLineReject', summary: 'Turn down a line’s suggested match' })
	rejectLine(
		@Param('id') id: string,
		@Param('lineId') lineId: string,
		@Body(new ZodValidationPipe(ReconcilePeriod)) body: ReconcilePeriod,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.reconcile.reject(id, lineId, body, principal);
	}

	@AtPlace('bankAccount', 'act')
	@Post(':id/lines/:lineId/link')
	@RequirePermissions('accounts.edit')
	@ApiOperation({ operationId: 'bankLineLink', summary: 'Link a line to entries that come to its amount' })
	linkLine(
		@Param('id') id: string,
		@Param('lineId') lineId: string,
		@Body(new ZodValidationPipe(BankLineLink)) body: BankLineLink,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.reconcile.link(id, lineId, body, principal);
	}

	@AtPlace('bankAccount', 'act')
	@Post(':id/lines/:lineId/unmatch')
	@RequirePermissions('accounts.edit')
	@ApiOperation({ operationId: 'bankLineUnmatch', summary: 'Break a line’s match' })
	unmatchLine(
		@Param('id') id: string,
		@Param('lineId') lineId: string,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.reconcile.unmatch(id, lineId, principal);
	}

	@NotPlaceBound('the saved layouts of bank statement files are one setting for the whole company')
	@Get('layouts')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({ operationId: 'bankLayouts', summary: 'Saved statement layouts' })
	layouts() {
		return this.statements.layouts();
	}

	@NotPlaceBound('the saved layouts of bank statement files are one setting for the whole company')
	@Put('layouts')
	@AddsOnce<BanksController>('bankLayout', ({ statements }, { id }) => statements.layout(id), {
		when: isNew,
	})
	@RequirePermissions('accounts.edit')
	@ApiOperation({ operationId: 'bankLayoutSave', summary: 'Save a statement layout, once per bank' })
	saveLayout(
		@Body(new ZodValidationPipe(BankLayoutWrite)) body: BankLayoutWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.statements.saveLayout(body, principal);
	}

	@AtPlace('bankAccount', 'see')
	@Post(':id/lines/preview')
	@RequirePermissions('accounts.edit')
	@ApiOperation({ operationId: 'bankStatementPreview', summary: 'Read a statement file’s rows by a layout' })
	preview(@Param('id') id: string, @Body(new ZodValidationPipe(StatementPreviewWrite)) body: StatementPreviewWrite) {
		return this.statements.preview(id, body);
	}

	@AtPlace('bankAccount', 'act')
	@Post(':id/lines')
	@RequirePermissions('accounts.edit')
	@ApiOperation({ operationId: 'bankStatementSave', summary: 'Save a statement’s lines, each once' })
	saveLines(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(StatementSaveWrite)) body: StatementSaveWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.statements.save(id, body, principal);
	}

	@AtPlace('bankAccount', 'see')
	@Get(':id/lines')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({ operationId: 'bankLines', summary: 'An account’s imported statement lines' })
	lines(@Param('id') id: string, @Query(new ZodValidationPipe(BankLineQuery)) query: BankLineQuery) {
		return this.statements.lines(id, query);
	}

	@WithinReach('see')
	@Get()
	@Header('Cache-Control', 'no-store')
	// The books' pages read each account with its balance. Settings › Payment gateways, Payment methods and a location's
	// form only choose an account: See Settings pages opens it too, and those people are answered with the names alone.
	@RequirePermissions(['accounts.index', 'setting.index'])
	@ApiOperation({ operationId: 'bankAccounts', summary: 'Bank accounts with their balance in the books' })
	list(@Principal() principal?: AuthenticatedPrincipal): Promise<BankAccountList | BankAccountChoices> {
		return seesBooks(principal) ? this.banks.list(principal) : this.banks.choices(principal);
	}

	@NotPlaceBound('looks a branch up by its IFSC; nothing of ours is read')
	@Get('ifsc')
	@RequirePermissions('accounts.index')
	@ApiOperation({ operationId: 'bankIfsc', summary: 'The bank an IFSC names, from the app’s own list' })
	ifsc(@Query(new ZodValidationPipe(IfscQuery)) query: IfscQuery) {
		return this.banks.ifsc(query.code);
	}

	@AtPlace('bankAccount', 'see')
	@Get(':id')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({ operationId: 'bankAccount', summary: 'One bank account (BA3 Details)' })
	get(@Param('id') id: string, @Principal() principal?: AuthenticatedPrincipal) {
		return this.banks.get(id, principal);
	}

	@PlaceNamed('act', 'body', 'locationIds', { required: false })
	@PlaceNamed('act', 'body', 'locationId', { required: false })
	@Post()
	@AddsOnce<BanksController>('bankAccount', ({ banks }, { id }) => banks.account(id))
	@RequirePermissions('accounts.edit')
	@ApiOperation({
		operationId: 'bankAccountAdd',
		summary: 'Add a bank account: its ledger and opening balance',
	})
	add(
		@Body(new ZodValidationPipe(BankAccountWrite)) body: BankAccountWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.banks.add(body, principal);
	}

	@AtPlace('bankAccount', 'act')
	@PlaceNamed('act', 'body', 'locationIds', { required: false })
	@PlaceNamed('act', 'body', 'locationId', { required: false })
	@Put(':id')
	@RequirePermissions('accounts.edit')
	@ApiOperation({ operationId: 'bankAccountEdit', summary: 'Change a bank account’s details' })
	edit(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(BankAccountEdit)) body: BankAccountEdit,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.banks.edit(id, body, principal);
	}

	@AtPlace('bankAccount', 'act', 'fromId', 'body')
	@AtPlace('bankAccount', 'act', 'toId', 'body')
	@Post('transfer')
	@RequirePermissions('accounts.edit')
	@ApiOperation({
		operationId: 'bankTransfer',
		summary: 'Move money between two bank accounts: one contra',
	})
	transfer(
		@Body(new ZodValidationPipe(BankTransferWrite)) body: BankTransferWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.banks.transfer(body, principal);
	}

	@PlaceNamed('act', 'params', 'locationId')
	@Put('location/:locationId')
	@RequirePermissions('accounts.edit')
	@ApiOperation({
		operationId: 'bankLocationLinks',
		summary: 'The bank accounts used at a location, from its form',
	})
	linkLocation(
		@Param('locationId') locationId: string,
		@Body(new ZodValidationPipe(LocationBanksWrite)) body: LocationBanksWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.banks.linkLocation(locationId, body, principal);
	}
}
