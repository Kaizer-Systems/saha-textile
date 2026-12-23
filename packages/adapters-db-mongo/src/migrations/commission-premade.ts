import { PREMADE_COMMISSION_RULE_SETS, premadeCommissionRuleSetId } from '@saha-textile/core-domain';

import { MongoCommissionRepository } from '../repositories/commission.repository';

/**
 * Migration 0035 (Salesman and commission brief, decided 23 Dec 2026, picture b1): the locked pre-made commission rule
 * sets, each with an active version 1, written once; a business copies one to change it ("New rule set: blank, or a
 * copy of a pre-made set"). A pre-made set already stored is never overwritten. Where commission rules apply is not
 * seeded: Sales commission starts off for the business until someone with payroll.post turns it on.
 */
export async function seedPremadeCommissionRuleSets(now = new Date()): Promise<string> {
	const repository = new MongoCommissionRepository();
	const at = now.toISOString();
	let written = 0;
	for (const premade of PREMADE_COMMISSION_RULE_SETS) {
		const id = premadeCommissionRuleSetId(premade.key);
		const created = await repository.createPremadeIfMissing(
			{
				id,
				name: premade.name,
				description: premade.description,
				use: 'counter',
				kind: 'premade',
				premadeKey: premade.key,
				copiedFromId: null,
				activeVersion: 1,
				draft: premade.body,
				hasDraftChanges: false,
				testSales: [],
				revision: 1,
				createdAt: at,
				updatedAt: at,
				updatedBy: null,
			},
			{ ruleSetId: id, version: 1, body: premade.body, activatedAt: at, activatedBy: null, acceptedChanges: [] },
		);
		if (created) written += 1;
	}
	return `wrote ${written} pre-made commission rule set${written === 1 ? '' : 's'}`;
}
