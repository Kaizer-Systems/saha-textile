import { describe, expect, it } from 'vitest';

import { ccavenueWayOfPaying } from '../src/ccavenue/ccavenue-way-of-paying';
import { answering, apiSuccess, callbackForm, hostedResponse, statusRecord, testGateway } from './support';

/** Brief 26 revision 8 (R8-D2): how the shopper paid through CCAvenue, for the agreed charge of that way. */

describe('CCAvenue’s way of paying', () => {
	it('reads the callback’s payment mode and the status record’s option type, whatever their case', () => {
		expect(
			[' Credit Card ', 'Debit Card', 'NET BANKING', 'UPI', 'Unified Payments', 'Wallet'].map(
				ccavenueWayOfPaying,
			),
		).toEqual([
			{ wayOfPaying: 'card' },
			{ wayOfPaying: 'card' },
			{ wayOfPaying: 'netBanking' },
			{ wayOfPaying: 'upi' },
			{ wayOfPaying: 'upi' },
			{ wayOfPaying: 'wallet' },
		]);
		expect(['OPTCRDC', 'OPTDBCRD', 'OPTNBK', 'OPTUPI', 'OPTWLT', 'OPTMOBP'].map(ccavenueWayOfPaying)).toEqual([
			{ wayOfPaying: 'card' },
			{ wayOfPaying: 'card' },
			{ wayOfPaying: 'netBanking' },
			{ wayOfPaying: 'upi' },
			{ wayOfPaying: 'wallet' },
			{ wayOfPaying: 'wallet' },
		]);
	});

	it('says nothing for a way it doesn’t know, or no way at all', () => {
		expect([ccavenueWayOfPaying('EMI'), ccavenueWayOfPaying(undefined), ccavenueWayOfPaying(7)]).toEqual([
			{},
			{},
			{},
		]);
	});

	it('comes back on the callback and on the status check', async () => {
		const gateway = testGateway(answering(apiSuccess(statusRecord())).fetch);
		const callback = await gateway.verifyCallback(callbackForm(hostedResponse()));
		expect(callback.wayOfPaying).toBe('netBanking');
		const status = await gateway.fetchPaymentStatus({ attemptId: 'attempt-1' });
		expect(status?.wayOfPaying).toBe('card');
		const plain = testGateway(answering(apiSuccess(statusRecord({ order_option_type: 'OPTEMI' }))).fetch);
		expect(await plain.fetchPaymentStatus({ attemptId: 'attempt-1' })).not.toHaveProperty('wayOfPaying');
	});
});
