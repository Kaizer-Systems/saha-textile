import { describe, expect, it } from 'vitest';

import {
	bankInUse,
	banksAt,
	bankTransferPosting,
	booksLocation,
	locationInUse,
	locationsNeedingBank,
	rulesInUse,
	rulesInUseCode,
	setupItems,
	shiftsInUse,
	type RulesUseFacts,
	type SetupFacts,
} from '../src';

/** Brief 26 B6–B8: bank accounts linked to locations, the setup still to finish, and what may not be switched off. */

const account = (id: string, locationIds: string[], active = true) => ({
	id,
	ledgerId: `led_${id}`,
	active,
	locationIds,
});

describe('bank accounts and locations (B6, B7)', () => {
	it('offers a location only its own active accounts, and books an account where it is used first', () => {
		const accounts = [account('hdfc', ['gar', 'bar']), account('sbi', ['gar'], false), account('axis', [])];
		expect(banksAt(accounts, 'gar').map((a) => a.id)).toEqual(['hdfc']);
		expect(banksAt(accounts, 'lake')).toEqual([]);
		expect(booksLocation({ locationId: 'bar', locationIds: ['gar', 'bar'] })).toBe('bar');
		expect(booksLocation({ locationId: 'old', locationIds: ['gar'] })).toBe('gar');
		expect(booksLocation({ locationId: null, locationIds: ['gar'] })).toBe('gar');
		expect(booksLocation({ locationId: 'old', locationIds: [] })).toBe('old');
		expect(booksLocation({ locationId: null, locationIds: [] })).toBeNull();
	});

	it('names why an account stays on, and posts a transfer as one contra', () => {
		expect(bankInUse({ locations: 2, lands: 1, claims: 3 })).toEqual([
			'linked_to_locations',
			'money_lands_here',
			'claims_pay_from_it',
		]);
		expect(bankInUse({ locations: 0, lands: 0, claims: 0 })).toEqual([]);
		expect(bankTransferPosting(20_000_000, 'led_hdfc', 'led_sbi')).toEqual([
			{ ledger: { id: 'led_sbi' }, debitPaise: 20_000_000 },
			{ ledger: { id: 'led_hdfc' }, creditPaise: 20_000_000 },
		]);
	});

	it('finds the stores and cash locations with no bank account linked', () => {
		const locations = [
			{ id: 'gar', active: true, store: true },
			{ id: 'lake', active: true, store: true },
			{ id: 'bar', active: true, store: false },
			{ id: 'off', active: true, store: false },
			{ id: 'old', active: false, store: true },
		];
		const boxes = [
			{ active: true, locationId: 'bar' },
			{ active: false, locationId: 'off' },
		];
		expect([
			...locationsNeedingBank(locations, [account('hdfc', ['gar']), account('x', ['lake'], false)], boxes),
		]).toEqual(['lake', 'bar']);
	});
});

describe('a location switched off (B8)', () => {
	it('lists everything still open or held there, with counts', () => {
		expect(locationInUse({ openSheets: 1, stockUnits: 12, staff: 0, openTransfers: 2, openOrders: 0 })).toEqual([
			{ reason: 'open_cash_sheet', count: 1 },
			{ reason: 'stock_held', count: 12 },
			{ reason: 'open_transfers', count: 2 },
		]);
		expect(locationInUse({ openSheets: 0, stockUnits: 0, staff: 3, openTransfers: 0, openOrders: 4 })).toEqual([
			{ reason: 'staff_there', count: 3 },
			{ reason: 'open_orders', count: 4 },
		]);
	});
});

