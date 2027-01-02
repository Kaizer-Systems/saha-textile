import type { TaxRuleEntry, TdsDeduction } from '@saha-textile/contracts';
import { entriesInForce, kindEffects, starterTemplates } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { tdsRuleUseSource } from '../src/ledger/tds-rule-uses';

/**
 * Which deductions a newer version of the TDS sections (RS-TDS) finds before anyone installs it: every one that stands,
 * with the entry it was worked out under.
 */

const SET = 'RS-TDS';
const template = starterTemplates('2026-12-01T00:00:00.000Z').find((each) => each.code === SET);
const newest = template?.versions.at(-1);
const entries: TaxRuleEntry[] = newest?.content.kind === 'taxRules' ? newest.content.entries : [];
const DAY = '2026-12-10';
/** The proprietorship's own entries in force on the day, as the company's books read them. */
const inForce = entriesInForce(entries, DAY, {
	kind: 'proprietorship',
	deductor: kindEffects('proprietorship').tdsDeductorClass,
});

const deduction = (id: string, over: Partial<TdsDeduction> = {}): TdsDeduction =>
	({
		id,
		date: DAY,
		supplierId: 'sup_1',
		partyName: 'Rina Dutta',
		partyPan: 'ABCDE1234F',
		key: inForce[0]?.key ?? '',
		code: inForce[0]?.code ?? '',
		name: 'Contractors',
		baseINR: 50_000,
		ratePercent: 1,
		amountINR: 500,
		noPan: false,
		source: { type: 'supplierPayment', id: `pay_${id}`, number: `SP/26-27/${id}` },
		challanId: null,
		reversed: false,
		createdAt: `${DAY}T06:00:00.000Z`,
		createdBy: 'adm_1',
		...over,
	}) as TdsDeduction;

function setup(rows: TdsDeduction[], installed: { version: number; entries: TaxRuleEntry[] } | null) {
	const deductions = vi.fn(async () => rows);
	const installedRuleSet = vi.fn(async () => installed);
	const source = tdsRuleUseSource(
		{ deductions } as never,
		{ installedRuleSet, kind: async () => 'proprietorship' } as never,
	);
	return { source, deductions, installedRuleSet };
}

const LIVE = { version: 3, entries };

describe('the deductions a newer version of the TDS sections would meet', () => {
	it('answers for the TDS sections alone', async () => {
		const { source, deductions } = setup([deduction('1')], LIVE);
		expect(source.sets).toEqual([SET]);
		expect(await source.usesOf('RS-RCM', { from: '2026-04-01', to: null })).toEqual([]);
		expect(deductions).not.toHaveBeenCalled();
	});

	it('reads the span’s days, an open end reaching every later deduction', async () => {
		const { source, deductions, installedRuleSet } = setup([], LIVE);
		expect(await source.usesOf(SET, { from: '2026-04-01', to: null })).toEqual([]);
		expect(await source.usesOf(SET, { from: '2026-04-01', to: '2027-03-31' })).toEqual([]);
		expect(deductions.mock.calls).toEqual([
			['2026-04-01', '9999-12-31'],
			['2026-04-01', '2027-03-31'],
		]);
		expect(installedRuleSet).not.toHaveBeenCalled();
	});

	it('names the entry a deduction kept, leaves out a reversed one and locks one a challan paid', async () => {
		const rule = { setCode: SET, version: 2, entry: 4, key: 'contractor', code: '194C', from: '2026-04-01' };
		const { source } = setup(
			[deduction('1', { rule, challanId: 'ch_1' }), deduction('2', { reversed: true })],
			LIVE,
		);
		expect(await source.usesOf(SET, { from: '2026-04-01', to: null })).toEqual([
			{
				documentType: 'supplierPayment',
				documentId: 'pay_1',
				number: 'SP/26-27/1',
				date: DAY,
				ref: rule,
				locked: true,
			},
		]);
	});

	it('names the paper a person opens: a bill’s or self-invoice’s payment voucher, the year close of a partner’s', async () => {
		const paidBy = (type: TdsDeduction['source']['type']) =>
			deduction('1', { source: { type, id: 'pv_1', number: 'PV/26-27/3' } });
		const { source } = setup(
			(['expenseBillPayment', 'selfInvoicePayment', 'businessSetOff', 'partnerShare'] as const).map(paidBy),
			LIVE,
		);
		const uses = await source.usesOf(SET, { from: '2026-04-01', to: null });
		expect(uses.map((use) => [use.documentType, use.documentId, use.number])).toEqual([
			['paymentVoucher', 'pv_1', 'PV/26-27/3'],
			['paymentVoucher', 'pv_1', 'PV/26-27/3'],
			['businessSetOff', 'pv_1', 'PV/26-27/3'],
			['yearClose', 'pv_1', 'PV/26-27/3'],
		]);
	});

	it('finds the installed version’s entry for a deduction kept before references were', async () => {
		const { source } = setup([deduction('1')], LIVE);
		const [use] = await source.usesOf(SET, { from: '2026-04-01', to: null });
		const entry = inForce[0] as TaxRuleEntry;
		expect(use).toMatchObject({
			ref: { setCode: SET, version: 3, entry: entries.indexOf(entry), key: entry.key, code: entry.code },
			locked: false,
		});
	});

	it('names no entry when the version has none for it, so the deduction is listed as one that may change', async () => {
		const unknown = { key: 'gone', code: '194X' };
		const { source } = setup([deduction('1', unknown)], LIVE);
		const [use] = await source.usesOf(SET, { from: '2026-04-01', to: null });
		expect(use?.ref).toEqual({ setCode: SET, version: 3, entry: entries.length, ...unknown, from: DAY });
	});

	it('names none either while no version is installed', async () => {
		const { source } = setup([deduction('1')], null);
		const [use] = await source.usesOf(SET, { from: '2026-04-01', to: null });
		expect(use?.ref).toMatchObject({ version: 1, entry: 0, from: DAY });
	});
});
