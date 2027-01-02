import type { TaxRuleEntry, TdsChallan, TdsDeduction, TdsFiledReturn, TdsFiling } from '@saha-textile/contracts';
import { TdsFilingWrite } from '@saha-textile/contracts';
import { LAW_YEARS_V3, TDS_DUE_DATES_V2, TDS_DUE_RULE_SET, TDS_FORM_SET, TDS_FORMS } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import type { DayChecks } from '../src/date-rules/check-day';
import { TdsService } from '../src/ledger/tds.service';
import { TdsFilingService } from '../src/ledger/tds-filing.service';
import { dayChecks, dayRefusal } from './day-checks';
import { inSteps, STEP } from './steps';

/**
 * A quarter's TDS return marked as filed (approved "TDS return filed", 26 December 2026), by its own example: October to
 * December 2026 has 3 deductions, ₹3,000 + ₹4,000 + ₹1,000 = ₹8,000, and its return is filed on 25 January 2027. On
 * 3 February a payment of 20 December with ₹1,000 TDS is entered: the return keeps its ₹8,000, and the ₹1,000 waits for
 * a correction until 31 March 2029.
 */

const accountant = { userId: 'adm_ca', permissions: ['accounts.index', 'accounts.edit'] } as never;
/** Half past eleven in the morning in India. */
const on = (day: string) => new Date(`${day}T06:00:00.000Z`);
const JAN_25 = on('2027-01-25');
const FEB_3 = on('2027-02-03');

const deduction = (id: string, date: string, amountINR: number, over: Partial<TdsDeduction> = {}): TdsDeduction => ({
	id,
	date,
	supplierId: 'sup_1',
	partyName: 'Nabadwip Transport',
	partyPan: 'ABCPK1234F',
	key: 'contractor_other_payment',
	code: '393',
	name: 'Contractor, others',
	baseINR: amountINR * 50,
	ratePercent: 2,
	amountINR,
	noPan: false,
	source: { type: 'expenseBillPayment', id: `pay_${id}`, number: `PV/26-27/${id}` },
	challanId: null,
	reversed: false,
	createdAt: `${date}T06:00:00.000Z`,
	createdBy: 'adm_ca',
	...over,
});
const THREE = [
	deduction('oct', '2026-10-12', 3_000),
	deduction('nov', '2026-11-05', 4_000),
	deduction('dec', '2026-12-10', 1_000),
];
const LATE = deduction('late', '2026-12-20', 1_000, {
	partyName: 'Bengal Carriers',
	createdAt: FEB_3.toISOString(),
	createdBy: 'adm_mou',
});
const CHALLAN = {
	id: 'tdc_oct',
	month: '2026-10',
	code: '393',
	amountINR: 3_000,
	paidOn: '2026-11-05',
	cin: '0510308-05112026-00042',
	createdAt: '2026-11-05T06:00:00.000Z',
	undone: null,
} as TdsChallan;
const NAMES: Record<string, string> = { adm_ca: 'Anil Dey', adm_mou: 'Mou Ghosh' };

