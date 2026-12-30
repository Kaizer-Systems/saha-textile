import { describe, expect, it } from 'vitest';

import { refused } from '@core/accounts/cash-short.testing';
import { commissionProblemKey } from '@core/commission/commission.gateway';

import { shippingProblemKey } from './shipping.gateway';

/** A rule set or an exception somebody else deleted meanwhile, on the pages of both kinds of rules. */
describe('a refusal every page says the same way, on the shipping and commission pages', () => {
	it.each(['exception_not_found', 'rule_set_not_found'])('says %s by its own words', (code) => {
		expect(shippingProblemKey(refused(code))).toBe(`refused_${code}`);
		expect(commissionProblemKey(refused(code))).toBe(`refused_${code}`);
	});

	it('keeps each page’s own words first, and the general ones last', () => {
		expect(shippingProblemKey(refused('rule_set_in_use'))).toBe('ship_err_rule_set_in_use');
		expect(shippingProblemKey(refused('unheard_of'))).toBe('ship_err_general');
		expect(commissionProblemKey(refused('unheard_of'))).toBeNull();
	});
});
