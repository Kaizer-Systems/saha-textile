import type { PaymentMethodNode, PaymentMethodWrite } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import {
	bankHolder,
	bankOn,
	chainOf,
	chargeWay,
	childrenOf,
	defaultsAfter,
	instrumentLabel,
	instrumentsOf,
	kindHoldsRows,
	kindNeedsBank,
	methodChargeFor,
	methodClearing,
	methodOf,
	methodWriteRefusal,
	ownPlaceOn,
	paymentChoices,
	payoutProviders,
	pickedInstrument,
	pickRefusal,
	placeMove,
	placeRefusal,
	printedName,
	providerOf,
	rowOff,
	rowsNeedingBank,
	rowsTaking,
	usedAtOf,
	usedHere,
	type BankChoice,
} from '../src/payments/payment-methods';

/** Brief 26 revision 9: payment methods as rows of any depth, set up by staff (owner, 30 Nov). */

const AT = '2026-11-30T06:00:00.000Z';
const TAKEN = { counter: true, recordPayment: true, businessReceipt: true };
const debit = { percent: 0.4, flatINR: 0, gstPercent: 18 };

function row(over: Partial<PaymentMethodNode> & Pick<PaymentMethodNode, 'id' | 'kind'>): PaymentMethodNode {
	return {
		parentId: null,
		systemKey: null,
		name: { en: over.id, bn: '' },
		order: 0,
		on: true,
		takenAt: null,
		usedAt: null,
		provider: null,
		merchantId: null,
		terminalId: null,
		upiId: null,
		paysInto: [],
		charges: null,
		gateway: null,
		used: false,
		version: 0,
		createdAt: AT,
		updatedAt: AT,
		updatedBy: null,
		...over,
	};
}

const hdfc = [{ bankAccountId: 'bank_hdfc', from: '2026-11-01' }];
const rows: PaymentMethodNode[] = [
	row({ id: 'cash', kind: 'cash', name: { en: 'Cash', bn: 'ক্যাশ' }, takenAt: TAKEN, order: 0 }),
	row({ id: 'upi', kind: 'upi', name: { en: 'UPI', bn: 'UPI' }, takenAt: TAKEN, order: 1 }),
	row({
		id: 'gpay',
		parentId: 'upi',
		kind: 'upi',
		paysInto: hdfc,
		usedAt: { online: false, locationIds: ['loc_g'] },
	}),
	row({
		id: 'invoice_upi',
		parentId: 'upi',
		kind: 'upi',
		order: 1,
		paysInto: hdfc,
		usedAt: { online: true, locationIds: [] },
	}),
	row({ id: 'card', kind: 'card', name: { en: 'Card', bn: 'কার্ড' }, takenAt: TAKEN, order: 2 }),
	row({
		id: 'pine',
		parentId: 'card',
		kind: 'card',
		name: { en: 'Pine Labs', bn: '' },
		provider: 'Pine Labs',
		paysInto: hdfc,
		charges: { debitCard: debit },
	}),
	row({ id: 'plutus1', parentId: 'pine', kind: 'card', usedAt: { online: false, locationIds: ['loc_g'] } }),
	row({
		id: 'plutus2',
		parentId: 'pine',
		kind: 'card',
		order: 1,
		usedAt: { online: false, locationIds: ['loc_b'] },
		paysInto: [
			{ bankAccountId: 'bank_sbi', from: '2026-11-10' },
			{ bankAccountId: 'bank_axis', from: '2026-12-01' },
		],
	}),
	row({ id: 'mswipe', parentId: 'card', kind: 'card', order: 1, usedAt: { online: false, locationIds: ['loc_b'] } }),
	row({
		id: 'bank',
		kind: 'bankTransfer',
		name: { en: 'Bank transfer', bn: 'ব্যাংক ট্রান্সফার' },
		takenAt: TAKEN,
		order: 3,
	}),
	row({
		id: 'cod',
		kind: 'cashOnDelivery',
		name: { en: 'Cash on delivery', bn: 'ক্যাশ অন ডেলিভারি' },
		takenAt: TAKEN,
		on: false,
		order: 4,
	}),
	row({ id: 'ship', parentId: 'cod', kind: 'cashOnDelivery', paysInto: hdfc }),
	row({ id: 'gateways', kind: 'gateway', takenAt: TAKEN, order: 5 }),
];
const banks: BankChoice[] = [
	{ id: 'bank_hdfc', shortName: 'HDFC current ··4521', active: true, locationIds: [] },
	{ id: 'bank_sbi', shortName: 'SBI savings ··0937', active: true, locationIds: ['loc_b'] },
	{ id: 'bank_old', shortName: 'Closed', active: false, locationIds: [] },
];
const place = (id: string) => ({ loc_g: 'Gariahat store', loc_b: 'Behala store' })[id] ?? id;

