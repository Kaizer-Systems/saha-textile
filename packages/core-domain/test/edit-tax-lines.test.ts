import { describe, expect, it } from 'vitest';

import { BANK_CHARGE_SAC, ruleEntryRows, taxHalves, taxIncluded } from '../src/bank/reconcile-rules';
import {
	checkEditTax,
	editTaxLines,
	taxHeadOf,
	taxLinesMatch,
	taxRatedService,
	type EditTaxInput,
} from '../src/ledger/edit-tax-lines';

/**
 * B6-ED3 (owner, 22 Dec 2026): "Edit keeps the tax lines the entry already has and works them out again from its
 * charge line at that day's GST rate (no tax typed by hand)".
 */

const ledgers = [
	{ id: 'led_sms', systemKey: null, roles: [] },
	{ id: 'led_hdfc', systemKey: null, roles: [] },
	{ id: 'led_rent', systemKey: null, roles: [] },
	{ id: 'led_in_cgst', systemKey: 'input_cgst', roles: [] },
	{ id: 'led_in_sgst', systemKey: 'input_sgst', roles: [] },
	{ id: 'led_in_igst', systemKey: null, roles: ['input_igst'] },
	{ id: 'led_out_cgst', systemKey: 'output_cgst', roles: [] },
	{ id: 'led_out_sgst', systemKey: 'output_sgst', roles: [] },
	{ id: 'led_out_igst', systemKey: 'output_igst', roles: [] },
];
const dr = (ledgerId: string, paise: number, locationId = 'loc_salt_lake') => ({
	ledgerId,
	locationId,
	debitPaise: paise,
	creditPaise: 0,
});
const cr = (ledgerId: string, paise: number, locationId = 'loc_salt_lake') => ({
	ledgerId,
	locationId,
	debitPaise: 0,
	creditPaise: paise,
});
/** The bank's SMS alert fee as Reconcile drafted it: ₹5 taken, ₹4.24 + CGST ₹0.38 + SGST ₹0.38. */
const smsFee = [dr('led_sms', 424), dr('led_in_cgst', 38), dr('led_in_sgst', 38), cr('led_hdfc', 500)];
const input = (patch: Partial<EditTaxInput> = {}): EditTaxInput => ({
	previous: smsFee,
	lines: smsFee,
	ledgers,
	rated: true,
	ratePercent: 18,
	...patch,
});
const figures = (result: ReturnType<typeof editTaxLines>) =>
	result.plan?.lines.map((l) => [l.index, l.head, l.debitPaise, l.creditPaise, l.locationId]);