function build(
	options: {
		deductions?: TdsDeduction[];
		challans?: TdsChallan[];
		filings?: TdsFiling[];
		dates?: DayChecks | null;
	} = {},
) {
	const kept = structuredClone(options.filings ?? []);
	const papers = { deductions: options.deductions ?? [...THREE], challans: options.challans ?? [CHALLAN] };
	const store = {
		deductions: vi.fn(async (from: string, to: string) =>
			papers.deductions.filter((d) => d.date >= from && d.date <= to),
		),
		challans: vi.fn(async () => papers.challans),
		filings: vi.fn(async () => structuredClone(kept)),
		insertFiling: vi.fn(async (filing: TdsFiling, _context?: unknown) => {
			if (kept.some((one) => one.quarter === filing.quarter)) return false;
			kept.push(filing);
			return true;
		}),
		addCorrection: vi.fn(async (quarter: string, filed: number, correction: TdsFiledReturn, _context?: unknown) => {
			const filing = kept.find((one) => one.quarter === quarter);
			if (filing?.returns.length !== filed) return false;
			filing.returns.push(correction);
			return true;
		}),
	};
	const rules: Record<string, readonly TaxRuleEntry[]> = {
		'RS-YEARS': LAW_YEARS_V3.entries,
		[TDS_DUE_RULE_SET]: TDS_DUE_DATES_V2.entries,
		[TDS_FORM_SET]: TDS_FORMS.entries,
	};
	const templates = { ruleSetEntries: async (code: string) => rules[code] as TaxRuleEntry[] };
	const none = {} as never;
	const tds = new TdsService(store as never, none, none, templates as never, none, none, none, none, none, none);
	const log = { append: vi.fn(async (..._args: unknown[]) => undefined) };
	const service = new TdsFilingService(
		store,
		templates,
		tds,
		{ nameOf: async (id) => NAMES[id] as string },
		log,
		inSteps,
		options.dates === undefined ? dayChecks() : options.dates,
	);
	return { service, store, log, papers, kept, tds };
}
const write = (over: Partial<TdsFilingWrite> = {}): TdsFilingWrite => ({
	quarter: '2026-Q3',
	filed: 0,
	receipt: '123456789012345',
	filedOn: '2027-01-25',
	acknowledgement: { assetId: 'ma_1', name: 'receipt.pdf' },
	count: 3,
	amountINR: 8_000,
	...over,
});
/** The quarter as it stands on 3 February: filed on 25 January, then the payment to Bengal Carriers. */
async function filedAndLate() {
	const built = build();
	await built.service.mark(write(), accountant, JAN_25);
	built.papers.deductions.push(LATE);
	return built;
}
const correction = (over: Partial<TdsFilingWrite> = {}) =>
	write({ filed: 1, receipt: '543210987654321', filedOn: '2027-02-03', count: 4, amountINR: 9_000, ...over });
const refused = (message: string, params?: Record<string, string>) => ({
	response: { message, ...(params ? { issues: [expect.objectContaining({ params })] } : {}) },
});

describe('a quarter before its return is filed', () => {
	it('can be marked once it is over and has a deduction that stands', async () => {
		const { service } = build();
		const nothingFiled = { filed: 0, filing: null };
		expect(await service.state({ quarter: '2026-Q3' }, JAN_25)).toEqual({
			mayFile: true,
			count: 3,
			amountINR: 8_000,
			...nothingFiled,
		});
		// On its last day it is still running.
		expect(await service.state({ quarter: '2026-Q3' }, on('2026-12-31'))).toMatchObject({ mayFile: false });
		expect(await service.state({ quarter: '2026-Q2' }, JAN_25)).toEqual({
			mayFile: false,
			count: 0,
			amountINR: 0,
			...nothingFiled,
		});
		const undone = build({ deductions: THREE.map((d) => ({ ...d, reversed: true })) });
		expect(await undone.service.state({ quarter: '2026-Q3' }, JAN_25)).toMatchObject({ mayFile: false, count: 0 });
		// Asked with no moment, it is judged by today's.
		expect((await service.state({ quarter: '2026-Q3' })).filed).toBe(0);
	});

	it('says what a return filed on another day held: what had been entered by then', async () => {
		const { service, papers } = build();
		papers.deductions.push(LATE);
		expect(await service.state({ quarter: '2026-Q3', on: '2027-01-25' }, FEB_3)).toMatchObject({
			count: 3,
			amountINR: 8_000,
		});
		expect(await service.state({ quarter: '2026-Q3' }, FEB_3)).toMatchObject({ count: 4, amountINR: 9_000 });
	});
});

