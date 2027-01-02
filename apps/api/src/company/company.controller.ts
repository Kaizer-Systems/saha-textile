import { randomUUID } from 'node:crypto';

import { Body, Controller, Get, Header, HttpCode, Inject, Optional, Param, Post, Put, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
	AssetFirstMonthWrite,
	BooksStartConfirm,
	CompanyNamesOverTime,
	CompanyNamesUndo,
	CompanyProfileSave,
	FeatureSwitchesSave,
	GstRegistrationUpdate,
	GstRegistrationWrite,
	RegistrationChecksQuery,
	TurnoverQuery,
	YearTurnoverWrite,
} from '@saha-textile/contracts';
import { type FeatureUsePort, istDay } from '@saha-textile/core-domain';

import { Principal } from '../auth/ownership';
import { Audience, RequirePermissions, type AuthenticatedPrincipal } from '../auth/session.guard';
import { Returns } from '../common/returns.decorator';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { FEATURE_USE } from '../infra/tokens';
import { API_TAGS } from '../openapi-tags';
import { CompanyService } from './company.service';
import { NotPlaceBound } from '../locations/place.decorator';

/** Who may change the company's own details, registrations and features. */
export const canEdit = (principal: AuthenticatedPrincipal | undefined): boolean =>
	!!principal?.permissions.includes('company.edit');
const actor = (principal: AuthenticatedPrincipal | undefined): string | null => principal?.userId ?? null;
/** A new GSTIN's id; a save over an existing one keeps its own. */
const newGstId = () => `gst_${randomUUID()}`;

/**
 * Settings › Company, Registrations and Features (accounts brief J, CT, G1–G2). Reads need Settings
 * access; saves are gated on Settings access and checked for company.edit in the service, so a
 * refused attempt is answered the same way everywhere.
 */
@ApiTags(API_TAGS.settings)
@Audience('admin')
@NotPlaceBound('the company’s own details, registrations and features')
@Controller('admin/company')
export class CompanyController {
	constructor(
		private readonly company: CompanyService,
		/** J3: how many records use each switch; without it nothing is counted. */
		@Optional() @Inject(FEATURE_USE) private readonly use: FeatureUsePort | null = null,
	) {}

	private async inUse() {
		return (await this.use?.counts(istDay(new Date()))) ?? {};
	}

	@Get()
	@Header('Cache-Control', 'no-store')
	// Settings › Company reads it, and so do the books' own pages (the chart of accounts, Year close and Accounts
	// templates): See the books, or Change accounts templates, is enough to read it.
	@RequirePermissions(['setting.index', 'accounts.index', 'accounts_template.edit'])
	@ApiOperation({ operationId: 'getCompanyProfile', summary: 'The kind of business, its numbers and its owners' })
	profile() {
		return this.company.profile();
	}

	@Put()
	@RequirePermissions('setting.index')
	@ApiOperation({ operationId: 'saveCompanyProfile', summary: 'Save the company profile over the copy read' })
	saveProfile(
		@Body(new ZodValidationPipe(CompanyProfileSave)) body: CompanyProfileSave,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.company.saveProfile(
			body.profile,
			actor(principal),
			canEdit(principal),
			body.expectedUpdatedAt,
			body.change,
		);
	}

	@Get('names')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('setting.index')
	@Returns(CompanyNamesOverTime)
	@ApiOperation({
		operationId: 'getCompanyNames',
		summary: 'The earlier names, and one that holds from a day to come',
	})
	names() {
		return this.company.namesOverTime();
	}

	@Post('names/:rowId/undo')
	@HttpCode(200)
	@RequirePermissions('setting.index')
	@ApiOperation({ operationId: 'undoCompanyNames', summary: 'Take back names whose day hasn’t come' })
	undoNames(
		@Param('rowId') rowId: string,
		@Body(new ZodValidationPipe(CompanyNamesUndo)) body: CompanyNamesUndo,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.company.undoNames(rowId, actor(principal), canEdit(principal), body.expectedUpdatedAt);
	}

	@Get('books-start')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('setting.index')
	@ApiOperation({
		operationId: 'getBooksStart',
		summary: 'The books start day, or the one proposed from the books',
	})
	booksStart() {
		return this.company.booksStart();
	}