describe('the tax lines of an edit, worked out from the charge line (B6-ED3)', () => {
	it('names the GST head a ledger carries by its role, and nothing for any other ledger', () => {
		expect(taxHeadOf(ledgers[3])).toBe('cgst');
		expect(taxHeadOf(ledgers[5])).toBe('igst');
		expect(taxHeadOf(ledgers[7])).toBe('sgst');
		expect(taxHeadOf(ledgers[0])).toBeNull();
		expect(taxHeadOf({ systemKey: 'bank_charges', roles: [] })).toBeNull();
		expect(taxHeadOf(undefined)).toBeNull();
	});

	it('works the tax out only for an entry whose tax came from a rate: a bank line’s charge', () => {
		expect(taxRatedService({ type: 'bankLine', id: 'bl_1', number: null })).toBe(BANK_CHARGE_SAC);
		for (const type of ['settlement', 'pettyExpense', 'feeInvoice', 'bankTransfer'])
			expect(taxRatedService({ type, id: 'x_1', number: null })).toBeNull();
		expect(taxRatedService(null)).toBeNull();
	});

	it('leaves an entry with no tax lines alone, and refuses one whose tax came as a figure', () => {
		const rent = [dr('led_rent', 1_500_000), cr('led_hdfc', 1_500_000)];
		expect(editTaxLines(input({ previous: rent, lines: rent, rated: false }))).toEqual({
			plan: null,
			refusal: null,
		});
		expect(editTaxLines(input({ rated: false }))).toEqual({ plan: null, refusal: 'tax_not_worked_out' });
	});

	it('keeps the tax lines as posted while the charge and the rate stay as they were', () => {
		const same = editTaxLines(input());
		expect(same.refusal).toBeNull();
		expect(same.plan).toMatchObject({ charge: 0, ratePercent: 18 });
		expect(figures(same)).toEqual([
			[1, 'cgst', 38, 0, 'loc_salt_lake'],
			[2, 'sgst', 38, 0, 'loc_salt_lake'],
		]);
		expect(taxLinesMatch(smsFee, same.plan!)).toBe(true);
		// ₹10 taken: Reconcile made it ₹8.47 + ₹0.76 + ₹0.77, a paisa more than ₹8.47 × 18% (₹1.52): kept as posted.
		const ten = ruleEntryRows('bank_charge', 1000, 18).map((r) => r.debitPaise ?? 0);
		expect(ten).toEqual([847, 76, 77]);
		const posted = [dr('led_sms', 847), dr('led_in_cgst', 76), dr('led_in_sgst', 77), cr('led_hdfc', 1000)];
		expect(figures(editTaxLines(input({ previous: posted, lines: posted })))).toEqual([
			[1, 'cgst', 76, 0, 'loc_salt_lake'],
			[2, 'sgst', 77, 0, 'loc_salt_lake'],
		]);
	});

	it('works them out again when the charge changes: the charge times the rate, half up, CGST the lower half', () => {
		const edited = [
			dr('led_sms', 1000, 'loc_gariahat'),
			dr('led_in_cgst', 38),
			dr('led_in_sgst', 38),
			cr('led_hdfc', 1180),
		];
		// Each tax line goes where its charge is.
		expect(figures(editTaxLines(input({ lines: edited })))).toEqual([
			[1, 'cgst', 90, 0, 'loc_gariahat'],
			[2, 'sgst', 90, 0, 'loc_gariahat'],
		]);
		// ₹0.25 at 18% is 4.5 paise: half goes up, and the odd paisa to SGST.
		const small = [dr('led_sms', 25), dr('led_in_cgst', 38), dr('led_in_sgst', 38), cr('led_hdfc', 30)];
		expect(figures(editTaxLines(input({ lines: small })))).toEqual([
			[1, 'cgst', 2, 0, 'loc_salt_lake'],
			[2, 'sgst', 3, 0, 'loc_salt_lake'],
		]);
	});

	it('works them out again at the rate of the edit’s day when it differs, with the split the entry has', () => {
		expect(figures(editTaxLines(input({ ratePercent: 12 })))).toEqual([
			[1, 'cgst', 25, 0, 'loc_salt_lake'],
			[2, 'sgst', 26, 0, 'loc_salt_lake'],
		]);
		const igst = [dr('led_sms', 1000), dr('led_in_igst', 180), cr('led_hdfc', 1180)];
		const raised = [dr('led_sms', 2000), dr('led_in_igst', 180), cr('led_hdfc', 2360)];
		expect(figures(editTaxLines(input({ previous: igst, lines: raised })))).toEqual([
			[1, 'igst', 360, 0, 'loc_salt_lake'],
		]);
		// Output tax on the credit side ties to the one other credit line.
		const sale = [dr('led_hdfc', 1180), cr('led_rent', 1000), cr('led_out_cgst', 90), cr('led_out_sgst', 90)];
		const more = [dr('led_hdfc', 2360), cr('led_rent', 2000), cr('led_out_cgst', 90), cr('led_out_sgst', 90)];
		expect(figures(editTaxLines(input({ previous: sale, lines: more })))).toEqual([
			[2, 'cgst', 0, 180, 'loc_salt_lake'],
			[3, 'sgst', 0, 180, 'loc_salt_lake'],
		]);
	});

	it('refuses tax lines taken out, added or moved to another ledger', () => {
		const dropped = [dr('led_sms', 462), dr('led_in_cgst', 38), cr('led_hdfc', 500)];
		const moved = [dr('led_sms', 424), dr('led_in_cgst', 38), dr('led_out_sgst', 38), cr('led_hdfc', 500)];
		for (const lines of [dropped, moved])
			expect(editTaxLines(input({ lines }))).toEqual({ plan: null, refusal: 'tax_lines_changed' });
	});

	it('refuses, never guesses, tax lines it can’t tie to one charge line', () => {
		const untied = { plan: null, refusal: 'tax_lines_untied' };
		const both = [dr('led_sms', 424), dr('led_in_cgst', 38), cr('led_in_sgst', 38), cr('led_hdfc', 424)];
		const twoSided = [
			dr('led_sms', 424),
			{ ...dr('led_in_cgst', 38), creditPaise: 1 },
			dr('led_in_sgst', 38),
			cr('led_hdfc', 499),
		];
		const cgstOnly = [dr('led_sms', 424), dr('led_in_cgst', 76), cr('led_hdfc', 500)];
		const mixed = [dr('led_sms', 424), dr('led_in_cgst', 38), dr('led_in_igst', 38), cr('led_hdfc', 500)];
		const twoCharges = [
			dr('led_sms', 200),
			dr('led_rent', 224),
			dr('led_in_cgst', 38),
			dr('led_in_sgst', 38),
			cr('led_hdfc', 500),
		];
		const noCharge = [dr('led_in_cgst', 250), dr('led_in_sgst', 250), cr('led_hdfc', 500)];
		for (const previous of [both, twoSided, cgstOnly, mixed, twoCharges, noCharge])
			expect(editTaxLines(input({ previous, lines: previous }))).toEqual(untied);
		// A second charge typed into the edit can't be told from the first.
		const split = [
			dr('led_sms', 212),
			dr('led_in_cgst', 38),
			dr('led_in_sgst', 38),
			dr('led_rent', 212),
			cr('led_hdfc', 500),
		];
		expect(editTaxLines(input({ lines: split }))).toEqual(untied);
	});

	it('refuses when no GST rate is in force for the charge on the edit’s day', () => {
		expect(editTaxLines(input({ ratePercent: null }))).toEqual({ plan: null, refusal: 'tax_rate_unknown' });
	});

	it('checks the lines sent carry each tax line exactly as worked out', () => {
		const plan = editTaxLines(input()).plan!;
		expect(taxLinesMatch(smsFee, plan)).toBe(true);
		expect(taxLinesMatch(smsFee.slice(0, 2), plan)).toBe(false);
		expect(taxLinesMatch([], plan)).toBe(false);
		for (const patch of [
			{ ledgerId: 'led_rent' },
			{ locationId: 'loc_gariahat' },
			{ debitPaise: 39 },
			{ creditPaise: 1 },
		])
			expect(
				taxLinesMatch(
					smsFee.map((l, i) => (i === 1 ? { ...l, ...patch } : l)),
					plan,
				),
			).toBe(false);
	});

	it('takes the tax out of what the bank took, and splits it in halves', () => {
		expect(taxIncluded(500, 18)).toEqual({ taxable: 424, tax: 76 });
		expect(taxHalves(77)).toEqual({ cgst: 38, sgst: 39 });
	});
});

