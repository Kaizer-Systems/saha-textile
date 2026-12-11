import { Test } from '@nestjs/testing';
import { describe, expect, it } from 'vitest';

import { AccountsTemplatesService } from '../src/accounts-templates/accounts-templates.service';
import { RuleUseRegistry } from '../src/accounts-templates/rule-use-registry';
import { CompanyService } from '../src/company/company.service';
import {
	ACCOUNTS_TEMPLATE_REPOSITORY,
	ADMIN_USER_ROLE_ASSIGNMENT_REPOSITORY,
	AUDIT_LOG_REPOSITORY,
	COMPANY_REPOSITORY,
	GENERAL_LEDGER_REPOSITORY,
	PERIOD_LOCK_REPOSITORY,
	ROLE_REPOSITORY,
	SHOP_DETAILS_REPOSITORY,
	TEMPLATE_INSTALL_REPOSITORY,
} from '../src/infra/tokens';

/**
 * F-01, DT-03: the rule-set and company services as Nest builds them. Their optional parameters (period locks, the
 * rule-use registry, the ledger, the roles) each name their token, so Nest passes the real provider, never a silent null
 * (memory: nest-pick-injection-and-boot-check).
 */
describe('the rule-set and company services as Nest builds them', () => {
	it('gets every optional provider it names', async () => {
		const value = (name: string) => ({ name });
		const moduleRef = await Test.createTestingModule({
			providers: [
				AccountsTemplatesService,
				RuleUseRegistry,
				CompanyService,
				{ provide: ACCOUNTS_TEMPLATE_REPOSITORY, useValue: value('templates') },
				{ provide: TEMPLATE_INSTALL_REPOSITORY, useValue: value('installs') },
				{ provide: COMPANY_REPOSITORY, useValue: value('company') },
				{ provide: PERIOD_LOCK_REPOSITORY, useValue: value('periods') },
				{ provide: SHOP_DETAILS_REPOSITORY, useValue: value('shop') },
				{ provide: AUDIT_LOG_REPOSITORY, useValue: value('audit') },
				{ provide: GENERAL_LEDGER_REPOSITORY, useValue: value('ledger') },
				{ provide: ROLE_REPOSITORY, useValue: value('roles') },
				{ provide: ADMIN_USER_ROLE_ASSIGNMENT_REPOSITORY, useValue: value('assignments') },
			],
		}).compile();
		const templates = moduleRef.get(AccountsTemplatesService) as unknown as Record<string, unknown>;
		expect(templates['periods']).toEqual(value('periods'));
		expect(templates['uses']).toBe(moduleRef.get(RuleUseRegistry));
		const company = moduleRef.get(CompanyService) as unknown as Record<string, unknown>;
		expect(company['templates']).toBe(moduleRef.get(AccountsTemplatesService));
		expect([company['books'], company['roles'], company['assignments']]).toEqual([
			value('ledger'),
			value('roles'),
			value('assignments'),
		]);
	});
});
