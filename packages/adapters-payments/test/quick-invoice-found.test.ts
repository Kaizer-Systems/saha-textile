import { describe, expect, it } from 'vitest';

import { answering, apiFailure, apiSuccess, decryptForTest, testGateway } from './support';

/** The parameters of the one call made, decrypted. */
const askedOf = (calls: ReturnType<typeof answering>['calls']) =>
	JSON.parse(decryptForTest(calls[0]?.form.get('enc_request') ?? '')) as Record<string, unknown>;

describe('a CCAvenue quick invoice whose answer never came', () => {
	const paid = {
		order_status: 'Shipped',
		reference_no: '311008298114',
		order_amt: 2345,
		order_currncy: 'INR',
		order_date_time: '2026-12-20 15:30:00.000',
		order_option_type: 'OPTUPI',
	};

	it('is looked up by our own number, in CCAvenue’s characters, and found with its payments', async () => {
		const { fetch, calls } = answering(
			apiSuccess({ invoice_List: [{ ...paid, invoice_id: ' ' }, { invoice_id: '774411' }] }),
		);
		await expect(testGateway(fetch).findPaymentRequest({ reference: 'ST-1/A' })).resolves.toMatchObject({
			gatewayRequestId: '774411',
			url: null,
			report: {
				gatewayRequestId: '774411',
				state: 'paid',
				payments: [{ gatewayReference: '311008298114', amountMinor: 234_500, currency: 'INR' }],
			},
		});
		expect(calls).toHaveLength(1);
		expect(askedOf(calls)).toEqual({
			invoice_no: expect.stringMatching(/^[A-Za-z0-9]+/),
			invoice_type: 'quick',
			page_no: '1',
		});
	});

	it('is found without an id when CCAvenue names none', async () => {
		const { fetch } = answering(apiSuccess({ order_Status_List: [paid] }));
		await expect(testGateway(fetch).findPaymentRequest({ reference: 'ST-1' })).resolves.toMatchObject({
			gatewayRequestId: null,
			report: { gatewayRequestId: '', state: 'paid' },
		});
	});

	it('is null when CCAvenue holds no such invoice', async () => {
		const { fetch } = answering(apiFailure('No record', '51419'));
		await expect(testGateway(fetch).findPaymentRequest({ reference: 'ST-1' })).resolves.toBeNull();
	});
});