describe('the kinds the code still decides', () => {
	it('knows which need a bank, which hold rows, the second field and the charge way', () => {
		expect(
			['cash', 'bankTransfer', 'upi', 'card', 'cashOnDelivery', 'gateway'].map((k) => kindNeedsBank(k as never)),
		).toEqual([false, false, true, true, true, true]);
		expect(
			['cash', 'bankTransfer', 'upi', 'card', 'cashOnDelivery', 'gateway'].map((k) => kindHoldsRows(k as never)),
		).toEqual([false, false, true, true, true, false]);
		expect(
			['upi', 'card', 'bankTransfer', 'cashOnDelivery', 'cash', 'gateway'].map((k) =>
				instrumentLabel(k as never),
			),
		).toEqual(['paid_to', 'machine', 'into', 'courier', null, null]);
		expect(['card', 'upi', 'cashOnDelivery', 'cash'].map((k) => chargeWay(k as never))).toEqual([
			'debitCard',
			'upi',
			'collection',
			null,
		]);
	});
});

describe('settings taken from the nearest level above', () => {
	it('walks up to the method, and stops at a broken or looping parent', () => {
		expect(chainOf(rows, 'plutus1').map((r) => r.id)).toEqual(['plutus1', 'pine', 'card']);
		expect(methodOf(rows, 'plutus2')?.id).toBe('card');
		expect(methodOf(rows, 'nothing')).toBeNull();
		const loop = [row({ id: 'a', kind: 'card', parentId: 'b' }), row({ id: 'b', kind: 'card', parentId: 'a' })];
		expect(chainOf(loop, 'a').map((r) => r.id)).toEqual(['a', 'b']);
		expect(chainOf([row({ id: 'x', kind: 'card', parentId: 'gone' })], 'x').map((r) => r.id)).toEqual(['x']);
	});

	it('takes the bank of the deepest level that has one, by day', () => {
		expect(bankHolder(rows, 'plutus1')?.id).toBe('pine');
		expect(bankHolder(rows, 'plutus2')?.id).toBe('plutus2');
		expect(bankHolder(rows, 'mswipe')).toBeNull();
		expect(bankOn(rows, 'plutus1', '2026-11-30')).toBe('bank_hdfc');
		expect(bankOn(rows, 'plutus2', '2026-11-30')).toBe('bank_sbi');
		expect(bankOn(rows, 'plutus2', '2026-12-02')).toBe('bank_axis');
		expect(bankOn(rows, 'plutus2', '2026-11-01')).toBeNull();
		expect(bankOn(rows, 'mswipe', '2026-11-30')).toBeNull();
	});

	it('finds the rows below a level that take its bank, down to one with its own', () => {
		const bank = [{ bankAccountId: 'bank_a', from: '2026-04-01' }];
		const rows = [
			row({ id: 'pine', kind: 'card', paysInto: bank }),
			row({ id: 'p1', kind: 'card', parentId: 'pine' }),
			row({ id: 'p1a', kind: 'card', parentId: 'p1' }),
			row({ id: 'p2', kind: 'card', parentId: 'pine', paysInto: bank }),
			row({ id: 'p2a', kind: 'card', parentId: 'p2' }),
		];
		const own = ({ paysInto }: PaymentMethodNode) => paysInto.length > 0;
		expect(rowsTaking(rows, 'pine', own)).toEqual(['pine', 'p1', 'p1a']);
		expect(rowsTaking(rows, 'p2', own)).toEqual(['p2', 'p2a']);
		expect(rowsTaking(rows, 'p1a', own)).toEqual(['p1a']);
	});

	it('inherits the provider, the charges and where it is used', () => {
		expect(providerOf(rows, 'plutus2')).toBe('Pine Labs');
		expect(providerOf(rows, 'mswipe')).toBeNull();
		expect(methodChargeFor(rows, 'plutus1', 'debitCard')).toEqual(debit);
		expect(methodChargeFor(rows, 'plutus1', 'creditCard')).toBeNull();
		expect(usedAtOf(rows, 'plutus1')).toEqual({ online: false, locationIds: ['loc_g'] });
		expect(usedAtOf(rows, 'pine')).toBeNull();
	});

	it('names the clearing account after the level that holds the bank', () => {
		expect(methodClearing({ id: 'pine', name: { en: 'Pine Labs', bn: '' } })).toEqual({
			role: 'payment_method_clearing_pine',
			name: 'Pine Labs clearing',
		});
		// A row staff add has a UUID id: the role keeps to lower-case letters, digits and "_", 60 at most.
		const added = methodClearing({
			id: 'pm_6b1b85a7-fcb6-462b-ac3a-532ee9859f11',
			name: { en: 'Pine Labs', bn: '' },
		});
		expect(added.role).toBe('payment_method_clearing_pm_6b1b85a7fcb6462bac3a532ee9859f11');
		expect(added.role).toMatch(/^[a-z][a-z0-9_]{1,59}$/);
		expect(methodClearing({ id: `pm_${'x'.repeat(50)}`, name: { en: 'Long', bn: '' } }).role).toHaveLength(60);
	});

	it('keeps the method’s printed name for a payment', () => {
		expect(printedName(rows, 'plutus1')).toEqual({ en: 'Card', bn: 'কার্ড' });
		expect(printedName(rows, null)).toBeNull();
		expect(printedName(rows, undefined)).toBeNull();
		expect(printedName(rows, 'nothing')).toBeNull();
	});
});

