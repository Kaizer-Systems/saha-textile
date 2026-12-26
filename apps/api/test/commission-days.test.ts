import {
	CommissionRuleSetBody,
	type CommissionInForce,
	type CommissionNode,
	type CommissionRuleSet,
	type CommissionRuleSetVersion,
} from '@saha-textile/contracts';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { CommissionRulesService } from '../src/commission/commission-rules.service';
import { dateRulesOver, refusedDay } from './date-rules-memory';

/** The days a commission rule set's version is in force: a draft holds any, and they are judged as it goes live. */

beforeEach(() => {
	// 10 in the morning of 26 December 2026 in India.
	vi.useFakeTimers({ now: new Date('2026-12-26T04:30:00.000Z'), toFake: ['Date'] });
});
afterEach(() => {
	vi.useRealTimers();
});

const PERCENT: CommissionNode = {
	kind: 'result',
	id: 'rate',
	result: { kind: 'percent', percent: 1, pay: { after: 'saleMonth' } },
};
const body = (inForce: CommissionInForce, node: CommissionNode = PERCENT) =>
	CommissionRuleSetBody.parse({ steps: [{ id: 'step-1', node }], inForce });

function setup(draft: CommissionRuleSetBody, live: CommissionInForce | null = null) {
	const activate = vi.fn(async (_next: CommissionRuleSet, _version: CommissionRuleSetVersion) => true);
	const versions = live ? [{ ruleSetId: 'crs_1', version: 1, body: body(live), acceptedChanges: [] }] : [];
	const service = new CommissionRulesService(
		{
			findRuleSet: async () => ({
				id: 'crs_1',
				name: 'Puja',
				kind: 'own',
				activeVersion: live ? 1 : null,
				draft,
				testSales: [],
				revision: 3,
				updatedBy: null,
			}),
			listVersions: async () => versions,
			getSettings: async () => null,
			listExceptions: async () => [],
			activate,
		} as never,
		{} as never,
		{ list: async () => [] } as never,
		{ boxes: async () => [] } as never,
		{} as never,
		{} as never,
		{} as never,
		{} as never,
		{} as never,
		null,
		null,
		dateRulesOver(),
	);
	const go = () => refusedDay(service.activate('crs_1', { revision: 3, acceptChanges: [] }, 'adm_owner'));
	return { service, activate, go };
}

it('goes live for past sales, and ahead as far as plans go', async () => {
	expect(await setup(body({ from: '2019-04-01', to: '2020-03-31' })).go()).toBe('taken');
	expect(await setup(body({ from: '2026-12-26', to: null })).go()).toBe('taken');
	const late = setup(body({ from: '2027-10-01', to: '2099-10-20' }));
	expect(await late.go()).toEqual({
		code: 'date_beyond_horizon',
		path: 'inForce.to',
		field: 'commissionRule.to',
		sent: '2099-10-20',
		first: undefined,
		last: '2027-12-26',
	});
	expect(late.activate).not.toHaveBeenCalled();
	expect(await setup(body({ from: '2099-10-01', to: null })).go()).toMatchObject({ path: 'inForce.from' });
});

it('keeps the days of the version in force now when they are not changed', async () => {
	const far = { from: '2028-01-01', to: '2028-12-31' };
	expect(await setup(body(far), far).go()).toBe('taken');
	expect(await setup(body({ ...far, to: '2029-01-31' }), far).go()).toMatchObject({ path: 'inForce.to' });
});

it('says a backwards pair and a day no calendar has as mistakes of the blocks', async () => {
	const issues = async (draft: CommissionRuleSetBody) => {
		const result = await setup(draft).service.activate('crs_1', { revision: 3, acceptChanges: [] }, 'adm_owner');
		return result.outcome === 'invalid' && result.issues.map(({ code, blockId }) => [code, blockId]);
	};
	expect(await issues(body({ from: '2026-10-20', to: '2026-10-01' }))).toEqual([['in_force_backwards', 'inForce']]);
	const soldOn = (value: string): CommissionNode => ({
		kind: 'if',
		id: 'if-1',
		when: {
			kind: 'group',
			id: 'g-1',
			join: 'all',
			items: [{ kind: 'condition', id: 'c-1', field: 'month.saleDate', op: 'is', value }],
		},
		then: PERCENT,
		otherwise: { kind: 'result', id: 'else', result: { kind: 'nothing' } },
	});
	const always = { from: null, to: null };
	expect(await setup(body(always, soldOn('2026-02-28'))).go()).toBe('taken');
	expect(await issues(body(always, soldOn('2026-02-31')))).toEqual([[expect.any(String), 'c-1']]);
});
