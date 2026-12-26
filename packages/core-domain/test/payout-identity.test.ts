import { describe, expect, it } from 'vitest';

import { gatewayPayers } from '../src/payments/payment-methods';
import { gatewayNamed, payoutHolds, payoutOfProvider, payoutPayer } from '../src/settlements/payout-identity';

/** Whose payout it is and what makes it the same payout: never the name typed (review R2-11, 24 Dec 2026). */

const row = (id: string, parentId: string | null, en: string, over: Record<string, unknown> = {}) => ({
	id,
	parentId,
	kind: 'gateway',
	systemKey: null,
	name: { en, bn: '' },
	order: 0,
	on: true,
	takenAt: null,
	usedAt: null,
	provider: null,
	paysInto: [],
	charges: {},
	gateway: null,
	used: false,
	merchantId: null,
	terminalId: null,
	...over,
});
const ROWS = [
	row('pm_gateways', null, 'Online payment gateways'),
	row('pm_paypal', 'pm_gateways', 'PayPal', { gateway: 'paypal', order: 1, on: false }),
	// Given another name since: still CCAvenue.
	row('pm_cca', 'pm_gateways', 'Cards online', { gateway: 'ccavenue' }),
	row('pm_card', null, 'Card', { kind: 'card' }),
	row('pm_pine', 'pm_card', 'Pine Labs', { kind: 'card' }),
	row('pm_plutus', 'pm_pine', 'Plutus 2', { kind: 'card' }),
	row('pm_upi', null, 'UPI', { kind: 'upi' }),
	row('pm_phonepe', 'pm_upi', 'PhonePe', {
		kind: 'upi',
		paysInto: [{ bankAccountId: 'bank_1', from: '2026-04-01' }],
	}),
] as unknown as Parameters<typeof payoutPayer>[1] & Parameters<typeof gatewayPayers>[0];

describe('the gateway a name means', () => {
	it.each([
		['CCAvenue', 'ccavenue'],
		['ccavenue', 'ccavenue'],
		[' CC Avenue ', 'ccavenue'],
		['CC-Avenue (HDFC)', 'ccavenue'],
		['Pay Pal', 'paypal'],
		['RazorPay', 'razorpay'],
		['PhonePe', null],
		['', null],
	])('%s is %s', (name, gateway) => expect(gatewayNamed(name)).toBe(gateway));
});

describe('whose payout a file is', () => {
	const of = (kind: string, provider: string, methodRowId?: string) => {
		const payer = payoutPayer({ kind, provider, methodRowId } as never, ROWS);
		return [payer.gateway, payer.methodRowId, payer.name];
	};
	it.each([
		// kind, name typed, row picked: gateway, row, name kept
		['gateway', 'anything', 'pm_cca', ['ccavenue', 'pm_cca', 'Cards online']],
		['gateway', 'CC Avenue', undefined, ['ccavenue', 'pm_cca', 'Cards online']],
		['gateway', 'cards ONLINE', undefined, ['ccavenue', 'pm_cca', 'Cards online']],
		// A gateway with no row here is still known by its own id.
		['gateway', 'Razorpay', undefined, ['razorpay', null, 'Razorpay']],
		// A UPI provider's file, by its row; typed, it keeps the name only.
		['gateway', 'CCAvenue', 'pm_phonepe', [null, 'pm_phonepe', 'PhonePe']],
		['gateway', ' PhonePe ', undefined, [null, null, 'PhonePe']],
		['card_machine', 'x', 'pm_plutus', [null, 'pm_plutus', 'Pine Labs › Plutus 2']],
		['card_machine', 'HDFC POS', undefined, [null, null, 'HDFC POS']],
		// A courier named like a gateway is no gateway.
		['cod', 'CCAvenue', undefined, [null, null, 'CCAvenue']],
		// A row gone since keeps the name sent with it.
		['cod', 'Shiprocket', 'pm_gone', [null, 'pm_gone', 'Shiprocket']],
		['gateway', 'Card', 'pm_card', [null, 'pm_card', 'Card']],
	])('%s, "%s", row %s', (kind, provider, rowId, expected) => {
		expect(of(kind as string, provider as string, rowId as string | undefined)).toEqual(expected);
	});
	it('needs no row to be set up', () => {
		expect(payoutPayer({ kind: 'gateway', provider: 'cc avenue', methodRowId: null }, [])).toEqual({
			gateway: 'ccavenue',
			methodRowId: null,
			name: 'cc avenue',
		});
	});
});

describe('what a payout holds', () => {
	const payout = (over: Record<string, unknown> = {}) =>
		payoutHolds({
			kind: 'gateway',
			bankAccountId: 'bank_1',
			payoutReference: 'UTR 1',
			gateway: 'ccavenue',
			methodRowId: 'pm_cca',
			...over,
		} as never);
	/** Whether the second import is the same payout as the first. */
	const same = (over: Record<string, unknown>) => payout(over).some((hold) => payout().includes(hold));
	it.each([
		// what differs from the first import, the same payout?
		['the reference typed in small letters, without its space', { payoutReference: 'utr1' }, true],
		['the gateway’s row gone', { methodRowId: null }, true],
		['into another bank account', { bankAccountId: 'bank_2' }, true],
		['the same transfer under another provider', { gateway: 'paypal', methodRowId: 'pm_paypal' }, true],
		['the same transfer under a provider with no row', { gateway: null, methodRowId: null }, true],
		['another reference', { payoutReference: 'UTR 2' }, false],
		['another provider into another bank account', { gateway: 'paypal', bankAccountId: 'bank_2' }, false],
		['a courier’s remittance of the same number', { kind: 'cod', gateway: null }, false],
	])('%s', (_what, over, expected) => expect(same(over)).toBe(expected));
	it('names a provider’s row where there is no gateway, and only the bank where there is neither', () => {
		expect(payout({ gateway: null })).toEqual(['gateway|bank:bank_1|UTR1', 'gateway|row:pm_cca|UTR1']);
		expect(payout({ gateway: null, methodRowId: null })).toEqual(['gateway|bank:bank_1|UTR1']);
	});
});

describe('the payouts of one provider', () => {
	it('are the gateway’s own, whatever they were named, or those of its row and the rows inside it', () => {
		const cca = { id: 'pm_cca', gateway: 'ccavenue' as const };
		const pine = { id: 'pm_pine', gateway: null };
		expect(payoutOfProvider({ gateway: 'ccavenue' }, ROWS, cca)).toBe(true);
		expect(payoutOfProvider({ gateway: 'paypal', methodRowId: 'pm_paypal' }, ROWS, cca)).toBe(false);
		expect(payoutOfProvider({ methodRowId: 'pm_plutus' }, ROWS, pine)).toBe(true);
		expect(payoutOfProvider({ methodRowId: 'pm_cca' }, ROWS, pine)).toBe(false);
		expect(payoutOfProvider({}, ROWS, pine)).toBe(false);
	});
	it('come from every gateway, one switched off too, and then the UPI providers', () => {
		expect(gatewayPayers(ROWS).map((p) => [p.row.id, p.path, p.machines])).toEqual([
			['pm_cca', ['Cards online'], []],
			['pm_paypal', ['PayPal'], []],
			['pm_phonepe', ['PhonePe'], []],
		]);
	});
});