describe('the setup still to finish (B7, B8)', () => {
	const facts = (over: Partial<SetupFacts> = {}): SetupFacts => ({
		locations: [],
		people: [],
		ruleStates: ['19'],
		gateway: { inr: true, inrName: 'CCAvenue', paypal: true, inrBank: true, paypalBank: true },
		messages: true,
		pfMissing: 0,
		esiMissing: 0,
		...over,
	});

	it('is nothing when everything is set up', () => {
		expect(setupItems(facts())).toEqual([]);
	});

	it('names each missing step, a row each, with what the row opens', () => {
		const items = setupItems(
			facts({
				locations: [
					{
						id: 'lake',
						name: 'Lake Mall',
						active: true,
						store: true,
						gstRegistrationId: null,
						needsBank: true,
					},
					{
						id: 'gar',
						name: 'Gariahat',
						active: true,
						store: true,
						gstRegistrationId: 'reg',
						needsBank: false,
					},
					{ id: 'old', name: 'Old', active: false, store: true, gstRegistrationId: null, needsBank: true },
				],
				people: [{ stateCode: '21' }, { stateCode: '19' }, { stateCode: '21' }, { stateCode: '10' }],
				gateway: { inr: false, inrName: 'CCAvenue', paypal: false, inrBank: false, paypalBank: false },
				messages: false,
				pfMissing: 2,
				esiMissing: 1,
				paymentMethodsNeedingBank: [{ id: 'pm_mswipe', name: 'Mswipe' }],
			}),
		);
		expect(items.map((i) => [i.check, i.key, i.params, i.recordId])).toEqual([
			['location_no_bank', 'lake', { name: 'Lake Mall' }, 'lake'],
			['store_no_gst', 'lake', { name: 'Lake Mall' }, 'lake'],
			['state_no_payroll_rules', '10', { state: '10', count: 1 }, null],
			['state_no_payroll_rules', '21', { state: '21', count: 2 }, null],
			['gateway_keys_missing', 'inr', { gateway: 'CCAvenue' }, null],
			['paypal_keys_missing', 'paypal', {}, null],
			['payment_method_bank_missing', 'pm_mswipe', { name: 'Mswipe' }, 'pm_mswipe'],
			['messages_not_set_up', 'msg91', {}, null],
			['pf_numbers_missing', 'uan', { count: 2 }, null],
			['esi_numbers_missing', 'esi', { count: 1 }, null],
		]);
	});

	it('asks for the bank a gateway pays into once its keys are set (brief 26 revision 8, E2)', () => {
		const rows = (gateway: Partial<Parameters<typeof setupItems>[0]['gateway']>) =>
			setupItems(
				facts({
					gateway: {
						inr: true,
						inrName: 'CCAvenue',
						paypal: true,
						inrBank: true,
						paypalBank: true,
						...gateway,
					},
				}),
			)
				.filter((i) => i.check === 'gateway_bank_missing')
				.map((i) => [i.key, i.params]);
		expect(rows({ inrBank: false, paypalBank: false })).toEqual([
			['inr', { gateway: 'CCAvenue' }],
			['paypal', { gateway: 'PayPal' }],
		]);
		expect(rows({ inr: false, inrBank: false, paypal: false, paypalBank: false })).toEqual([]);
		expect(rows({})).toEqual([]);
	});

	it('names the saved order settings that cannot be read in one step, gone once each reads', () => {
		expect(setupItems(facts({ orderSettingsUnreadable: ['paymentLinkDays', 'openOrders'] }))).toEqual([
			{
				check: 'order_settings_unreadable',
				key: 'orders',
				params: { settings: 'paymentLinkDays, openOrders' },
				recordId: null,
			},
		]);
		expect(setupItems(facts({ orderSettingsUnreadable: [] }))).toEqual([]);
	});
});

describe('leave types, penalty sets and shifts still in use (B8)', () => {
	const leave = (key: string, active = true) => ({
		key,
		name: key,
		paid: 'full' as const,
		active,
		rules: [] as never[],
	});
	const takes = (name: string, leaveKey: string, active = true) => ({
		key: name.slice(0, 3),
		name,
		active,
		counts: { events: ['late' as const], minutes: 0 },
		when: [],
		steps: [
			{ count: 3, window: { kind: 'month' as const }, action: { kind: 'warning' as const } },
			{
				count: 5,
				window: { kind: 'month' as const },
				action: { kind: 'leave' as const, leaveKey, days: 0.5, thenWithoutPay: true },
			},
		],
		restart: true,
	});
	const state = (
		stateCode: string,
		leaveTypes: ReturnType<typeof leave>[],
		sets: string[] = [],
		rules = [] as never[],
	) =>
		({
			stateCode,
			leaveTypes,
			penaltySets: sets.map((key) => ({ key, name: key, isDefault: false, rules })),
		}) as never;
	const facts: RulesUseFacts = {
		people: [
			{ name: 'Amit', stateCode: '19', penaltySet: 'S1', openingKeys: ['CL'] },
			{ name: 'Rina', stateCode: '19', penaltySet: 'S1', openingKeys: [] },
			{ name: 'Odia', stateCode: '21', penaltySet: 'S1', openingKeys: ['CL'] },
		],
		compOff: [
			{ stateCode: '19', leaveKey: 'CO' },
			{ stateCode: '21', leaveKey: 'CL' },
		],
	};

	it('refuses switching off a leave type a penalty rule, an extra day or opening leave still uses', () => {
		const before = [state('19', [leave('CL'), leave('CO'), leave('EL'), leave('SL', false)])];
		const after = [
			state('19', [leave('CL', false), leave('CO', false), leave('SL', false)], ['S1'], [
				takes('Late arrivals', 'CL'),
				takes('Old rule', 'CL', false),
				takes('Early leaving', 'EL'),
			] as never),
		];
		const uses = rulesInUse(before, after, facts);
		expect(uses).toEqual([
			{
				kind: 'leave_type',
				stateCode: '19',
				key: 'CL',
				penaltyRules: ['Late arrivals'],
				extraDays: 0,
				opening: 1,
			},
			{ kind: 'leave_type', stateCode: '19', key: 'CO', penaltyRules: [], extraDays: 1, opening: 0 },
			// EL left out of the new version while its own "Early leaving" still takes it.
			{
				kind: 'leave_type',
				stateCode: '19',
				key: 'EL',
				penaltyRules: ['Early leaving'],
				extraDays: 0,
				opening: 0,
			},
		]);
		expect(rulesInUseCode(uses[0] as never)).toBe('leave_type_in_use:CL:Late arrivals|0|1');
		// Nothing uses EL in the new version's own rules once its rule is gone: switching it off alone is allowed.
		expect(rulesInUse([state('19', [leave('EL')])], [state('19', [leave('EL', false)])], facts)).toEqual([]);
	});

	it('refuses dropping a penalty set people still have, and a State dropped altogether', () => {
		const before = [state('19', [leave('CL')], ['S1', 'S2'])];
		expect(rulesInUse(before, [state('19', [leave('CL')], ['S2'])], facts)).toEqual([
			{ kind: 'penalty_set', stateCode: '19', key: 'S1', people: ['Amit', 'Rina'] },
		]);
		const dropped = rulesInUse(before, [], facts);
		expect(dropped.map((u) => [u.kind, u.key])).toEqual([
			['leave_type', 'CL'],
			['penalty_set', 'S1'],
		]);
		expect(rulesInUseCode(dropped[1] as never)).toBe('penalty_set_in_use:S1:Amit;Rina');
		// A version saved before leave types or sets existed has nothing to drop.
		expect(rulesInUse([{ stateCode: '19' } as never], [{ stateCode: '19' } as never], facts)).toEqual([]);
	});

	it('names who still works a shift the location form removed', () => {
		const shifts = [
			{ key: 'S1', name: 'Morning' },
			{ key: 'S2', name: 'Evening' },
			{ key: 'S3', name: 'Night' },
		];
		const people = [
			{ name: 'Amit', shiftKey: 'S2' },
			{ name: 'Rina', shiftKey: null },
		];
		expect(shiftsInUse(shifts, [{ key: 'S1' }], people)).toEqual([{ name: 'Evening', people: ['Amit'] }]);
		expect(shiftsInUse(shifts, shifts, people)).toEqual([]);
	});
});

