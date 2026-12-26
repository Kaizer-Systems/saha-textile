import type { GstRegistration, GstReturnFiling, PeriodLock, PurchaseEntry } from '@saha-textile/contracts';
import { GST_LAW, GST_LAW_SET, LAW_YEARS } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import type { DateRulesService } from '../src/date-rules/date-rules.service';
import { PurchaseTwoPlacesReader } from '../src/purchasing/purchase-two-places';

/**
 * Where a supplier's bill goes (developer, 26 Dec 2026): on the day its goods came in the books, and in the first GSTR-3B
 * still to be filed. The worked example: entered on 8 May 2026, a bill of 28 April whose goods came on 29 April.
 */

const now = new Date('2026-05-08T06:00:00.000Z');
const owner = { userId: 'adm_owner', permissions: ['accounts.post', 'accounts.lock'] } as never;
const staff = { userId: 'adm_staff', permissions: ['purchase.create'] } as never;
const DAYS = { billDate: '2026-04-28', goodsReceivedOn: '2026-04-29' };
const WHOLE = { ...DAYS, supplierId: 'sup_1', locationId: 'loc_1' };

const filed = (month: string, over: Partial<GstReturnFiling> = {}) =>
	({ gstRegistrationId: 'reg_1', returnType: 'GSTR-3B', month, months: [], filedOn: '2026-05-05', ...over }) as never;
const locked = (month: string, state: PeriodLock['state'] = 'locked') =>
	({ month, part: 'purchases', state, reopenedOn: null }) as never;

function reader(
	o: {
		filings?: GstReturnFiling[];
		locks?: PeriodLock[];
		supplier?: string | null;
		kind?: string;
		scheme?: string;
		at?: null;
		booksSetUp?: boolean;
		claimedIn?: string;
		refused?: string;
	} = {},
) {
	const registration = {
		id: 'reg_1',
		terms: [{ from: '2020-01-01', kind: o.kind ?? 'regular', scheme: o.scheme ?? 'monthly' }],
	} as unknown as GstRegistration;
	const registrationAt = vi.fn(async (_place: { id: string }) => (o.at === null ? null : registration));
	const problem = vi.fn(async (id: string, _day: string, _how: object) =>
		id === o.refused ? { why: 'after_today' } : null,
	);
	const it = new PurchaseTwoPlacesReader(
		{ list: async () => o.locks ?? [] },
		{ list: async () => o.filings ?? [] },
		{ findById: async () => (o.supplier === null ? null : { kind: o.supplier ?? 'regular' }) } as never,
		{ registrationAt },
		{
			booksSetUp: async () => o.booksSetUp ?? true,
			ruleSetEntries: async (code) => (code === GST_LAW_SET ? GST_LAW : LAW_YEARS).entries,
		},
		{ onBill: async () => ({ claimedIn: o.claimedIn ?? null, taxINR: 0 }) },
		{ problem } as unknown as Pick<DateRulesService, 'problem'>,
	);
	return { it, registrationAt, problem };
}