/**
 * B7-ED3T (owner, 22 Dec 2026): "Yes: typing the bank line's total works the charge and the tax back from it, the way
 * Reconcile drafted it".
 */
describe('the charge and the tax worked back from the bank line’s total (B7-ED3T)', () => {
	const worked = (result: ReturnType<typeof editTaxLines>) => {
		const plan = result.plan!;
		return { from: plan.from, charge: plan.chargePaise, total: plan.totalPaise, tax: figures(result) };
	};

	it('splits ₹10.00 at 18% as Reconcile drafts it, a total working forward from the charge can’t reach', () => {
		// The bank in fact took ₹10.00 for the ₹5 SMS fee: the total is typed, the charge and tax lines as they were.
		const typedTotal = [dr('led_sms', 424), dr('led_in_cgst', 38), dr('led_in_sgst', 38), cr('led_hdfc', 1000)];
		const back = editTaxLines(input({ lines: typedTotal, from: 'total' }));
		expect(back.refusal).toBeNull();
		expect(back.plan).toMatchObject({ charge: 0, total: 3, side: 'debit', ratePercent: 18 });
		expect(worked(back)).toEqual({
			from: 'total',
			charge: 847,
			total: 1000,
			tax: [
				[1, 'cgst', 76, 0, 'loc_salt_lake'],
				[2, 'sgst', 77, 0, 'loc_salt_lake'],
			],
		});
		// The very figures Reconcile's bank-charges draft makes of ₹10.00 taken.
		expect(ruleEntryRows('bank_charge', 1000, 18).map((r) => r.debitPaise)).toEqual([847, 76, 77]);
		// Worked forward, ₹8.47 makes ₹9.99 and ₹8.48 makes ₹10.01.
		const forward = (paise: number) =>
			worked(editTaxLines(input({ lines: [dr('led_sms', paise), ...typedTotal.slice(1)] }))).total;
		expect([forward(847), forward(848)]).toEqual([999, 1001]);
	});

	it('lets the API take either shape, and refuses anything else', () => {
		const sent = (lines: EditTaxInput['lines']) => checkEditTax(input({ lines }));
		// Worked back from the total typed (₹10.00) …
		const back = sent([dr('led_sms', 847), dr('led_in_cgst', 76), dr('led_in_sgst', 77), cr('led_hdfc', 1000)]);
		expect(back.refusal).toBeNull();
		expect(back.plan).toMatchObject({ from: 'total', chargePaise: 847, totalPaise: 1000 });
		// … or forward from the charge typed (₹10 charge, the bank line following to ₹11.80).
		const forward = sent([dr('led_sms', 1000), dr('led_in_cgst', 90), dr('led_in_sgst', 90), cr('led_hdfc', 1180)]);
		expect(forward.refusal).toBeNull();
		expect(forward.plan).toMatchObject({ from: 'charge', chargePaise: 1000, totalPaise: 1180 });
		// A re-worded entry keeps its posted paise.
		expect(sent(smsFee).plan).toMatchObject({ from: 'charge', chargePaise: 424, totalPaise: 500 });
		// Neither shape: a charge that isn't the total's, or tax that is neither the charge's nor the total's.
		const differ = { plan: null, refusal: 'tax_lines_differ' };
		expect(sent([dr('led_sms', 900), dr('led_in_cgst', 76), dr('led_in_sgst', 77), cr('led_hdfc', 1000)])).toEqual(
			differ,
		);
		expect(sent([dr('led_sms', 847), dr('led_in_cgst', 76), dr('led_in_sgst', 77), cr('led_hdfc', 1001)])).toEqual(
			differ,
		);
		// With two lines on the other side there is no total to work from: only the charge's shape passes.
		const twoBanks = (cgst: number) => [
			dr('led_sms', 1000),
			dr('led_in_cgst', cgst),
			dr('led_in_sgst', 90),
			cr('led_hdfc', 1000),
			cr('led_rent', 180),
		];
		expect(sent(twoBanks(90)).plan).toMatchObject({ from: 'charge', total: null, totalPaise: 1180 });
		expect(sent(twoBanks(89))).toEqual(differ);
	});

	it('passes the refusals already built through unchanged', () => {
		const rent = [dr('led_rent', 1_500_000), cr('led_hdfc', 1_500_000)];
		expect(checkEditTax(input({ previous: rent, lines: rent, rated: false }))).toEqual({
			plan: null,
			refusal: null,
		});
		expect(checkEditTax(input({ rated: false }))).toEqual({ plan: null, refusal: 'tax_not_worked_out' });
		const dropped = [dr('led_sms', 462), dr('led_in_cgst', 38), cr('led_hdfc', 500)];
		expect(checkEditTax(input({ lines: dropped }))).toEqual({ plan: null, refusal: 'tax_lines_changed' });
		const cgstOnly = [dr('led_sms', 424), dr('led_in_cgst', 76), cr('led_hdfc', 500)];
		expect(checkEditTax(input({ previous: cgstOnly, lines: cgstOnly }))).toEqual({
			plan: null,
			refusal: 'tax_lines_untied',
		});
		expect(checkEditTax(input({ ratePercent: null }))).toEqual({ plan: null, refusal: 'tax_rate_unknown' });
	});

	it('works IGST back from the total whole, and output tax back from the money received', () => {
		const igst = [dr('led_sms', 1000), dr('led_in_igst', 180), cr('led_hdfc', 1180)];
		const tenRupees = [dr('led_sms', 1000), dr('led_in_igst', 180), cr('led_hdfc', 1000)];
		expect(worked(editTaxLines(input({ previous: igst, lines: tenRupees, from: 'total' })))).toEqual({
			from: 'total',
			charge: 847,
			total: 1000,
			tax: [[1, 'igst', 153, 0, 'loc_salt_lake']],
		});
		const sentBack = [dr('led_sms', 847), dr('led_in_igst', 153), cr('led_hdfc', 1000)];
		expect(checkEditTax(input({ previous: igst, lines: sentBack })).plan).toMatchObject({
			from: 'total',
			chargePaise: 847,
		});
		// ₹1.54 of IGST is neither ₹8.47's tax (₹1.52) nor ₹10.00's (₹1.53).
		const neither = [dr('led_sms', 847), dr('led_in_igst', 154), cr('led_hdfc', 1000)];
		expect(checkEditTax(input({ previous: igst, lines: neither })).refusal).toBe('tax_lines_differ');
		const sale = [dr('led_hdfc', 1180), cr('led_rent', 1000), cr('led_out_cgst', 90), cr('led_out_sgst', 90)];
		const received = [dr('led_hdfc', 2000), ...sale.slice(1)];
		expect(worked(editTaxLines(input({ previous: sale, lines: received, from: 'total' })))).toEqual({
			from: 'total',
			charge: 1695,
			total: 2000,
			tax: [
				[2, 'cgst', 0, 152, 'loc_salt_lake'],
				[3, 'sgst', 0, 153, 'loc_salt_lake'],
			],
		});
	});

	it('keeps the posted paise while the total and the rate stay as they were', () => {
		// Reconcile's ₹10.00, with only the narration changed and the total as typed again: kept.
		const posted = [dr('led_sms', 847), dr('led_in_cgst', 76), dr('led_in_sgst', 77), cr('led_hdfc', 1000)];
		expect(worked(editTaxLines(input({ previous: posted, lines: posted, from: 'total' })))).toMatchObject({
			charge: 847,
			total: 1000,
		});
		// A day with another rate splits the same total again (12%: ₹8.93 + ₹0.53 + ₹0.54).
		expect(
			worked(editTaxLines(input({ previous: posted, lines: posted, from: 'total', ratePercent: 12 }))),
		).toEqual({
			from: 'total',
			charge: 893,
			total: 1000,
			tax: [
				[1, 'cgst', 53, 0, 'loc_salt_lake'],
				[2, 'sgst', 54, 0, 'loc_salt_lake'],
			],
		});
		// A total line the posted version did not have was never posted: worked back, nothing kept.
		const twoBanks = [...posted.slice(0, 3), cr('led_hdfc', 900), cr('led_rent', 100)];
		expect(worked(editTaxLines(input({ previous: twoBanks, lines: posted, from: 'total' })))).toMatchObject({
			from: 'total',
			charge: 847,
		});
	});

	it('works from the charge when there is no single total line to work back from', () => {
		const twoBanks = [...smsFee.slice(0, 3), cr('led_hdfc', 300), cr('led_rent', 200)];
		expect(editTaxLines(input({ previous: twoBanks, lines: twoBanks, from: 'total' })).plan).toMatchObject({
			from: 'charge',
			total: null,
			chargePaise: 424,
			totalPaise: 500,
		});
	});

	it('meets the same figures either way: a charge plus its tax, split back, gives that charge again', () => {
		for (const rate of [5, 12, 18, 28, 0.25])
			for (let charge = 1; charge <= 3000; charge += 1) {
				const tax = editTaxLines(
					input({
						lines: [dr('led_sms', charge), ...smsFee.slice(1, 3), cr('led_hdfc', 1)],
						ratePercent: rate,
					}),
				);
				const total = tax.plan!.totalPaise;
				expect(taxIncluded(total, rate)).toEqual({ taxable: charge, tax: total - charge });
			}
	});
});