describe('marking a return filed', () => {
	it('keeps what it held with the receipt, the day and who marked it, and changes nothing else', async () => {
		const { service, kept, log, papers, store } = build();
		const before = structuredClone(papers);
		expect(await service.mark(write(), accountant, JAN_25)).toEqual({
			mayFile: true,
			count: 3,
			amountINR: 8_000,
			filed: 1,
			filing: {
				filedOn: '2027-01-25',
				receipt: '123456789012345',
				count: 3,
				amountINR: 8_000,
				by: 'Anil Dey',
				correctUntil: '2029-03-31',
				after: [],
			},
		});
		expect(kept).toEqual([
			{
				quarter: '2026-Q3',
				from: '2026-10-01',
				to: '2026-12-31',
				returns: [
					{
						receipt: '123456789012345',
						filedOn: '2027-01-25',
						acknowledgement: { assetId: 'ma_1', name: 'receipt.pdf' },
						count: 3,
						amountINR: 8_000,
						deductionIds: ['oct', 'nov', 'dec'],
						challanIds: ['tdc_oct'],
						by: 'adm_ca',
						byName: 'Anil Dey',
						at: JAN_25.toISOString(),
					},
				],
			},
		]);
		expect(papers).toEqual(before);
		expect(log.append).toHaveBeenCalledExactlyOnceWith(
			'adm_ca',
			'tds.return.filed',
			'tdsReturn',
			'2026-Q3',
			[{ field: 'receipt', before: null, after: '123456789012345' }],
			expect.objectContaining({ filedOn: '2027-01-25', count: 3, amountINR: 8_000 }),
			STEP,
		);
		expect(store.insertFiling.mock.calls[0]?.[1]).toBe(STEP);
	});

	it('keeps a filing marked by nobody signed in, with no name, and with no date rules at hand', async () => {
		const { service, kept, log } = build({ dates: null });
		const state = await service.mark(write({ acknowledgement: null }), undefined, JAN_25);
		expect(state.filing?.by).toBe('');
		expect(kept[0]?.returns[0]).toMatchObject({ by: null, byName: '', acknowledgement: null });
		expect(log.append.mock.calls[0]?.[5]).toEqual({ filedOn: '2027-01-25', count: 3, amountINR: 8_000 });
	});

	it('is refused before the quarter is over and after today, whatever sent it', async () => {
		const { service, store } = build();
		const mark = (filedOn: string, now = JAN_25) => service.mark(write({ filedOn }), accountant, now);
		await expect(mark('2026-12-31')).rejects.toMatchObject(dayRefusal('date_before_event'));
		await expect(mark('2027-01-26')).rejects.toMatchObject(dayRefusal('date_after_today'));
		// 25 January begins in India at half past six in the evening of the 24th in London.
		await expect(mark('2027-01-25', new Date('2027-01-24T18:29:00.000Z'))).rejects.toMatchObject(
			dayRefusal('date_after_today'),
		);
		expect(store.insertFiling).not.toHaveBeenCalled();
		expect((await mark('2027-01-25', new Date('2027-01-24T18:30:00.000Z'))).filed).toBe(1);
		// The first day a return can be filed is the day after the quarter.
		expect((await build().service.mark(write({ filedOn: '2027-01-01' }), accountant, JAN_25)).filed).toBe(1);
	});

	it('is refused when the figures are not those the window showed, or there was nothing to file', async () => {
		const { service, papers, store } = build();
		papers.deductions.push({ ...LATE, createdAt: JAN_25.toISOString() });
		await expect(service.mark(write(), accountant, JAN_25)).rejects.toMatchObject(refused('tds_quarter_changed'));
		await expect(service.mark(write({ count: 4 }), accountant, JAN_25)).rejects.toMatchObject(
			refused('tds_quarter_changed'),
		);
		const none = write({ quarter: '2026-Q2', count: 0, amountINR: 0 });
		await expect(service.mark(none, accountant, JAN_25)).rejects.toMatchObject(refused('tds_quarter_empty'));
		await expect(service.mark(write({ quarter: '2026-Q9' }), accountant, JAN_25)).rejects.toMatchObject(
			refused('tds_quarter_unknown'),
		);
		expect(store.insertFiling).not.toHaveBeenCalled();
	});

	it('goes in order: the oldest earlier quarter with a deduction that stands and no return is named', async () => {
		const july = deduction('jul', '2026-07-09', 2_000);
		const may = deduction('may', '2026-05-09', 1_500);
		const { service, papers, store } = build({ deductions: [may, july, ...THREE] });
		const mark = (quarter: string, amountINR: number) =>
			service.mark(write({ quarter, count: 1, amountINR }), accountant, JAN_25);
		await expect(service.mark(write(), accountant, JAN_25)).rejects.toMatchObject(
			refused('tds_earlier_quarter_unfiled', { quarter: '2026-Q1' }),
		);
		await mark('2026-Q1', 1_500);
		await expect(service.mark(write(), accountant, JAN_25)).rejects.toMatchObject(
			refused('tds_earlier_quarter_unfiled', { quarter: '2026-Q2' }),
		);
		// Its only deduction undone, the quarter has nothing to file and holds nobody back.
		papers.deductions = papers.deductions.map((d) => (d.id === 'jul' ? { ...d, reversed: true } : d));
		expect((await service.mark(write(), accountant, JAN_25)).filed).toBe(1);
		expect(store.insertFiling).toHaveBeenCalledTimes(2);
		// The oldest quarter offered has none before it.
		const oldest = build({ deductions: [deduction('may25', '2025-05-09', 1_500)] });
		const first = write({ quarter: '2025-Q1', count: 1, amountINR: 1_500 });
		expect((await oldest.service.mark(first, accountant, JAN_25)).filing?.correctUntil).toBeNull();
	});

	it('is one filing however often it is pressed: the same again is answered, another one is refused', async () => {
		const { service, store, log } = build();
		const [one, two] = await Promise.all([
			service.mark(write(), accountant, JAN_25),
			service.mark(write(), accountant, JAN_25),
		]);
		expect(one).toEqual(two);
		expect(await service.mark(write(), accountant, on('2027-01-27'))).toEqual(one);
		expect(store.insertFiling).toHaveBeenCalledTimes(2);
		expect(log.append).toHaveBeenCalledTimes(1);
		await expect(service.mark(write({ receipt: '999999999999999' }), accountant, JAN_25)).rejects.toMatchObject(
			refused('tds_quarter_filed'),
		);
		await expect(service.mark(write({ filedOn: '2027-01-24' }), accountant, JAN_25)).rejects.toMatchObject(
			refused('tds_quarter_filed'),
		);
		// A correction for more returns than there are was read from nowhere.
		await expect(service.mark(correction({ filed: 2 }), accountant, FEB_3)).rejects.toMatchObject(
			refused('tds_quarter_filed'),
		);
	});
});