describe('a bill being entered', () => {
	it('is in its own month twice while that month is open and its return is not filed', async () => {
		expect(await reader().it.before(WHOLE, staff, now)).toEqual({
			booksOn: '2026-04-29',
			booksOpen: true,
			creditIn: '2026-04',
			filedMonth: null,
		});
	});

	it('keeps its day in the books when only the month’s return is filed, and its credit goes to the next one', async () => {
		const { it: read } = reader({ filings: [filed('2026-04')] });
		expect(await read.before(WHOLE, staff, now)).toEqual({
			booksOn: '2026-04-29',
			booksOpen: true,
			creditIn: '2026-05',
			filedMonth: '2026-04',
		});
		// Another GSTIN's return, and one that claims no credit, change nothing.
		const others = reader({
			filings: [filed('2026-04', { gstRegistrationId: 'reg_2' }), filed('2026-04', { returnType: 'GSTR-1' })],
		});
		expect(await others.it.before(WHOLE, staff, now)).toMatchObject({ creditIn: '2026-04', filedMonth: null });
	});

	it('claims from the later of the bill’s day and the goods’', async () => {
		const { it: read } = reader({ filings: [filed('2026-04')] });
		const days = { ...WHOLE, goodsReceivedOn: '2026-05-02' };
		expect(await read.before(days, staff, now)).toEqual({
			booksOn: '2026-05-02',
			booksOpen: true,
			creditIn: '2026-05',
			filedMonth: null,
		});
		const early = { ...WHOLE, billDate: '2026-05-01' };
		expect(await read.before(early, staff, now)).toMatchObject({ booksOn: '2026-04-29', creditIn: '2026-05' });
	});

	it('says no day in the books for a month shut to the person, before the books are set up, or in no open month', async () => {
		const shut = { filings: [], locks: [locked('2026-04', 'closed_for_staff')] };
		expect(await reader(shut).it.before(WHOLE, staff, now)).toEqual({
			booksOn: null,
			booksOpen: false,
			creditIn: '2026-04',
			filedMonth: null,
		});
		expect(await reader(shut).it.before(WHOLE, owner, now)).toMatchObject({ booksOn: '2026-04-29' });
		const none = { locks: [locked('2026-04'), locked('2026-05')] };
		expect(await reader(none).it.before(WHOLE, owner, now)).toMatchObject({ booksOn: null });
		expect(await reader({ booksSetUp: false }).it.before(WHOLE, owner, now)).toMatchObject({
			booksOn: null,
			creditIn: '2026-04',
		});
	});

	it('says no return when there is no credit to claim', async () => {
		const none = { creditIn: null, filedMonth: null };
		expect(await reader().it.before(DAYS, staff, now)).toMatchObject({ booksOn: '2026-04-29', ...none });
		expect(await reader({ supplier: null }).it.before(WHOLE, staff, now)).toMatchObject(none);
		expect(await reader({ supplier: 'composition' }).it.before(WHOLE, staff, now)).toMatchObject(none);
		expect(await reader({ kind: 'composition' }).it.before(WHOLE, staff, now)).toMatchObject(none);
		expect(await reader({ at: null }).it.before(WHOLE, staff, now)).toMatchObject(none);
	});

	it('says no return once the credit’s last day is over', async () => {
		// s.16(4): a bill of March 2025 is claimed by 30 November 2025, so in October's return at the latest.
		const months = ['2025-03', '2025-04', '2025-05', '2025-06', '2025-07', '2025-08', '2025-09'];
		const old = { ...WHOLE, billDate: '2025-03-20', goodsReceivedOn: '2025-03-22' };
		const upTo = (last: string[]) => reader({ filings: [...months, ...last].map((month) => filed(month)) }).it;
		expect(await upTo([]).before(old, staff, now)).toMatchObject({ creditIn: '2025-10', filedMonth: '2025-03' });
		expect(await upTo(['2025-10']).before(old, staff, now)).toMatchObject({ creditIn: null, filedMonth: null });
	});

	it('is nothing for a day the rules refuse: its box says why', async () => {
		for (const refused of ['purchase.billDate', 'purchase.goodsReceivedOn'])
			expect(await reader({ refused }).it.before(WHOLE, staff, now)).toBeNull();
		const { it: read, problem } = reader();
		await read.before(WHOLE, staff);
		expect(problem.mock.calls.map(([id]) => id)).toEqual(['purchase.billDate', 'purchase.goodsReceivedOn']);
	});

	it('is asked as the draft it is: staff write goods of any day, and posting judges how old they are', async () => {
		const { it: read, problem } = reader();
		await read.before(WHOLE, staff, now);
		expect(problem).toHaveBeenLastCalledWith(
			'purchase.goodsReceivedOn',
			'2026-04-29',
			expect.objectContaining({ record: { draft: true } }),
		);
	});
});

describe('a posted bill', () => {
	const entry = (over: Partial<PurchaseEntry> = {}) =>
		({
			id: 'pe_1',
			number: 'PE/26-27/000001',
			supplierGstin: '19AAACW1234F1Z5',
			supplierName: 'Nadia Weavers',
			billNumber: 'NW/1',
			...DAYS,
			locationId: 'loc_1',
			itcClaimable: true,
			totals: { taxableINR: 5_000, igstINR: 0, cgstINR: 125, sgstINR: 125 },
			...over,
		}) as PurchaseEntry;

	it('says the same two places as before it was posted', async () => {
		const { it: read } = reader({ filings: [filed('2026-04')] });
		expect(await read.after(entry(), '2026-04-29', staff, now)).toEqual({
			booksOn: '2026-04-29',
			booksOpen: true,
			creditIn: '2026-05',
			filedMonth: '2026-04',
		});
	});

	it('says its month is shut since, and leaves the books out when its voucher went to a later month', async () => {
		const { it: read } = reader({ locks: [locked('2026-04')] });
		expect(await read.after(entry(), '2026-04-29', owner, now)).toMatchObject({
			booksOn: '2026-04-29',
			booksOpen: false,
		});
		expect(await read.after(entry(), '2026-05-01', owner)).toMatchObject({ booksOn: null, booksOpen: false });
	});

	it('names the return that claimed it, even when a later one is the next to be filed', async () => {
		const filings = [filed('2026-04'), filed('2026-05')];
		expect(
			await reader({ filings, claimedIn: '2026-05' }).it.after(entry(), '2026-04-29', staff, now),
		).toMatchObject({ creditIn: '2026-05', filedMonth: '2026-04' });
		expect(
			await reader({ filings, claimedIn: '2026-04' }).it.after(entry(), '2026-04-29', staff, now),
		).toMatchObject({ creditIn: '2026-04', filedMonth: null });
		// Filed without it: no 2B had shown the bill yet.
		expect(await reader({ filings }).it.after(entry(), '2026-04-29', staff, now)).toMatchObject({
			creditIn: '2026-06',
			filedMonth: '2026-04',
		});
	});

	it('says no return for a bill with no credit, and takes the home registration for one with no location', async () => {
		const none = { creditIn: null, filedMonth: null };
		expect(await reader().it.after(entry({ itcClaimable: false }), '2026-04-29', staff, now)).toMatchObject(none);
		expect(await reader({ at: null }).it.after(entry(), '2026-04-29', staff, now)).toMatchObject(none);
		const { it: read, registrationAt } = reader();
		expect(await read.after(entry({ locationId: null }), '2026-04-29', staff, now)).toMatchObject({
			creditIn: '2026-04',
		});
		expect(registrationAt).toHaveBeenCalledWith({ id: '' });
	});
});
