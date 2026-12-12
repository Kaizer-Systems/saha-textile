import { describe, expect, it } from 'vitest';

import {
	BUILT_IN_RULES,
	type Candidate,
	normalText,
	partyWords,
	ruleEntryRows,
	ruleProblem,
	suggestMatch,
} from '../src/bank/reconcile-rules';

/** Matching statement lines to the books (accounts brief BA7, BA10). */

const line = (over: Record<string, unknown> = {}) => ({
	date: '2026-11-26',
	description: 'UPI/409912345678/SHREYA G',
	reference: '',
	inPaise: 150_000,
	outPaise: 0,
	rejectedKeys: [] as string[],
	...over,
});
const entry = (over: Partial<Candidate> = {}): Candidate => ({
	voucherId: 'jv_1',
	date: '2026-11-26',
	inPaise: 150_000,
	outPaise: 0,
	text: 'Payment received on order ST-2611-482190',
	references: [],
	...over,
});
const rules = BUILT_IN_RULES;

describe('a line’s suggested match', () => {
	it('matches a gateway payout or a UPI reference the books hold, sure when only one entry holds it', () => {
		const payout = entry({ voucherId: 'ct_1', references: [{ kind: 'payout', value: 'CCAV98240' }] });
		expect(
			suggestMatch(line({ description: 'NEFT CR CCAVENUE 251126', reference: 'CCAV98240' }), [payout], rules),
		).toEqual({
			kind: 'entries',
			voucherIds: ['ct_1'],
			why: 'gateway_ref',
			sure: true,
			ruleId: 'rule_gateway_ref',
		});
		const upi = entry({ references: [{ kind: 'upi', value: '409912345678' }] });
		expect(suggestMatch(line(), [upi], rules)).toMatchObject({ voucherIds: ['jv_1'], why: 'upi_ref', sure: true });
		const twice = [upi, { ...upi, voucherId: 'jv_2' }];
		expect(suggestMatch(line(), twice, rules)).toMatchObject({ voucherIds: ['jv_1'], sure: false });
		// Short references are too common to trust; another amount or a line taken elsewhere isn't offered.
		expect(suggestMatch(line(), [entry({ references: [{ kind: 'upi', value: '40991' }] })], rules)).toBeNull();
		expect(suggestMatch(line(), [{ ...upi, inPaise: 100 }], rules)).toBeNull();
		expect(suggestMatch(line(), [upi], rules, new Set(['jv_1']))).toBeNull();
		expect(suggestMatch(line({ rejectedKeys: ['jv_1'] }), [upi], rules)).toBeNull();
	});

	it('suggests an entry of the same amount within three days with the party’s name, nearest first', () => {
		const nila = entry({ voucherId: 'rc_1', date: '2026-11-25', text: 'Receipt RC/26-27/000009 · Boutique Nila' });
		const far = { ...nila, voucherId: 'rc_2', date: '2026-11-20' };
		const near = { ...nila, voucherId: 'rc_3', date: '2026-11-27' };
		const nilaLine = line({ description: 'NEFT CR BOUTIQUE NILA', date: '2026-11-28', inPaise: 150_000 });
		expect(suggestMatch(nilaLine, [nila, far], rules)).toMatchObject({
			voucherIds: ['rc_1'],
			why: 'amount_party',
			sure: true,
		});
		expect(suggestMatch(nilaLine, [nila, near], rules)).toMatchObject({ voucherIds: ['rc_3'], sure: false });
		expect(suggestMatch(nilaLine, [entry({ text: 'Payment received on order ST-1' })], rules)).toBeNull();
		const paid = entry({
			voucherId: 'pv_1',
			inPaise: 0,
			outPaise: 1_200_000,
			text: 'Payment to Nadia Weavers for PE/1',
		});
		expect(
			suggestMatch(
				line({ description: 'NEFT DR NADIA WEAVERS', inPaise: 0, outPaise: 1_200_000 }),
				[paid],
				rules,
			),
		).toMatchObject({ voucherIds: ['pv_1'] });
	});

	it('makes bank charges on money out and interest on money in from the words, and leaves the rest', () => {
		const sms = line({ description: 'SMS ALERT CHG', inPaise: 0, outPaise: 5_900 });
		// The app's rule has no rate of its own (owner lock): the API reads RS-HSN-RATES on the line's day.
		expect(suggestMatch(sms, [], rules)).toEqual({
			kind: 'new',
			entry: 'bank_charge',
			gstPercent: null,
			why: 'rule:SMS ALERT',
			ruleId: 'rule_bank_charges',
		});
		expect(suggestMatch(line({ description: 'INT CR FD 0042', inPaise: 41_200 }), [], rules)).toMatchObject({
			entry: 'interest',
			why: 'rule:INT CR',
		});
		// Charges words on money in, or interest words on money out, make nothing.
		expect(suggestMatch(line({ description: 'CHG REVERSAL' }), [], rules)).toBeNull();
		expect(suggestMatch(line({ description: 'INT CR', inPaise: 0, outPaise: 100 }), [], rules)).toBeNull();
		const leave = {
			...BUILT_IN_RULES[3]!,
			id: 'rule_mine',
			order: 9,
			builtIn: false,
			words: ['CASH DEP'],
			then: 'leave' as const,
		};
		const upiRule = { ...BUILT_IN_RULES[1]!, then: 'suggest' as const };
		expect(suggestMatch(line({ description: 'CASH DEP GARIAHAT' }), [], [leave, ...rules])).toBeNull();
		const sure = entry({ references: [{ kind: 'upi', value: '409912345678' }] });
		expect(suggestMatch(line(), [sure], [upiRule])).toMatchObject({ sure: false });
		const off = rules.map((rule) => ({ ...rule, on: false }));
		expect(suggestMatch(sms, [], off)).toBeNull();
		expect(
			suggestMatch(
				line({ description: 'SMS ALERT', rejectedKeys: ['rule_bank_charges'], inPaise: 0, outPaise: 59 }),
				[],
				rules,
			),
		).toBeNull();
		const words = { ...BUILT_IN_RULES[4]!, then: 'match' as const };
		expect(suggestMatch(line({ description: 'INT CR' }), [], [words])).toBeNull();
	});
});

