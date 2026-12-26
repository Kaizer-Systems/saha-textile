import type { CreatePaymentRequestInput } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { generateQuickInvoice, quickInvoiceStatus } from '../src/ccavenue/ccavenue-quick-invoice';

const created = {
	kind: 'found' as const,
	body: { invoice_status: '0', invoice_id: '9876543', tiny_url: 'https://payit.cc/I1' },
};

const input = (overrides: Partial<CreatePaymentRequestInput> = {}): CreatePaymentRequestInput => ({
	reference: 'ST-1',
	orderNumber: 'ST-1',
	currency: 'INR',
	amountMinor: 149_910,
	customer: { name: 'Example customer', email: 'customer@example.test', mobile: null },
	validDays: 7,
	emailSubject: 'Pay for your order',
	smsText: 'Pay your bill',
	items: [],
	...overrides,
});

const sent = (call: ReturnType<typeof vi.fn>): Record<string, string> =>
	call.mock.calls[0]?.[1] as Record<string, string>;

describe('CCAvenue quick invoice edge cases', () => {
	it('refuses a foreign currency before calling CCAvenue', async () => {
		const call = vi.fn();
		await expect(generateQuickInvoice({ call } as never, input({ currency: 'USD' }))).rejects.toThrow('in rupees');
		expect(call).not.toHaveBeenCalled();
	});

	it.each([
		['a number starting with 5', { countryCallingCode: '91', number: '5830012345' }],
		['a nine-digit number', { countryCallingCode: '91', number: '983001234' }],
		['a foreign calling code', { countryCallingCode: '44', number: '9830012345' }],
	])('refuses with no email and %s', async (_label, mobile) => {
		const call = vi.fn();
		await expect(
			generateQuickInvoice(
				{ call } as never,
				input({ customer: { name: 'Example customer', email: null, mobile } } as never),
			),
		).rejects.toThrow('needs an email or an Indian mobile number');
		expect(call).not.toHaveBeenCalled();
	});

	it('sends by SMS alone to an Indian mobile with no email, with our SMS words', async () => {
		const call = vi.fn(async () => created);
		await generateQuickInvoice(
			{ call } as never,
			input({
				customer: {
					name: 'Example customer',
					email: null,
					mobile: { countryCallingCode: '91', number: '6000000000' },
				},
			} as never),
		);
		expect(sent(call)).toMatchObject({
			bill_delivery_type: 'SMS',
			customer_email_id: '',
			customer_mobile_no: '6000000000',
			sms_content: 'Pay your bill',
		});
	});

	it('leaves out the SMS words when only email is sent', async () => {
		const call = vi.fn(async () => created);
		await generateQuickInvoice({ call } as never, input());
		expect(sent(call).bill_delivery_type).toBe('EMAIL');
		expect(sent(call)).not.toHaveProperty('sms_content');
	});

	it('clips the name, subject and SMS words to CCAvenue’s limits', async () => {
		const call = vi.fn(async () => created);
		await generateQuickInvoice(
			{ call } as never,
			input({
				customer: {
					name: 'n'.repeat(80),
					email: 'customer@example.test',
					mobile: { countryCallingCode: '91', number: '9830012345' },
				},
				emailSubject: 's'.repeat(150),
				smsText: 'm'.repeat(400),
			} as never),
		);
		expect(sent(call).customer_name).toHaveLength(60);
		expect(sent(call).customer_email_subject).toHaveLength(100);
		expect(sent(call).sms_content).toHaveLength(300);
	});

	it.each([1, 99, 100, 1_005, 149_910, 999_999_999])('writes %d paise as exact rupee text', async (amountMinor) => {
		const call = vi.fn(async () => created);
		await generateQuickInvoice({ call } as never, input({ amountMinor }));
		expect(sent(call).amount).toBe(
			`${Math.floor(amountMinor / 100)}.${String(amountMinor % 100).padStart(2, '0')}`,
		);
	});

	it.each([
		[
			'a non-zero invoice status',
			{ invoice_status: '1', invoice_id: '9', tiny_url: 'https://payit.cc/x', error_code: '51419' },
			'51419',
		],
		['no invoice id', { invoice_status: '0', invoice_id: ' ', tiny_url: 'https://payit.cc/x' }, null],
		['no short link', { invoice_status: '0', invoice_id: '9' }, null],
	])('refuses an answer with %s', async (_label, body, code) => {
		const call = vi.fn(async () => ({ kind: 'found' as const, body }));
		await expect(generateQuickInvoice({ call } as never, input())).rejects.toMatchObject({
			message: 'CCAvenue did not create the quick invoice',
			gatewayCode: code,
		});
	});
});

describe('CCAvenue quick invoice status edge cases', () => {
	it.each(['', 'abc', '12 34', '1'.repeat(26), '-1'])(
		'refuses the invoice id %j before calling CCAvenue',
		async (id) => {
			const call = vi.fn();
			await expect(quickInvoiceStatus({ call } as never, id)).rejects.toThrow('not numeric');
			expect(call).not.toHaveBeenCalled();
		},
	);

	it('reads no record as unknown', async () => {
		const call = vi.fn(async () => ({ kind: 'no-record' as const, code: '51419' }));
		await expect(quickInvoiceStatus({ call } as never, '9876543')).resolves.toMatchObject({
			state: 'unknown',
			payments: [],
		});
	});

	it('counts only paid records that carry a reference, from the order status list too', async () => {
		const call = vi.fn(async () => ({
			kind: 'found' as const,
			body: {
				order_Status_List: [
					{ order_status: 'Success', reference_no: '3130001', order_amt: '0.29', order_curr: 'INR' },
					{ order_status: 'Delivered', reference_no: '', order_amt: '10.00' },
					{ order_status: 'Awaited', reference_no: '3130002', order_amt: '10.00' },
					{ order_status: 'success', reference_no: '3130003', order_amt: '10.00' },
				],
			},
		}));
		const status = await quickInvoiceStatus({ call } as never, '9876543');
		expect(status.state).toBe('paid');
		expect(status.payments).toEqual([
			{ gatewayReference: '3130001', amountMinor: 29, currency: 'INR', at: expect.any(String), method: null },
		]);
		expect(status.auditRecord).toEqual({ invoice_id: '9876543', records: '4' });
	});

	it('reads an answer with no record list as open', async () => {
		const call = vi.fn(async () => ({ kind: 'found' as const, body: { invoice_List: 'none' } }));
		await expect(quickInvoiceStatus({ call } as never, '1')).resolves.toMatchObject({
			state: 'open',
			payments: [],
		});
	});
});