describe('what was added to the setup list in December 2026', () => {
	const facts = (over: Partial<SetupFacts>): SetupFacts => ({
		locations: [],
		people: [],
		ruleStates: ['19'],
		gateway: { inr: true, inrName: 'CCAvenue', paypal: true, inrBank: true, paypalBank: true },
		messages: true,
		pfMissing: 0,
		esiMissing: 0,
		...over,
	});
	const missing = (over: Partial<SetupFacts>) => setupItems(facts(over)).map((i) => [i.check, i.key]);

	it('names a channel whose messages have no approved template', () => {
		const items = setupItems(
			facts({ messagesNotReady: [{ channel: 'sms', messages: ['order_confirmed'] }] as never }),
		);
		expect(items).toMatchObject([{ check: 'message_templates_missing', key: 'sms' }]);
	});

	it('names opening numbers nobody confirmed, and a books start not set or not confirmed', () => {
		expect(missing({ openingNumbersConfirmed: false })).toEqual([['opening_numbers_not_confirmed', 'numbering']]);
		expect(missing({ openingNumbersConfirmed: true })).toEqual([]);
		expect(missing({ booksStart: { on: null, confirmed: false } })).toEqual([['books_start_not_set', 'company']]);
		expect(setupItems(facts({ booksStart: { on: '2026-04-01', confirmed: false } }))).toMatchObject([
			{ check: 'books_start_not_confirmed', params: { day: '2026-04-01' } },
		]);
		expect(missing({ booksStart: { on: '2026-04-01', confirmed: true } })).toEqual([]);
	});

	it('names the year just ended while nobody confirmed its turnover, and keeps its row until then', () => {
		expect(setupItems(facts({ turnoverToConfirm: '2025-26' }))).toEqual([
			{ check: 'turnover_not_confirmed', key: '2025-26', params: { year: '2025-26' }, recordId: null },
		]);
	});

	it('names the people a new PF wage ceiling puts in PF, and in its pension scheme, one row for each', () => {
		const pfCeiling = {
			from: '2026-09-17',
			capPaise: 25_000_00,
			pf: ['Asha Das', 'Rafiq Ali'],
			pension: ['Dipa Sen'],
		};
		expect(setupItems(facts({ pfCeiling }))).toEqual([
			{
				check: 'pf_must_join',
				key: '2026-09-17',
				params: { day: '2026-09-17', cap: 25_000, count: 2, names: 'Asha Das, Rafiq Ali' },
				recordId: null,
			},
			{
				check: 'pf_pension_must_join',
				key: '2026-09-17',
				params: { day: '2026-09-17', cap: 25_000, count: 1, names: 'Dipa Sen' },
				recordId: null,
			},
		]);
		expect(missing({ pfCeiling: { ...pfCeiling, pf: [], pension: [] } })).toEqual([]);
	});

	it('names staff whose pay before the first run is missing, and tax invoices off for a GST-registered company', () => {
		expect(missing({ openingPayMissing: { count: 2 } as never })).toEqual([['opening_pay_missing', 'payroll']]);
		expect(missing({ openingPayMissing: { count: 0 } as never })).toEqual([]);
		expect(missing({ taxInvoices: { registered: true, on: false } })).toEqual([['tax_invoices_off', 'features']]);
		expect(missing({ taxInvoices: { registered: true, on: true } })).toEqual([]);
		expect(missing({ taxInvoices: { registered: false, on: false } })).toEqual([]);
	});
});