describe('entries made by a rule, and rules as written', () => {
	it('takes the GST out of bank charges, splits it in two, and books interest received', () => {
		expect(ruleEntryRows('bank_charge', 5_900, 18)).toEqual([
			{ ledger: { role: 'bank_charges' }, debitPaise: 5_000 },
			{ ledger: { role: 'input_cgst' }, debitPaise: 450 },
			{ ledger: { role: 'input_sgst' }, debitPaise: 450 },
		]);
		expect(ruleEntryRows('bank_charge', 2_501, null)).toEqual([
			{ ledger: { role: 'bank_charges' }, debitPaise: 2_501 },
		]);
		expect(ruleEntryRows('bank_charge', 101, 18)).toEqual([
			{ ledger: { role: 'bank_charges' }, debitPaise: 86 },
			{ ledger: { role: 'input_cgst' }, debitPaise: 7 },
			{ ledger: { role: 'input_sgst' }, debitPaise: 8 },
		]);
		expect(ruleEntryRows('interest', 41_200, null)).toEqual([
			{ ledger: { role: 'interest_received' }, creditPaise: 41_200 },
		]);
	});

	it('names the words in a line and an entry, and checks a rule before it is saved', () => {
		expect(normalText(' upi/4099 shreya-g ')).toBe('UPI 4099 SHREYA G');
		expect(partyWords('Payment to Nadia Weavers for PE/26-27/0001')).toEqual(['NADIA', 'WEAVERS']);
		expect(ruleProblem({ when: 'words', then: 'bank_charge', words: [], gstPercent: 18 })).toBe(
			'match_rule_needs_words',
		);
		expect(ruleProblem({ when: 'words', then: 'match', words: ['X'], gstPercent: null })).toBe(
			'match_rule_then_wrong',
		);
		expect(ruleProblem({ when: 'words', then: 'leave', words: ['X'], gstPercent: null })).toBeNull();
		expect(ruleProblem({ when: 'upi_ref', then: 'interest', words: [], gstPercent: null })).toBe(
			'match_rule_then_wrong',
		);
		expect(ruleProblem({ when: 'amount_party', then: 'suggest', words: [], gstPercent: null })).toBeNull();
	});
});