describe('what is offered where', () => {
	it('places a row where the payment is taken: everywhere, its stores, or (not at a store) online', () => {
		expect(usedHere(null, 'loc_g')).toBe(true);
		expect(usedHere({ online: false, locationIds: ['loc_g'] }, 'loc_g')).toBe(true);
		expect(usedHere({ online: false, locationIds: ['loc_g'] }, 'loc_b')).toBe(false);
		expect(usedHere({ online: true, locationIds: [] }, 'loc_b')).toBe(false);
		expect(usedHere({ online: false, locationIds: [] }, 'loc_b')).toBe(true);
		expect(usedHere({ online: true, locationIds: [] })).toBe(true);
		expect(usedHere({ online: false, locationIds: [] })).toBe(true);
		expect(usedHere({ online: false, locationIds: ['loc_g'] })).toBe(false);
		// Revision 11 (Q-b): at a store, a row marked Online isn't offered unless it is also at that store.
		expect(usedHere({ online: true, locationIds: ['loc_g'] }, 'loc_b')).toBe(false);
		expect(usedHere({ online: true, locationIds: ['loc_g'] }, 'loc_g')).toBe(true);
	});

	it('greys a row switched off above, or with no bank on any level', () => {
		expect(rowOff(rows, 'ship')).toBe('switched_off');
		expect(rowOff(rows, 'mswipe')).toBe('no_bank');
		expect(rowOff(rows, 'plutus1')).toBeNull();
		expect(rowOff(rows, 'cash')).toBeNull();
		expect(rowOff(rows, 'nothing')).toBeNull();
	});

	it('lists rows in their order and the instruments with nothing inside', () => {
		expect(childrenOf(rows, 'card').map((r) => r.id)).toEqual(['pine', 'mswipe']);
		const tie = [
			row({ id: 'b', kind: 'upi', name: { en: 'B', bn: '' } }),
			row({ id: 'a', kind: 'upi', name: { en: 'A', bn: '' } }),
		];
		expect(childrenOf(tie, null).map((r) => r.id)).toEqual(['a', 'b']);
		expect(instrumentsOf(rows, 'card').map((r) => r.id)).toEqual(['plutus1', 'plutus2', 'mswipe']);
	});

	it('offers the counter of one store its own machines and QR codes, greyed when they have no bank', () => {
		const behala = paymentChoices(rows, banks, 'counter', 'loc_b', place);
		// Revision 11 (L2): UPI's QR codes are all at other places, so it is offered with no list, on its own bank.
		expect(behala.map((m) => [m.id, m.label, m.off])).toEqual([
			['cash', null, null],
			['upi', 'paid_to', 'no_bank'],
			['card', 'machine', null],
			['bank', 'into', null],
		]);
		expect(behala.find((m) => m.id === 'upi')?.instruments).toEqual([]);
		expect(behala.find((m) => m.id === 'card')?.instruments).toEqual([
			{ id: 'plutus2', path: ['Pine Labs', 'plutus2'], places: ['Behala store'], bankAccount: false, off: null },
			{ id: 'mswipe', path: ['mswipe'], places: ['Behala store'], bankAccount: false, off: 'no_bank' },
		]);
		expect(behala.find((m) => m.id === 'bank')?.instruments.map((b) => b.id)).toEqual(['bank_hdfc', 'bank_sbi']);
		const gariahat = paymentChoices(rows, banks, 'counter', 'loc_g', place);
		expect(gariahat.find((m) => m.id === 'bank')?.instruments.map((b) => b.id)).toEqual(['bank_hdfc']);
	});

	it('offers Record payment not at a store the rows marked Online, with every bank account', () => {
		const record = paymentChoices(rows, banks, 'recordPayment', undefined, place);
		expect(record.find((m) => m.id === 'upi')?.instruments.map((i) => i.id)).toEqual(['invoice_upi']);
		// Every machine is at a store: Card is offered with no list, posting to its own bank (none yet).
		expect(record.find((m) => m.id === 'card')).toMatchObject({ instruments: [], off: 'no_bank' });
		const behalaOrder = paymentChoices(rows, banks, 'recordPayment', 'loc_b', place);
		expect(behalaOrder.find((m) => m.id === 'card')?.instruments.map((i) => i.id)).toEqual(['plutus2', 'mswipe']);
		expect(record.find((m) => m.id === 'bank')?.instruments).toHaveLength(2);
	});

	it('leaves out gateways, switched-off methods, other screens and other places', () => {
		const only = (over: Partial<PaymentMethodNode>) => [
			row({ id: 'm', kind: 'upi', takenAt: TAKEN, paysInto: hdfc, ...over }),
		];
		expect(paymentChoices(only({ takenAt: { ...TAKEN, counter: false } }), [], 'counter', 'loc_b', place)).toEqual(
			[],
		);
		expect(paymentChoices(only({ takenAt: null }), [], 'counter', 'loc_b', place)).toEqual([]);
		expect(
			paymentChoices(only({ usedAt: { online: false, locationIds: ['loc_g'] } }), [], 'counter', 'loc_b', place),
		).toEqual([]);
		expect(paymentChoices(only({}), [], 'counter', 'loc_b', place)[0]?.off).toBeNull();
		expect(paymentChoices(only({ paysInto: [] }), [], 'counter', 'loc_b', place)[0]?.off).toBe('no_bank');
	});
});