describe('what comes after the filing', () => {
	it('is taken and listed, while the return keeps its own figures', async () => {
		const { service } = await filedAndLate();
		const state = await service.state({ quarter: '2026-Q3' }, FEB_3);
		expect(state).toMatchObject({ count: 4, amountINR: 9_000, filed: 1 });
		expect(state.filing).toMatchObject({ count: 3, amountINR: 8_000, correctUntil: '2029-03-31' });
		expect(state.filing?.after).toEqual([
			{
				id: 'late',
				kind: 'deduction',
				at: FEB_3.toISOString(),
				number: 'PV/26-27/late',
				day: '2026-12-20',
				partyName: 'Bengal Carriers',
				amountINR: 1_000,
				by: 'Mou Ghosh',
			},
		]);
	});

	it('names an undone deduction and an undone challan too, and leaves the person out where nobody was signed in', async () => {
		const { service, papers } = build();
		await service.mark(write(), accountant, JAN_25);
		const undone = { at: FEB_3.toISOString(), by: null, reason: 'Entered twice' };
		papers.deductions = papers.deductions.map((d) => (d.id === 'dec' ? { ...d, reversed: true, undone } : d));
		papers.challans = [{ ...CHALLAN, undone: { ...undone, on: '2027-02-03', voucherId: 'jv_1', by: 'adm_mou' } }];
		const { filing } = await service.state({ quarter: '2026-Q3' }, FEB_3);
		expect(filing?.after.map((row) => [row.kind, row.partyName, row.amountINR, row.by])).toEqual([
			['deduction_undone', 'Nabadwip Transport', 1_000, ''],
			['challan_undone', null, 3_000, 'Mou Ghosh'],
		]);
	});

	it('leaves the list with the correction, and the next late one starts a new list', async () => {
		const { service, kept, log, papers, store } = await filedAndLate();
		const corrected = await service.mark(correction(), accountant, FEB_3);
		expect(corrected.filed).toBe(2);
		expect(corrected.filing).toMatchObject({
			filedOn: '2027-02-03',
			receipt: '543210987654321',
			count: 4,
			amountINR: 9_000,
			after: [],
		});
		// The return itself stays as it was filed.
		expect(kept[0]?.returns.map((one) => [one.receipt, one.count, one.amountINR])).toEqual([
			['123456789012345', 3, 8_000],
			['543210987654321', 4, 9_000],
		]);
		expect(log.append).toHaveBeenLastCalledWith(
			'adm_ca',
			'tds.return.corrected',
			'tdsReturn',
			'2026-Q3',
			[{ field: 'receipt', before: '123456789012345', after: '543210987654321' }],
			expect.objectContaining({ filedOn: '2027-02-03', count: 4, amountINR: 9_000 }),
			STEP,
		);
		expect(store.addCorrection.mock.calls[0]?.[3]).toBe(STEP);
		papers.deductions.push({ ...LATE, id: 'later', createdAt: on('2027-02-10').toISOString() });
		const again = await service.state({ quarter: '2026-Q3' }, on('2027-02-10'));
		expect(again.filing?.after.map((row) => row.id)).toEqual(['later']);
	});

	it('a correction is not filed before what it corrects, and is added once', async () => {
		const { service, store, log } = await filedAndLate();
		const early = correction({ filedOn: '2027-01-24', count: 3, amountINR: 8_000 });
		await expect(service.mark(early, accountant, FEB_3)).rejects.toMatchObject(dayRefusal('date_before_event'));
		log.append.mockClear();
		const [one, two] = await Promise.all([
			service.mark(correction(), accountant, FEB_3),
			service.mark(correction(), accountant, FEB_3),
		]);
		expect(one).toEqual(two);
		expect(store.addCorrection).toHaveBeenCalledTimes(2);
		expect(log.append).toHaveBeenCalledTimes(1);
	});

	it('takes a correction that leaves nothing, when every deduction of the quarter was undone', async () => {
		const { service, papers } = build();
		await service.mark(write(), accountant, JAN_25);
		const undone = { at: FEB_3.toISOString(), by: 'adm_ca', reason: 'Not ours' };
		papers.deductions = papers.deductions.map((d) => ({ ...d, reversed: true, undone }));
		const nil = await service.mark(correction({ count: 0, amountINR: 0 }), accountant, FEB_3);
		expect(nil.filing).toMatchObject({ count: 0, amountINR: 0, after: [] });
	});
});