describe('counter UPI money waiting in UPI and card clearing (brief 26 B13)', () => {
	const counter = entry({
		voucherId: 'jv_counter',
		inPaise: 1_506_000,
		text: 'RV/1 Payment received on order 101',
		references: [{ kind: 'upi', value: 'UPI 602914' }],
		clearing: true,
	});
	const upiLine = line({ description: 'UPI SETTLEMENT UPI 602914', inPaise: 1_506_000, outPaise: 0 });

	it('suggests moving it to the bank when the bank line carries its UPI reference', () => {
		expect(suggestMatch(upiLine, [counter], rules)).toEqual({
			kind: 'new',
			entry: 'upi_settlement',
			gstPercent: null,
			why: 'upi_ref',
			ruleId: 'rule_upi_ref',
			settles: 'jv_counter',
		});
	});

	it('prefers an entry already on the account with the same reference', () => {
		const onAccount = { ...counter, voucherId: 'jv_bank', clearing: false };
		expect(suggestMatch(upiLine, [counter, onAccount], rules)).toMatchObject({
			kind: 'entries',
			voucherIds: ['jv_bank'],
		});
	});

	it('is never offered by amount and party alone', () => {
		const named = line({ description: 'NEFT SHREYA GHOSH', inPaise: 1_506_000, outPaise: 0 });
		const party = { ...counter, references: [], text: 'RV/1 Shreya Ghosh' };
		expect(suggestMatch(named, [party], rules)).toBeNull();
		expect(suggestMatch(named, [{ ...party, clearing: false }], rules)).toMatchObject({ why: 'amount_party' });
	});

	it('posts the money out of the clearing', () => {
		expect(ruleEntryRows('upi_settlement', 1_506_000, null)).toEqual([
			{ ledger: { role: 'upi_card_clearing' }, creditPaise: 1_506_000 },
		]);
	});
});

describe('money paid to a payment gateway (brief 26 revision 8, E5)', () => {
	const topUp = {
		id: 'rule_paypal',
		order: 9,
		builtIn: false,
		when: 'words' as const,
		words: ['PAYPAL'],
		onlyIn: false,
		then: 'gateway_topup' as const,
		gstPercent: null,
		gateway: 'paypal' as const,
		on: true,
	};
	const out = line({ description: 'PAYPAL INDIA AUTODEBIT 4471', inPaise: 0, outPaise: 105_000 });

	it('suggests money paid to the named gateway on a line going out, never on money coming in', () => {
		expect(suggestMatch(out, [], [topUp])).toEqual({
			kind: 'new',
			entry: 'gateway_topup',
			gstPercent: null,
			why: 'rule:PAYPAL',
			ruleId: 'rule_paypal',
			gateway: 'paypal',
		});
		expect(suggestMatch(line({ description: 'PAYPAL REFUND' }), [], [topUp])).toBeNull();
		expect(suggestMatch(out, [], [{ ...topUp, gateway: null }])).toBeNull();
	});

	it('fills the gateway’s own clearing, or the shared one, with the whole amount', () => {
		expect(ruleEntryRows('gateway_topup', 105_000, null, { id: 'led_paypal' })).toEqual([
			{ ledger: { id: 'led_paypal' }, debitPaise: 105_000 },
		]);
		expect(ruleEntryRows('gateway_topup', 105_000, null)).toEqual([
			{ ledger: { role: 'gateway_clearing' }, debitPaise: 105_000 },
		]);
	});

	it('needs the gateway named', () => {
		const rule = { when: 'words' as const, then: 'gateway_topup' as const, words: ['PAYPAL'], gstPercent: null };
		expect(ruleProblem(rule)).toBe('match_rule_needs_gateway');
		expect(ruleProblem({ ...rule, gateway: 'paypal' })).toBeNull();
	});
});
