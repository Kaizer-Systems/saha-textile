import { Test } from '@nestjs/testing';
import { describe, expect, it } from 'vitest';

import { AccountsTemplatesService } from '../src/accounts-templates/accounts-templates.service';
import { RuleUseRegistry } from '../src/accounts-templates/rule-use-registry';
import { TemplateInstallsService } from '../src/accounts-templates/template-installs.service';
import { CompanyService } from '../src/company/company.service';
import { DateRulesService } from '../src/date-rules/date-rules.service';
import { DetailChangesService } from '../src/details/detail-changes.service';
import {
	ACCOUNTS_TEMPLATE_REPOSITORY,
	ADMIN_USER_REPOSITORY,
	ADMIN_USER_ROLE_ASSIGNMENT_REPOSITORY,
	AUDIT_LOG_REPOSITORY,
	CASH_REPOSITORY,
	COMPANY_REPOSITORY,
	GENERAL_LEDGER_REPOSITORY,
	GST_RETURN_REPOSITORY,
	LAW_UPDATES_REPOSITORY,
	PERIOD_LOCK_REPOSITORY,
	ROLE_REPOSITORY,
	SHOP_DETAILS_REPOSITORY,
	TEMPLATE_INSTALL_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../src/infra/tokens';
import { HomeStateSuppliers } from '../src/purchasing/home-state-suppliers';
import { OpeningStockDays } from '../src/purchasing/opening-stock-days';

/**
 * F-01, DT-03, RI: the rule-set, template installs and company services as Nest builds them. Their optional parameters
 * (period locks, the rule-use registry, the audit log, the people, the ledger, the roles, the date rules, the GST returns
 * filed, the turns and the transactions) each name their token, so Nest passes the real provider, never a silent null (memory:
 * nest-pick-injection-and-boot-check).
 */
describe('the rule-set and company services as Nest builds them', () => {
	it('gets every optional provider it names', async () => {
		const value = (name: string) => ({ name });
		const moduleRef = await Test.createTestingModule({
			providers: [
				AccountsTemplatesService,
				RuleUseRegistry,
				TemplateInstallsService,
				CompanyService,
				{ provide: ACCOUNTS_TEMPLATE_REPOSITORY, useValue: value('templates') },
				{ provide: TEMPLATE_INSTALL_REPOSITORY, useValue: value('installs') },
				{ provide: COMPANY_REPOSITORY, useValue: value('company') },
				{ provide: PERIOD_LOCK_REPOSITORY, useValue: value('periods') },
				{ provide: SHOP_DETAILS_REPOSITORY, useValue: value('shop') },
				{ provide: AUDIT_LOG_REPOSITORY, useValue: value('audit') },
				{ provide: GENERAL_LEDGER_REPOSITORY, useValue: value('ledger') },
				{ provide: GST_RETURN_REPOSITORY, useValue: value('gstReturns') },
				{ provide: ROLE_REPOSITORY, useValue: value('roles') },
				{ provide: ADMIN_USER_ROLE_ASSIGNMENT_REPOSITORY, useValue: value('assignments') },
				{ provide: ADMIN_USER_REPOSITORY, useValue: value('admins') },
				{ provide: LAW_UPDATES_REPOSITORY, useValue: value('lawUpdates') },
				{ provide: DateRulesService, useValue: value('dates') },
				{ provide: DetailChangesService, useValue: value('details') },
				{ provide: HomeStateSuppliers, useValue: value('suppliers') },
				{ provide: OpeningStockDays, useValue: value('openingStock') },
				{ provide: CASH_REPOSITORY, useValue: value('turns') },
				{ provide: TRANSACTION_MANAGER, useValue: value('transactions') },
			],
		}).compile();
		const templates = moduleRef.get(AccountsTemplatesService) as unknown as Record<string, unknown>;
		expect(templates['periods']).toEqual(value('periods'));
		expect(templates['uses']).toBe(moduleRef.get(RuleUseRegistry));
		expect([templates['audit'], templates['admins']]).toEqual([value('audit'), value('admins')]);
		const installs = moduleRef.get(TemplateInstallsService) as unknown as Record<string, unknown>;
		expect(installs['templates']).toBe(moduleRef.get(AccountsTemplatesService));
		expect([installs['installs'], installs['settings'], installs['audit']]).toEqual([
			value('installs'),
			value('lawUpdates'),
			value('audit'),
		]);
		const company = moduleRef.get(CompanyService) as unknown as Record<string, unknown>;
		expect(company['templates']).toBe(moduleRef.get(AccountsTemplatesService));
		expect([company['books'], company['roles'], company['assignments']]).toEqual([
			value('ledger'),
			value('roles'),
			value('assignments'),
		]);
		expect([company['dates'], company['gstReturns'], company['openingStock']]).toEqual([
			value('dates'),
			value('gstReturns'),
			value('openingStock'),
		]);
		expect([company['turns'], company['transactions']]).toEqual([value('turns'), value('transactions')]);
		expect([company['details'], company['suppliers']]).toEqual([value('details'), value('suppliers')]);
	});
});
