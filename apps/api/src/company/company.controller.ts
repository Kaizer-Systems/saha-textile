import { randomUUID } from 'node:crypto';

import { Body, Controller, Get, Header, Inject, Optional, Param, Post, Put } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { CompanyProfileSave, FeatureSwitchesSave, GstRegistrationWrite } from '@saha-textile/contracts';
import { type FeatureUsePort, istDay } from '@saha-textile/core-domain';

import { Principal } from '../auth/ownership';
import { Audience, RequirePermissions, type AuthenticatedPrincipal } from '../auth/session.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { FEATURE_USE } from '../infra/tokens';
import { API_TAGS } from '../openapi-tags';
import { CompanyService } from './company.service';

const canEdit = (principal: AuthenticatedPrincipal | undefined): boolean =>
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
	@RequirePermissions('setting.index')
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
		return this.company.saveProfile(body.profile, actor(principal), canEdit(principal), body.expectedUpdatedAt);
	}

	@Get('registrations')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('setting.index')
	@ApiOperation({ operationId: 'listGstRegistrations', summary: 'Every GSTIN with its dated terms' })
	registrations() {
		return this.company.registrations();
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
		@Body(new ZodValidationPipe(GstRegistrationWrite)) body: GstRegistrationWrite,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.company.saveRegistration(id, body, canEdit(principal), () => id, actor(principal));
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
