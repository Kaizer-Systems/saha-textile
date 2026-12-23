import {
	BadRequestException,
	Body,
	ConflictException,
	Controller,
	Get,
	Header,
	HttpCode,
	Inject,
	Injectable,
	Param,
	Post,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
	TemplateInstallWrite,
	type ChartTemplateContent,
	type TemplateLibraryRow,
	type TemplateUpdate,
} from '@saha-textile/contracts';
import { keptChanges, latestVersion, versionChanges, type GeneralLedgerRepository } from '@saha-textile/core-domain';

import { AccountsTemplatesService } from '../accounts-templates/accounts-templates.service';
import { Principal } from '../auth/ownership';
import { Audience, RequirePermissions, type AuthenticatedPrincipal } from '../auth/session.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { GENERAL_LEDGER_REPOSITORY } from '../infra/tokens';
import { API_TAGS } from '../openapi-tags';
import { accountsRefusal } from './accounts-refusal';
import { addChartItems } from './chart-additions';
import { LedgerService } from './ledger.service';
import { NotPlaceBound } from '../locations/place.decorator';

/**
 * Template updates (accounts templates plan AT7, AT-D5): a newer version than the one installed is offered. The person
 * sees what it changes and which of the company's own changes are kept; Install adds the chart's missing groups and
 * ledgers (nothing of the company's is renamed, moved or removed) and records the version. Documents dated before the
 * version's first day keep the rule they were made with.
 *
 * RI (owner-approved 12 Dec 2026): a chart or report is only ever installed here, by a person. A law rule set is
 * installed by the release when it is new or changes no recorded document; here a person installs one the release left
 * waiting, after seeing the documents of open periods it would change (`impact`). A template the kind opens that was
 * never installed can be installed here too (a chart once the books are set up). The person and their reason are
 * recorded, and the install is logged with the impact figures.
 */
@Injectable()
export class TemplateUpdatesService {
	constructor(
		@Inject(LedgerService) private readonly ledger: LedgerService,
		@Inject(AccountsTemplatesService) private readonly templates: AccountsTemplatesService,
		@Inject(GENERAL_LEDGER_REPOSITORY)
		private readonly books: Pick<GeneralLedgerRepository, 'saveGroup' | 'saveLedger'>,
	) {}

	/**
	 * The template, its library row and its newest version: refused when nothing newer than the installed one waits
	 * (`template_no_update`). A template never installed is offered when the company's kind opens it
	 * (`template_not_this_kind` otherwise) and, for a chart, once the books are set up (`books_not_set_up`): the books'
	 * set-up installs the first charts.
	 */
	private async pending(code: string) {
		const template = await this.templates.get(code);
		const row = (await this.templates.library()).find((each) => each.code === code) as TemplateLibraryRow;
		if (row.latestVersion === null) throw new ConflictException(accountsRefusal('template_no_update'));
		if (row.installedVersion === null) {
			if (row.locked) throw new ConflictException(accountsRefusal('template_not_this_kind'));
			if (template.kind === 'chart' && !(await this.templates.booksSetUp()))
				throw new BadRequestException(accountsRefusal('books_not_set_up'));
		} else if (!row.updateAvailable) throw new ConflictException(accountsRefusal('template_no_update'));
		return { template, row, installed: row.installedVersion, newest: latestVersion(template) };
	}

	/**
	 * AT7: what the newer version changes, what of the company's is kept and, RI, for a rule set the documents of open
	 * periods it would change, with what a release recorded when it left it waiting and any "Not now".
	 */
	async update(code: string): Promise<TemplateUpdate> {
		const { template, row, installed, newest } = await this.pending(code);
		const [books, start, impact] = await Promise.all([
			this.ledger.chart(),
			this.templates.startingChart(),
			newest.content.kind === 'taxRules' ? this.templates.ruleImpact(code, newest.version) : null,
		]);
		const before = template.versions.find((version) => version.version === installed)?.content ?? null;
		return {
			code: template.code,
			name: template.name,
			kind: template.kind,
			installedVersion: installed,
			version: newest.version,
			validFrom: newest.validFrom,
			changes: versionChanges(before, newest.content),
			kept: keptChanges(newest.content, books, start.chart),
			impact,
			waiting: row.waiting,
			notNow: row.notNow,
		};
	}

	/**
	 * AT7 Install: the version the person saw, its missing chart items added, the install recorded with the person and
	 * their reason, and logged with what it changed (RI).
	 */
	async install(
		code: string,
		write: TemplateInstallWrite,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<TemplateLibraryRow[]> {
		const { newest } = await this.pending(code);
		if (write.version !== newest.version) throw new ConflictException(accountsRefusal('template_update_changed'));
		const impact =
			newest.content.kind === 'taxRules' ? await this.templates.ruleImpact(code, newest.version) : null;
		const added = newest.content.kind === 'chart' ? await this.addToBooks(newest.content, now.toISOString()) : [];
		const by = principal?.userId ?? null;
		await this.templates.recordInstall(
			{
				code,
				version: newest.version,
				actor: by ? { by: 'person', userId: by } : { by: 'system', reason: 'unrecorded' },
				reason: write.reason,
				documents: impact?.documents.length ?? 0,
				keptLocked: impact?.keptLocked ?? 0,
				added,
			},
			now,
		);
		return this.templates.library();
	}

	/** The chart version's groups and ledgers the books lack, by key; returns their names. */
	private async addToBooks(content: ChartTemplateContent, at: string): Promise<string[]> {
		return addChartItems(this.books, content, await this.ledger.chart(), at);
	}
}

@ApiTags(API_TAGS.accounts)
@Audience('admin')
@NotPlaceBound('updates to the accounts templates and law rule sets are the whole company’s')
@Controller('admin/accounts/templates')
export class TemplateUpdatesController {
	constructor(private readonly updates: TemplateUpdatesService) {}

	@Get(':code/update')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({
		operationId: 'accountsTemplateUpdate',
		summary: 'A newer template version and what it changes (AT7)',
	})
	update(@Param('code') code: string): Promise<TemplateUpdate> {
		return this.updates.update(code);
	}

	@Post(':code/install')
	@HttpCode(200)
	@RequirePermissions('accounts_template.edit')
	@ApiOperation({ operationId: 'accountsTemplateInstall', summary: 'Install a newer template version (AT7)' })
	install(
		@Param('code') code: string,
		@Body(new ZodValidationPipe(TemplateInstallWrite)) body: TemplateInstallWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	): Promise<TemplateLibraryRow[]> {
		return this.updates.install(code, body, principal);
	}
}
