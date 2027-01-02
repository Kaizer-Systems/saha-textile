import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { describe, expect, it } from 'vitest';

import { refused } from '@core/accounts/cash-short.testing';
import { commissionProblemKey, CommissionGateway } from '@core/commission/commission.gateway';
import { ONCE_ITEM, QUIET_ERRORS } from '@core/interceptors/request-flags';

import { ShippingGateway, shippingProblemKey } from './shipping.gateway';

import type { Observable } from 'rxjs';

describe.each([
	['shipping', ShippingGateway],
	['commission', CommissionGateway],
] as const)('a new rule set of %s', (_of, Gateway) => {
	it('is named by the rule set it copies where a page lists several, and by nothing on a page of its own', () => {
		TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
		const gateway: ShippingGateway | CommissionGateway = TestBed.inject<ShippingGateway | CommissionGateway>(
			Gateway,
		);
		const create = (copyOf?: string): Observable<unknown> =>
			gateway.create({ name: 'Festive', description: '', use: 'both', copyFromId: 'rs_1' }, copyOf);
		const asked = TestBed.inject(HttpTestingController);
		const said = (copyOf?: string) => {
			create(copyOf).subscribe();
			const { request } = asked.expectOne((sent) => sent.url.endsWith('/rule-sets'));
			return [request.context.get(ONCE_ITEM), request.context.get(QUIET_ERRORS)];
		};
		expect(said('rs_1')).toEqual(['rs_1', true]);
		expect(said()).toEqual([null, true]);
	});
});

/** A rule set or an exception somebody else deleted meanwhile, on the pages of both kinds of rules. */
describe('a refusal every page says the same way, on the shipping and commission pages', () => {
	it.each(['exception_not_found', 'exception_target_fixed', 'rule_set_not_found'])(
		'says %s by its own words',
		(code) => {
			expect(shippingProblemKey(refused(code))).toBe(`refused_${code}`);
			expect(commissionProblemKey(refused(code))).toBe(`refused_${code}`);
		},
	);

	it('keeps each page’s own words first, and the general ones last', () => {
		expect(shippingProblemKey(refused('rule_set_in_use'))).toBe('ship_err_rule_set_in_use');
		expect(shippingProblemKey(refused('home_country_fixed'))).toBe('ship_err_home_country_fixed');
		expect(shippingProblemKey(refused('unheard_of'))).toBe('ship_err_general');
		expect(commissionProblemKey(refused('unheard_of'))).toBeNull();
	});
});