	@Put('books-start')
	@RequirePermissions('setting.index')
	@ApiOperation({
		operationId: 'confirmBooksStart',
		summary: 'Confirm or change the books start day; earlier needs the super admin',
	})
	confirmBooksStart(
		@Body(new ZodValidationPipe(BooksStartConfirm)) body: BooksStartConfirm,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.company.confirmBooksStart(
			body.booksStartOn,
			actor(principal),
			canEdit(principal),
			body.expectedUpdatedAt,
		);
	}

	@Get('turnover')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('setting.index')
	@ApiOperation({
		operationId: 'getYearTurnover',
		summary: "The preceding year's confirmed turnover a day's TDS duty reads, and every year confirmed",
	})
	turnover(@Query(new ZodValidationPipe(TurnoverQuery)) query: TurnoverQuery) {
		return this.company.turnoverStatus(query.day ?? istDay(new Date()));
	}

	@Put('turnover')
	@RequirePermissions('setting.index')
	@ApiOperation({
		operationId: 'confirmYearTurnover',
		summary: "Confirm a year's turnover for the whole PAN, business and profession",
	})
	confirmTurnover(
		@Body(new ZodValidationPipe(YearTurnoverWrite)) body: YearTurnoverWrite,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.company.confirmTurnover(body, actor(principal), canEdit(principal));
	}

	@Put('asset-first-month')
	// Accounts › Depreciation saves it; the service asks for company.edit.
	@RequirePermissions(['setting.index', 'accounts.index'])
	@ApiOperation({
		operationId: 'saveAssetFirstMonth',
		summary: "How an asset's first month of use is depreciated, from a day on",
	})
	saveAssetFirstMonth(
		@Body(new ZodValidationPipe(AssetFirstMonthWrite)) body: AssetFirstMonthWrite,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.company.saveAssetFirstMonth(body, actor(principal), canEdit(principal));
	}

	@Get('registrations')
	@Header('Cache-Control', 'no-store')
	// Settings › GST registrations reads it, and so does every GST page of the books and Periods and locks (a
	// return, GSTR-2B, the annual return are each for one GSTIN): See the books is enough to read it.
	@RequirePermissions(['setting.index', 'accounts.index'])
	@ApiOperation({ operationId: 'listGstRegistrations', summary: 'Every GSTIN with its dated terms' })
	registrations() {
		return this.company.registrations();
	}

	@Get('registration-checks')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('setting.index')
	@ApiOperation({
		operationId: 'getRegistrationChecks',
		summary: 'What a turnover sets for a GST registration on a day, by the installed limits',
	})
	registrationChecks(@Query(new ZodValidationPipe(RegistrationChecksQuery)) query: RegistrationChecksQuery) {
		return this.company.registrationChecks(query);
	}

	@Post('registrations')
	@RequirePermissions('setting.index')
	@ApiOperation({ operationId: 'addGstRegistration', summary: 'Add a GSTIN' })
	addRegistration(
		@Body(new ZodValidationPipe(GstRegistrationWrite)) body: GstRegistrationWrite,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.company.saveRegistration(null, body, canEdit(principal), newGstId, actor(principal));
	}

	@Put('registrations/:id')
	@RequirePermissions('setting.index')
	@ApiOperation({
		operationId: 'saveGstRegistration',
		summary: 'Add dated terms or change names; earlier terms stay',
	})
	saveRegistration(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(GstRegistrationUpdate)) body: GstRegistrationUpdate,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		const { expectedUpdatedAt, ...write } = body;
		const by = actor(principal);
		return this.company.saveRegistration(id, write, canEdit(principal), () => id, by, expectedUpdatedAt);
	}

	@Get('features')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('setting.index')
	@ApiOperation({ operationId: 'getFeatureSwitches', summary: 'Each feature switch with what uses it' })
	async features() {
		return this.company.features(await this.inUse());
	}

	@Put('features')
	@RequirePermissions('setting.index')
	@ApiOperation({ operationId: 'saveFeatureSwitches', summary: 'Switch features on or off' })
	async saveFeatures(
		@Body(new ZodValidationPipe(FeatureSwitchesSave)) body: FeatureSwitchesSave,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.company.saveFeatures(
			body.on,
			actor(principal),
			canEdit(principal),
			body.expectedUpdatedAt,
			await this.inUse(),
		);
	}
}