describe('a method whose machines all wait for a bank', () => {
	it('is greyed as a whole, leaves out a switched-off machine and names no store for one used everywhere', () => {
		const set = [
			row({ id: 'm', kind: 'card', takenAt: TAKEN }),
			row({ id: 'a', parentId: 'm', kind: 'card' }),
			row({ id: 'b', parentId: 'm', kind: 'card', on: false, order: 1 }),
		];
		const [card] = paymentChoices(set, [], 'counter', 'loc_b', place);
		expect(card?.off).toBe('no_bank');
		expect(card?.instruments).toEqual([{ id: 'a', path: ['a'], places: [], bankAccount: false, off: 'no_bank' }]);
	});
});

describe('the providers a payout file comes from (F5)', () => {
	it('lists each row below a method that holds a bank or rows inside, with its machines, leaving out what is off', () => {
		const providers = payoutProviders(rows, 'card');
		expect(providers.map((p) => [p.row.id, p.path, p.machines.map((m) => m.id)])).toEqual([
			['pine', ['Pine Labs'], ['plutus1', 'plutus2']],
			['plutus2', ['Pine Labs', 'plutus2'], ['plutus2']],
		]);
		expect(payoutProviders(rows, 'cashOnDelivery')).toEqual([]);
		expect(payoutProviders(rows, 'upi').map((p) => p.row.id)).toEqual(['gpay', 'invoice_upi']);
	});
});

