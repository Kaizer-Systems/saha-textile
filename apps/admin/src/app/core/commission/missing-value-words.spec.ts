import { readFileSync } from 'node:fs';

import { CommissionBandField, CommissionRuleSetBody, ShippingRuleSetBody } from '@saha-textile/contracts';
import { validateCommissionRuleSet } from '@saha-textile/core-domain/commission';
import { validateShippingRuleSet } from '@saha-textile/core-domain/shipping';
import { describe, expect, it } from 'vitest';

import { newNode as newShippingNode } from '../shipping/blocks';
import { commissionFieldKey, newNode } from './blocks';

/**
 * Choose by value on a fact a line can be without (an MRP): the builders' own check stops the rule set going live until
 * it has an “Otherwise”, and says so in both languages. A new block starts on a value every line has, so it never asks.
 */

const words = (language: 'en' | 'bn'): Record<string, string> =>
	JSON.parse(readFileSync(`public/assets/i18n/${language}.json`, 'utf8')) as Record<string, string>;
const codes = (issues: ReadonlyArray<{ code: string }>) => issues.map((issue) => issue.code);

describe('a value a line can be without', () => {
	it('is worded in English and Bengali with the field’s own name, and says what to do', () => {
		const asked = CommissionBandField.options.flatMap((field) => {
			const node = { ...newNode('bands'), field } as ReturnType<typeof newNode>;
			const { issues } = validateCommissionRuleSet(CommissionRuleSetBody.parse({ steps: [{ id: 's', node }] }));
			return issues.filter((issue) => issue.code === 'bands_value_missing');
		});
		expect(asked).toMatchObject([{ stepId: 's', params: { field: 'line.mrp' } }]);
		const said = (['en', 'bn'] as const).map((language) => {
			const file = words(language);
			const field = file[commissionFieldKey(String(asked[0]?.params?.['field']))] as string;
			return (file['ship_issue_bands_value_missing'] as string).replace('{{field}}', field);
		});
		expect(said).toEqual([
			'some lines have no MRP. Add “Otherwise” to say what happens to them.',
			'কিছু লাইনে MRP নেই। সেগুলোর কী হবে তা বলতে “নইলে” যোগ করুন।',
		]);
	});

	it('is not what a new Choose by value block starts on, in either builder', () => {
		const commission = CommissionRuleSetBody.parse({ steps: [{ id: 's', node: newNode('bands') }] });
		expect(codes(validateCommissionRuleSet(commission).issues)).toEqual(['percent_missing']);
		const shipping = ShippingRuleSetBody.parse({
			steps: [{ id: 's', scope: 'wholeCart', combine: 'sum', node: newShippingNode('bands') }],
			adjust: [],
		});
		expect(codes(validateShippingRuleSet(shipping).issues)).toEqual(['branch_no_result']);
	});
});
