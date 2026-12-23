import { Module } from '@nestjs/common';

import { AccountsTemplatesController } from './accounts-templates.controller';
import { AccountsTemplatesService } from './accounts-templates.service';
import { RuleUseRegistry } from './rule-use-registry';
import { TemplateInstallsService } from './template-installs.service';

/**
 * Accounts templates (owner-approved 2026-11-24): the library the company's books are installed from, and the rule
 * sets every area reads by a document's own date (F-01). An area that keeps rule references registers with
 * `RuleUseRegistry`. RI: how rule sets and templates install (`TemplateInstallsService`; the release step is
 * template-installs-release.ts).
 */
@Module({
	controllers: [AccountsTemplatesController],
	providers: [AccountsTemplatesService, RuleUseRegistry, TemplateInstallsService],
	exports: [AccountsTemplatesService, RuleUseRegistry, TemplateInstallsService],
})
export class AccountsTemplatesModule {}