describe('Setup to finish (F6)', () => {
	it('lists the rows with nothing inside and no bank on any level, never under a method switched off', () => {
		expect(rowsNeedingBank(rows).map((r) => r.id)).toEqual(['mswipe']);
		const lone = [
			row({ id: 'upi', kind: 'upi', takenAt: TAKEN }),
			row({ id: 'cash', kind: 'cash', takenAt: TAKEN }),
			row({ id: 'gw', kind: 'gateway', takenAt: TAKEN }),
			row({ id: 'cod', kind: 'cashOnDelivery', on: false }),
			row({ id: 'ship', parentId: 'cod', kind: 'cashOnDelivery' }),
		];
		expect(rowsNeedingBank(lone).map((r) => r.id)).toEqual(['upi']);
	});
});

describe('checking a pick before a payment is recorded', () => {
	const choices = paymentChoices(rows, banks, 'counter', 'loc_b', place);
	it('needs a usable instrument where there is a choice, and takes the only one by itself', () => {
		expect(pickRefusal(choices, 'card', 'plutus2')).toBeNull();
		expect(pickRefusal(choices, 'card', 'mswipe')).toBe('payment_method_no_bank');
		expect(pickRefusal(choices, 'card', 'plutus9')).toBe('payment_instrument_unknown');
		expect(pickRefusal(choices, 'card', null)).toBeNull();
		expect(pickRefusal(choices, 'bank', null)).toBe('payment_instrument_needed');
		expect(pickRefusal(choices, 'cash', null)).toBeNull();
		expect(pickRefusal(choices, 'cash', 'x')).toBe('payment_instrument_unknown');
		expect(pickRefusal(choices, 'cod', null)).toBe('payment_method_not_here');
		const noBank = paymentChoices([row({ id: 'm', kind: 'upi', takenAt: TAKEN })], [], 'counter', undefined, place);
		expect(pickRefusal(noBank, 'm', null)).toBe('payment_method_no_bank');
		const card = choices.find((m) => m.id === 'card');
		expect(card && pickedInstrument(card, null)).toBe('plutus2');
		expect(card && pickedInstrument(card, 'mswipe')).toBe('mswipe');
		const bank = choices.find((m) => m.id === 'bank');
		expect(bank && pickedInstrument(bank, null)).toBeNull();
	});
});