describe('the quarters the page offers', () => {
	const older = (quarter: string, from: string, to: string): TdsFiling => ({
		quarter,
		from,
		to,
		returns: [
			{
				receipt: '123456789012345',
				filedOn: to,
				acknowledgement: null,
				count: 1,
				amountINR: 1_500,
				deductionIds: ['x'],
				challanIds: [],
				by: null,
				byName: '',
				at: `${to}T06:00:00.000Z`,
			},
		],
	});

	it('keep an older one whose return was filed, as long as a correction of it is taken', async () => {
		const { tds } = build({
			filings: [older('2026-Q3', '2026-10-01', '2026-12-31'), older('2025-Q3', '2025-10-01', '2025-12-31')],
		});
		const offered = async (day: string) => (await tds.quarters(on(day))).map((one) => one.quarter);
		// In 2028-29 the page offers that year and the one before; a quarter of the older Act has no last day to go by.
		expect((await offered('2029-03-31')).slice(7)).toEqual(['2027-Q1', '2026-Q3']);
		expect(await offered('2029-04-01')).not.toContain('2026-Q3');
		// Each period's return is called what the law calls it then, an older one's too.
		const names = (await tds.quarters(on('2027-02-03'))).map((one) => [one.quarter, one.form]);
		expect(names).toContainEqual(['2026-Q3', '140']);
		expect(names).toContainEqual(['2025-Q3', '26Q']);
		// While it is among the two years it is offered once.
		expect((await offered('2027-02-03')).filter((quarter) => quarter === '2026-Q3')).toHaveLength(1);
	});
});

describe('what a filing is sent with', () => {
	it('is a receipt of ten to twenty characters, spaces around it aside, and a real day', () => {
		expect(TdsFilingWrite.parse(write({ receipt: ' 123456789012345 ' })).receipt).toBe('123456789012345');
		for (const wrong of [
			{ receipt: '123456789' },
			{ receipt: '1'.repeat(21) },
			{ filedOn: '2027-02-30' },
			{ quarter: '2026-Q13' },
			{ filed: -1 },
		])
			expect(TdsFilingWrite.safeParse({ ...write(), ...wrong }).success).toBe(false);
	});
});
