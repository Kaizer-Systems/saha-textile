import { Body, Controller, Get, Header, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
	AccountsTemplate,
	LawUpdateSettingsSave,
	RuleImpactQuery,
	TemplateDraftWrite,
	TemplateNew,
	TemplateNotNowWrite,
	TemplatePublish,
	TemplatesOpenQuery,
} from '@saha-textile/contracts';

import { Principal } from '../auth/ownership';
import { Audience, RequirePermissions, type AuthenticatedPrincipal } from '../auth/session.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { API_TAGS } from '../openapi-tags';
import { AccountsTemplatesService } from './accounts-templates.service';
import { RuleDataDays } from './rule-data-days';
import { TemplateInstallsService } from './template-installs.service';
import { NotPlaceBound } from '../locations/place.decorator';

/**
 * Settings › Accounts templates (accounts templates AT2, AT3): the library, read with accounts.index; New template, Import,
 * Save draft and Publish with accounts_template.edit. RI (owner-approved 12 Dec 2026): what needs a person, "Not now"
 * and the "Law updates that change no recorded document" setting, changed by those who may install templates.
 */
@ApiTags(API_TAGS.accounts)
@Audience('admin')
@NotPlaceBound('accounts templates and law rule sets are the whole company’s')
@Controller('admin/accounts/templates')
export class AccountsTemplatesController {
	constructor(
		private readonly templates: AccountsTemplatesService,
		private readonly installs: TemplateInstallsService,
		private readonly days: RuleDataDays = new RuleDataDays(null),
	) {}

	@Get()
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({
		operationId: 'accountsTemplates',
		summary: "Every accounts template, with whether this company's kind unlocks it",
	})
	library() {
		return this.templates.library();
	}

	@Get('opens')
	@Header('Cache-Control', 'no-store')
	// Settings › Company shows under the kind of business what it opens: See Settings pages is enough. It holds the
	// templates' names, versions and counts, no figure.
	@RequirePermissions(['accounts.index', 'setting.index'])
	@ApiOperation({ operationId: 'accountsTemplatesOpen', summary: 'What a kind of company unlocks' })
	opens(@Query(new ZodValidationPipe(TemplatesOpenQuery)) query: TemplatesOpenQuery) {
		return this.templates.opens(query.kind);
	}

	@Get('attention')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({
		operationId: 'accountsTemplatesAttention',
		summary: 'Law updates waiting, newer versions to install and templates never installed',
	})
	attention() {
		return this.installs.attention();
	}

	@Get('law-updates')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({
		operationId: 'lawUpdateSettings',
		summary: 'Whether law updates that change no recorded document install with the release',
	})
	lawUpdates() {
		return this.installs.lawUpdates();
	}

	@Put('law-updates')
	@RequirePermissions('accounts_template.edit')
	@ApiOperation({
		operationId: 'saveLawUpdateSettings',
		summary: 'Law updates that change no recorded document: automatic or always ask',
	})
	saveLawUpdates(
		@Body(new ZodValidationPipe(LawUpdateSettingsSave)) body: LawUpdateSettingsSave,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.installs.saveLawUpdates(body, principal?.userId ?? null);
	}

	@Get(':code')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({ operationId: 'accountsTemplate', summary: 'One accounts template with every version' })
	get(@Param('code') code: string) {
		return this.templates.get(code);
	}

	@Post()
	@RequirePermissions('accounts_template.edit')
	@ApiOperation({ operationId: 'newAccountsTemplate', summary: 'Start a new template as a draft' })
	create(
		@Body(new ZodValidationPipe(TemplateNew)) body: TemplateNew,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.templates.create(body, principal?.userId ?? null);
	}

	@Post('import')
	@RequirePermissions('accounts_template.edit')
	@ApiOperation({
		operationId: 'importAccountsTemplate',
		summary: 'Import a template saved from another deployment',
	})
	async importTemplate(
		@Body(new ZodValidationPipe(AccountsTemplate)) body: AccountsTemplate,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		await this.days.ofTemplate(body, principal);
		return this.templates.importTemplate(body);
	}

	@Put(':code/draft')
	@RequirePermissions('accounts_template.edit')
	@ApiOperation({ operationId: 'saveAccountsTemplateDraft', summary: 'Save the builder draft' })
	async saveDraft(
		@Param('code') code: string,
		@Body(new ZodValidationPipe(TemplateDraftWrite)) body: TemplateDraftWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		await this.days.ofDraft(body, principal);
		return this.templates.saveDraft(code, body, principal?.userId ?? null);
	}

	@Get(':code/changes')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({
		operationId: 'accountsTemplateChanges',
		summary: 'What the draft changes from the newest version',
	})
	changes(@Param('code') code: string) {
		return this.templates.changes(code);
	}

	@Get(':code/impact')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({
		operationId: 'accountsTemplateImpact',
		summary: 'Documents of open periods a rule set version would change',
	})
	impact(@Param('code') code: string, @Query(new ZodValidationPipe(RuleImpactQuery)) query: RuleImpactQuery) {
		return this.templates.ruleImpact(code, query.version);
	}

	@Post(':code/not-now')
	@HttpCode(200)
	@RequirePermissions('accounts_template.edit')
	@ApiOperation({
		operationId: 'accountsTemplateNotNow',
		summary: 'Put off a newer version until the next release',
	})
	notNow(
		@Param('code') code: string,
		@Body(new ZodValidationPipe(TemplateNotNowWrite)) body: TemplateNotNowWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.installs.notNow(code, body, principal?.userId ?? null);
	}

	@Post(':code/publish')
	@RequirePermissions('accounts_template.edit')
	@ApiOperation({ operationId: 'publishAccountsTemplate', summary: 'Publish the draft as the next version' })
	publish(
		@Param('code') code: string,
		@Body(new ZodValidationPipe(TemplatePublish)) body: TemplatePublish,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.templates.publish(code, body, principal?.userId ?? null);
	}
}