describe('the checks on Add and Save', () => {
	const write = (over: Partial<PaymentMethodWrite>): PaymentMethodWrite => ({
		parentId: 'pine',
		kind: 'card',
		name: { en: 'Plutus 3', bn: '' },
		on: true,
		takenAt: null,
		usedAt: { online: false, locationIds: ['loc_g'] },
		provider: null,
		merchantId: null,
		terminalId: null,
		upiId: null,
		charges: null,
		firstBank: null,
		...over,
	});
	const by = (id: string) => rows.find((r) => r.id === id) ?? null;

	it('takes a machine inside a provider that has a bank', () => {
		expect(methodWriteRefusal(rows, write({}), null)).toBeNull();
	});

	it('refuses in words what F2 rules out', () => {
		expect(methodWriteRefusal(rows, write({ parentId: 'gone' }), null)).toBe('payment_method_parent_unknown');
		expect(
			methodWriteRefusal(
				rows,
				write({ parentId: null, kind: 'gateway', takenAt: TAKEN, name: { en: 'G', bn: 'G' } }),
				null,
			),
		).toBe('payment_method_gateway_elsewhere');
		expect(
			methodWriteRefusal(
				rows,
				write({ parentId: null, kind: 'card', takenAt: TAKEN, name: { en: 'G', bn: 'G' } }),
				row({ id: 'g', kind: 'gateway', gateway: 'paypal' }),
			),
		).toBe('payment_method_gateway_elsewhere');
		expect(methodWriteRefusal(rows, write({ kind: 'upi' }), null)).toBe('payment_method_kind_mismatch');
		expect(methodWriteRefusal(rows, write({ parentId: 'cash', kind: 'cash' }), null)).toBe(
			'payment_method_holds_no_rows',
		);
		expect(methodWriteRefusal(rows, write({ parentId: 'plutus1' }), by('pine'))).toBe(
			'payment_method_inside_itself',
		);
		const deep = [row({ id: 'l0', kind: 'card', takenAt: TAKEN, paysInto: hdfc })];
		for (let i = 1; i < 6; i++) deep.push(row({ id: `l${i}`, kind: 'card', parentId: `l${i - 1}` }));
		expect(methodWriteRefusal(deep, write({ parentId: 'l5' }), null)).toBe('payment_method_too_deep');
		expect(
			methodWriteRefusal(
				rows,
				write({ parentId: null, takenAt: TAKEN, name: { en: 'Meal card', bn: '' } }),
				null,
			),
		).toBe('payment_method_needs_bengali');
		expect(
			methodWriteRefusal(rows, write({ parentId: null, name: { en: 'Meal card', bn: 'মিল কার্ড' } }), null),
		).toBe('payment_method_needs_taken_at');
		expect(
			methodWriteRefusal(rows, write({ parentId: 'upi', kind: 'upi' }), {
				...row({ id: 'gpay', kind: 'card', parentId: 'upi' }),
				used: true,
			}),
		).toBe('payment_method_kind_fixed');
		// One the shop came with keeps its kind before its first payment too; a method somebody added may change it.
		const method = row({ id: 'pm_cash', kind: 'cash', takenAt: TAKEN });
		const asOther = write({
			parentId: null,
			kind: 'bankTransfer',
			takenAt: TAKEN,
			name: { en: 'Cash', bn: 'ক্যাশ' },
		});
		expect(methodWriteRefusal(rows, asOther, { ...method, systemKey: 'cash' })).toBe(
			'payment_method_kind_built_in',
		);
		expect(methodWriteRefusal(rows, asOther, method)).toBeNull();
		expect(methodWriteRefusal(rows, { ...asOther, kind: 'cash' }, { ...method, systemKey: 'cash' })).toBeNull();
		expect(
			methodWriteRefusal(
				[...rows, row({ id: 'card2', kind: 'card', takenAt: TAKEN, paysInto: hdfc })],
				write({ parentId: 'card2' }),
				by('card'),
			),
		).toBe('payment_method_stays_a_method');
		expect(methodWriteRefusal(rows, write({ parentId: 'card' }), null)).toBe('payment_method_needs_bank');
	});

	it('lets a row without a bank be added switched off, or switched on with its own bank', () => {
		expect(
			methodWriteRefusal(
				rows,
				write({ parentId: null, kind: 'upi', takenAt: TAKEN, name: { en: 'Paytm', bn: 'Paytm' } }),
				null,
			),
		).toBe('payment_method_needs_bank');
		expect(methodWriteRefusal(rows, write({ parentId: 'card', on: false }), null)).toBeNull();
		expect(methodWriteRefusal(rows, write({ parentId: 'card', firstBank: hdfc[0] ?? null }), null)).toBeNull();
		expect(methodWriteRefusal(rows, write({ parentId: 'card' }), by('plutus2'))).toBeNull();
		expect(methodWriteRefusal(rows, write({ parentId: 'card', firstBank: hdfc[0] ?? null }), by('mswipe'))).toBe(
			'payment_method_needs_bank',
		);
		expect(
			methodWriteRefusal(
				rows,
				write({ parentId: null, kind: 'cash', takenAt: TAKEN, name: { en: 'Cash', bn: 'ক্যাশ' } }),
				by('cash'),
			),
		).toBeNull();
	});
});

