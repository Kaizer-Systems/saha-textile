import {
	CommissionRuleSetBody,
	type CommissionNode,
	type CommissionRuleSet,
	type CommissionRuleSetVersion,
} from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { CommissionRulesService } from '../src/commission/commission-rules.service';

/**
 * Save and make active, for a rule set banded on MRP: a line without an MRP falls outside every band, so the rule set
 * is refused until it says what such a line earns. A version already active is left as it is.
 */

const onePercent: CommissionNode = {
	kind: 'result',
	id: 'rate',
	result: { kind: 'percent', percent: 1, pay: { after: 'saleMonth' } },
};
const bodyWith = (otherwise: CommissionNode | null) =>
	CommissionRuleSetBody.parse({
		steps: [
			{
				id: 'step-1',
				node: {
					kind: 'bands',
					id: 'by-mrp',
					field: 'line.mrp',
					bands: [{ id: 'all', from: 0, to: null, then: onePercent }],
					otherwise,
				},
			},
		],
	});
const NOTHING: CommissionNode = { kind: 'result', id: 'else', result: { kind: 'nothing' } };

function setup(draft: CommissionRuleSetBody) {
	// Version 1 went live before the check: banded on MRP with no Otherwise.
	const versions: CommissionRuleSetVersion[] = [
		{
			ruleSetId: 'crs_1',
			version: 1,
			body: bodyWith(null),
			activatedAt: '2026-12-01T00:00:00.000Z',
			activatedBy: 'adm_owner',
			acceptedChanges: [],
		},
	];
	let ruleSet = {
		id: 'crs_1',
		name: 'By MRP',
		kind: 'own',
		activeVersion: 1,
		draft,
		testSales: [],
		revision: 3,
		updatedBy: null,
	} as unknown as CommissionRuleSet;
	const service = new CommissionRulesService(
		{
			findRuleSet: async () => ruleSet,
			listVersions: async () => versions,
			getSettings: async () => null,
			listExceptions: async () => [],
			activate: async (next: CommissionRuleSet, version: CommissionRuleSetVersion) => {
				ruleSet = next;
				versions.unshift(version);
				return true;
			},
		} as never,
		{} as never,
		{ list: async () => [] } as never,
		{ boxes: async () => [] } as never,
		{} as never,
		{} as never,
		{} as never,
		{} as never,
		{} as never,
	);
	return { service, versions, ruleSet: () => ruleSet };
}

describe('a rule set banded on MRP', () => {
	it('is not made active without an Otherwise: the answer names the step, and version 1 stays as it was', async () => {
		const { service, versions, ruleSet } = setup(bodyWith(null));
		const refusal = {
			code: 'bands_value_missing',
			severity: 'error',
			blockId: 'by-mrp',
			stepId: 'step-1',
			params: { field: 'line.mrp' },
		};
		expect(await service.activate('crs_1', { revision: 3, acceptChanges: [] }, 'adm_owner')).toEqual({
			outcome: 'invalid',
			issues: [refusal],
		});
		expect(versions.map((version) => version.version)).toEqual([1]);
		expect(ruleSet()).toMatchObject({ activeVersion: 1, revision: 3 });
		// The page says the same before anybody presses the button.
		expect(await service.detail('crs_1')).toMatchObject({ canActivate: false, issues: [refusal] });
	});

	it('is made active once it says what a line without an MRP earns', async () => {
		const { service, versions } = setup(bodyWith(NOTHING));
		expect(await service.activate('crs_1', { revision: 3, acceptChanges: [] }, 'adm_owner')).toMatchObject({
			outcome: 'activated',
			version: 2,
		});
		expect(versions.map((version) => version.version)).toEqual([2, 1]);
	});
});