describe('payment methods by location (brief 26 revision 11)', () => {
	const write = (over: Partial<PaymentMethodWrite>): PaymentMethodWrite => ({
		parentId: 'pine',
		kind: 'card',
		name: { en: 'Plutus 3', bn: '' },
		on: true,
		takenAt: null,
		usedAt: { online: false, locationIds: ['loc_g'] },
		provider: null,
		merchantId: null,
		terminalId: null,
		upiId: null,
		charges: null,
		firstBank: null,
		...over,
	});

	it('L1, Q-a: a row inside a method names its places, inside the level above’s; a machine is at one store', () => {
		expect(placeRefusal(rows, write({ usedAt: null }))).toBe('payment_method_place_needed');
		expect(placeRefusal(rows, write({ usedAt: { online: false, locationIds: [] } }))).toBe(
			'payment_method_place_needed',
		);
		expect(placeRefusal(rows, write({ terminalId: '8814' }))).toBeNull();
		expect(
			placeRefusal(
				rows,
				write({ terminalId: '8814', usedAt: { online: false, locationIds: ['loc_g', 'loc_b'] } }),
			),
		).toBe('payment_method_machine_one_store');
		expect(
			placeRefusal(rows, write({ terminalId: '8814', usedAt: { online: true, locationIds: ['loc_g'] } })),
		).toBe('payment_method_machine_one_store');
		expect(
			placeRefusal(rows, write({ parentId: 'plutus1', usedAt: { online: false, locationIds: ['loc_b'] } })),
		).toBe('payment_method_place_outside');
		expect(
			placeRefusal(rows, write({ parentId: 'plutus1', usedAt: { online: true, locationIds: ['loc_g'] } })),
		).toBe('payment_method_place_outside');
		expect(placeRefusal(rows, write({ parentId: 'plutus1' }))).toBeNull();
		expect(placeRefusal(rows, write({ isDefault: true, usedAt: { online: true, locationIds: [] } }))).toBe(
			'payment_method_default_needs_store',
		);
		expect(placeRefusal(rows, write({ isDefault: true }))).toBeNull();
		// A method itself has no level above: any place is inside "everywhere".
		expect(
			placeRefusal(rows, write({ parentId: null, usedAt: { online: true, locationIds: ['loc_x'] } })),
		).toBeNull();
		// Through methodWriteRefusal: only rows inside a method are checked.
		expect(methodWriteRefusal(rows, write({ usedAt: null }), null)).toBe('payment_method_place_needed');
	});

	it('Q-d: one default per method per store, the others cleared there', () => {
		const withDefaults = rows.map((r) => (r.id === 'plutus2' ? { ...r, defaultAt: ['loc_b', 'loc_x'] } : r));
		expect(defaultsAfter(withDefaults, 'mswipe', true, ['loc_b'])).toEqual({
			own: ['loc_b'],
			cleared: [{ id: 'plutus2', defaultAt: ['loc_x'] }],
		});
		expect(defaultsAfter(withDefaults, 'mswipe', false, ['loc_b'])).toEqual({ own: [], cleared: [] });
		expect(defaultsAfter(withDefaults, 'nothing', true, ['loc_b'])).toEqual({ own: ['loc_b'], cleared: [] });
	});

	it('Q-e: a used row moving keeps its old place up to the day it moves; a new place on an unused row just applies', () => {
		const at = (locationIds: string[]) => ({ online: false, locationIds });
		const used = { usedAt: at(['loc_g']), used: true };
		expect(placeMove(used, at(['loc_g']), undefined)).toBeNull();
		expect(placeMove({ ...used, used: false }, at(['loc_l']), undefined)).toBeNull();
		expect(placeMove(used, at(['loc_l']), undefined)).toBe('payment_method_move_day_needed');
		expect(placeMove(used, at(['loc_l']), '2026-12-15')).toEqual({
			placesBefore: [{ usedAt: at(['loc_g']), until: '2026-12-15' }],
		});
		const moved = { ...used, placesBefore: [{ usedAt: at(['loc_x']), until: '2026-06-01' }] };
		expect(placeMove(moved, at(['loc_l']), '2026-12-15')).toEqual({
			placesBefore: [
				{ usedAt: at(['loc_x']), until: '2026-06-01' },
				{ usedAt: at(['loc_g']), until: '2026-12-15' },
			],
		});
		const row1 = row({
			id: 'p1',
			parentId: 'pine',
			kind: 'card',
			usedAt: at(['loc_l']),
			placesBefore: [{ usedAt: at(['loc_g']), until: '2026-12-15' }],
		});
		expect(ownPlaceOn(row1, '2026-12-14')).toEqual(at(['loc_g']));
		expect(ownPlaceOn(row1, '2026-12-15')).toEqual(at(['loc_l']));
		expect(ownPlaceOn(row1)).toEqual(at(['loc_l']));
		expect(usedAtOf([...rows, row1], 'p1', '2026-12-01')).toEqual(at(['loc_g']));
	});

	it('Q-f: a row whose stores are all switched off or closed is off, and leaves Setup to finish', () => {
		const open = new Set(['loc_g']);
		expect(rowOff(rows, 'plutus2', open)).toBe('location_off');
		expect(rowOff(rows, 'plutus1', open)).toBeNull();
		expect(rowOff(rows, 'invoice_upi', open)).toBeNull();
		expect(rowOff(rows, 'pine', open)).toBeNull();
		expect(rowsNeedingBank(rows, open).map((r) => r.id)).toEqual([]);
		expect(rowsNeedingBank(rows, new Set(['loc_b'])).map((r) => r.id)).toEqual(['mswipe']);
		const offered = paymentChoices(rows, banks, 'counter', 'loc_b', place, { activeLocationIds: open });
		expect(offered.find((m) => m.id === 'card')?.instruments).toEqual([]);
	});

	it('K5, Q-e: lists mark the store’s default and read a moved row’s place on the day', () => {
		const set = rows.map((r) =>
			r.id === 'mswipe'
				? {
						...r,
						defaultAt: ['loc_b'],
						paysInto: hdfc,
						placesBefore: [{ usedAt: { online: false, locationIds: ['loc_g'] }, until: '2026-12-01' }],
					}
				: r,
		);
		const today = paymentChoices(set, banks, 'counter', 'loc_b', place, { day: '2026-12-05' });
		expect(today.find((m) => m.id === 'card')?.instruments.find((i) => i.id === 'mswipe')).toMatchObject({
			isDefault: true,
			off: null,
		});
		expect(
			today.find((m) => m.id === 'card')?.instruments.find((i) => i.id === 'plutus2')?.isDefault,
		).toBeUndefined();
		const before = paymentChoices(set, banks, 'counter', 'loc_b', place, { day: '2026-11-20' });
		expect(before.find((m) => m.id === 'card')?.instruments.map((i) => i.id)).toEqual(['plutus2']);
		const notAtAStore = paymentChoices(set, banks, 'recordPayment', undefined, place);
		expect(notAtAStore.find((m) => m.id === 'card')?.instruments).toEqual([]);
	});
});
