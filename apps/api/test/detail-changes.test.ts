import {
	Business,
	CompanyProfile,
	DetailChange,
	type DetailSubject,
	Location,
	type PermissionCode,
	ShopDetails,
} from '@saha-textile/contracts';
import type { CarryingPaper, DetailPapersOf, DetailPapersPort, PartyOnRecord } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { DetailChangesController } from '../src/details/detail-changes.controller';
import { type DetailSave, DetailChangesService } from '../src/details/detail-changes.service';
import { NO_PAPERS_BY_HAND } from '../src/infra/steps-by-hand';
import { dayChecks, dayRefusal } from './day-checks';

/**
 * What a save of a name, an address or a number that papers carry must answer ("When a detail changes", approved 31 Dec
 * 2026), and what its window shows: which papers carry it, and what can still be done about each.
 */
const NOW = new Date('2027-01-02T06:00:00.000Z');
const TODAY = '2027-01-02';
const MADE = '2026-04-01T05:00:00.000Z';

const at = { address: '12 Example Street', city: 'Kolkata', pin: '700004', stateCode: '19' };
const place = (id: string, gstRegistrationId: string | null, more: object = {}) =>
	Location.parse({
		id,
		name: id,
		shortCode: id.toUpperCase().slice(0, 6),
		warehouse: true,
		...at,
		gstRegistrationId,
		createdAt: MADE,
		updatedAt: MADE,
		...more,
	});
const row = (from: string | null) => ({
	id: `dtl_${from}`,
	from,
	recordedAt: MADE,
	recordedBy: null,
	kind: from ? ('day' as const) : ('first' as const),
	reason: null,
});
const paper = (number: string, day = '2026-12-20', more: Partial<CarryingPaper> = {}): CarryingPaper => ({
	key: `taxInvoice:${number}`,
	paper: 'taxInvoice',
	number,
	day,
	record: number,
	opens: { page: 'taxInvoice', id: number },
	...more,
});

interface Found {
	/** The day of the newest issued paper; null when none carries the detail. */
	newest?: string | null;
	kept?: string[];
	fresh?: (CarryingPaper & { ackDate: string })[];
	listed?: CarryingPaper[];
	administrator?: boolean;
	profile?: CompanyProfile | null;
	locations?: Location[];
	business?: Business | null;
	/** What an open order or a draft of the party takes: whether there is some, and what the save answers. */
	openWork?: boolean;
}

function setup({
	newest = '2026-12-20',
	kept = [],
	fresh = [],
	listed = [],
	administrator = true,
	profile = null,
	locations = [],
	business = null,
	openWork = false,
}: Found = {}) {
	const asked: DetailPapersOf[] = [];
	const papers = {
		carried: vi.fn(async (of: DetailPapersOf, from: string | null) => {
			asked.push(of);
			return newest !== null && (!from || newest >= from);
		}),
		count: vi.fn(async (_of: DetailPapersOf, from: string | null) => ({ issued: 1284, since: from ? 31 : 0 })),
		openCount: vi.fn(async () => 7),
		openWork: vi.fn(),
		list: vi.fn(async (_of: DetailPapersOf, page: { limit: number; without: readonly string[] }) =>
			listed.filter((one) => !page.without.includes(one.record as string)).slice(0, page.limit),
		),
		notHandedOut: vi.fn(async (_of: DetailPapersOf, _limit: number, only?: { keys: readonly string[] }) =>
			kept.filter((number) => !only || only.keys.includes(`taxInvoice:${number}`)).map((number) => paper(number)),
		),
		putRight: vi.fn(async () => undefined),
		freshEInvoices: vi.fn(async () => fresh),
	} satisfies DetailPapersPort;
	const access = { isAdministrator: vi.fn(async () => administrator) };
	const company = {
		getProfile: async () => profile,
		getRegistration: async (id: string) => (id === 'gst_1' ? ({ names: [row('2026-06-01')] } as never) : null),
		listRegistrations: async () => [{ id: 'gst_1' }, { id: 'gst_2' }] as never,
	};
	const numbers = { meetIssuing: vi.fn(async () => undefined) };
	const work = {
		any: vi.fn(async () => openWork),
		list: vi.fn(async () => ({
			work: [
				{ kind: 'order' as const, id: 'ord_1', number: 'ORD-1', day: '2026-12-20', amountINR: 1, igst: true },
			],
			sent: [],
		})),
		settle: vi.fn(async () => ({ took: ['ORD-1'] })),
	};
	const service = new DetailChangesService(
		papers,
		{ list: async () => locations },
		company,
		access,
		dayChecks(),
		{ findById: async () => business },
		work,
		{ get: async () => ShopDetails.parse({ locationId: 'hat' }) },
		numbers,
	);
	return { service, papers, access, asked, work, numbers };
}

const company: DetailSubject = { kind: 'company', id: 'company' };
const names = (legalName: string) => ({ legalName, tradeName: 'Saha Textile', pan: null });
const save = (change: object | null, more: Partial<DetailSave<never>> = {}) =>
	({
		subject: company,
		rows: undefined,
		present: names('K.R. Marketing'),
		next: names('K.R. Marketing LLP'),
		madeAt: MADE,
		change: change && DetailChange.parse(change),
		by: 'usr_owner',
		now: NOW,
		...more,
	}) as unknown as DetailSave<never>;
const refused = (code: string) => ({ response: { issues: [expect.objectContaining({ code })] } });

describe('what a save must answer once papers carry the old detail', () => {
	it('asks nothing when no detail changed, and nothing when no paper carries it', async () => {
		const { service, papers } = setup();
		const same = save(null, { next: names(' K.R. Marketing ') as never });
		expect(await service.keep(same)).toMatchObject({ rows: undefined, diffs: [], said: {} });
		expect(await service.keep({ ...same, rows: [row(null)] as never })).toMatchObject({ rows: [row(null)] });
		expect(papers.carried).not.toHaveBeenCalled();
		// Nothing issued: the new name replaces the old one, and no row is kept.
		expect(await setup({ newest: null }).service.keep(save(null))).toEqual({
			rows: undefined,
			shown: names('K.R. Marketing LLP'),
			diffs: [{ field: 'legalName', before: 'K.R. Marketing', after: 'K.R. Marketing LLP' }],
			said: {},
		});
	});

	it('refuses a save that doesn’t say which kind of change it is', async () => {
		await expect(setup().service.keep(save(null))).rejects.toMatchObject(refused('detail_change_needed'));
	});

	it('refuses an older copy before it asks, once it has looked for the papers', async () => {
		const { service, papers } = setup();
		const sameCopy = vi.fn(async () => {
			// A step sees the database as it stood at its first read: that is the papers.
			expect(papers.carried).toHaveBeenCalledOnce();
			throw new Error('saved by somebody else');
		});
		await expect(service.keep(save(null, { sameCopy }))).rejects.toThrow('saved by somebody else');
		expect(sameCopy).toHaveBeenCalledOnce();
	});

	it('meets every paper being issued at that moment, once it has looked for the papers', async () => {
		const { service, papers, numbers } = setup({ newest: null });
		const step = {};
		numbers.meetIssuing.mockImplementation(async () => {
			expect(papers.carried).toHaveBeenCalledOnce();
		});
		await service.keep(save(null), step);
		expect(numbers.meetIssuing.mock.calls).toEqual([[['gst_1', 'gst_2'], step]]);
		numbers.meetIssuing.mockReset();
		// An employee's payslip is given with the month's run, which the save of the name writes too.
		await service.keep(save(null, { subject: { kind: 'employee', id: 'emp_1' } }), step);
		// Nothing changed, and no step to meet in.
		await service.keep(save(null, { next: names('K.R. Marketing') as never }), step);
		await service.keep(save(null));
		expect(numbers.meetIssuing).not.toHaveBeenCalled();
		await service.onPapers(company, step);
		expect(numbers.meetIssuing).toHaveBeenCalledOnce();
		// A paper was found: that is the answer, whatever is issued beside it.
		const carried = setup();
		expect(await carried.service.onPapers(company, step)).toBe(true);
		expect(carried.numbers.meetIssuing).not.toHaveBeenCalled();
	});

	it('asks nothing of a service made by hand, which hands back the rows it was given', async () => {
		const rows = [row(null)] as never;
		expect(await NO_PAPERS_BY_HAND.keep(save(null, { rows }))).toMatchObject({ rows, said: {} });
		const held = { legalName: 'Nila Traders', gstin: null, pan: null, stateCode: '19', registeredAddress: null };
		const party = { ...save(null, { rows }), was: held, is: held } as never;
		expect(await NO_PAPERS_BY_HAND.keepParty(party, {})).toMatchObject({ rows, diffs: [] });
	});

	it('keeps the old detail from its day on, for anybody, when no paper since then carries it', async () => {
		const { service, access } = setup({ administrator: false });
		const kept = await service.keep(save({ kind: 'day', on: TODAY }));
		expect(kept.rows).toMatchObject([
			{ kind: 'first', from: null, legalName: 'K.R. Marketing', recordedAt: MADE },
			{ kind: 'day', from: TODAY, legalName: 'K.R. Marketing LLP', recordedBy: 'usr_owner' },
		]);
		expect(kept.shown).toEqual(names('K.R. Marketing LLP'));
		expect(kept.said).toEqual({ change: 'day', on: TODAY, reason: null });
		// A day to come: the record shows the old name until then, and the edit log says the new one.
		const ahead = await service.keep(save({ kind: 'day', on: '2027-04-01' }));
		expect(ahead.shown).toEqual(names('K.R. Marketing'));
		expect(ahead.diffs).toMatchObject([{ after: 'K.R. Marketing LLP' }]);
		// A past day after the newest paper.
		await service.keep(save({ kind: 'day', on: '2026-12-21' }));
		expect(access.isAdministrator).not.toHaveBeenCalled();
	});

	it('takes a day before issued papers, or a typing mistake they carry, only from an Administrator with a reason', async () => {
		const changes = [{ kind: 'day', on: '2026-12-10' }, { kind: 'slip' }];
		for (const change of changes) {
			await expect(
				setup({ administrator: false }).service.keep(save({ ...change, reason: 'Told late' })),
			).rejects.toMatchObject(refused('detail_admin_needed'));
			await expect(setup().service.keep(save(change))).rejects.toMatchObject(refused('detail_reason_needed'));
			const kept = await setup().service.keep(save({ ...change, reason: 'Told late' }));
			expect(kept.said).toMatchObject({ change: change.kind, reason: 'Told late' });
		}
		// No paper carries the mistake: anybody who may save the page puts it right.
		const nobody = setup({ newest: null, administrator: false });
		expect((await nobody.service.keep(save({ kind: 'slip' }))).rows).toHaveLength(2);
	});

	it('refuses a day the date rules refuse, and one before the present detail began', async () => {
		const { service } = setup();
		await expect(service.keep(save({ kind: 'day', on: '2031-01-01' }))).rejects.toMatchObject(
			dayRefusal('date_beyond_horizon'),
		);
		const rows = [row(null), row('2026-12-15')].map((one) => ({ ...one, ...names('K.R. Marketing') })) as never;
		await expect(
			service.keep(save({ kind: 'day', on: '2026-12-10', reason: 'Told late' }, { rows })),
		).rejects.toMatchObject({
			response: {
				issues: [expect.objectContaining({ code: 'detail_day_before_last', params: { since: '2026-12-15' } })],
			},
		});
	});

	it('puts right only papers of ours that nobody has received by then', async () => {
		const change = { kind: 'slip', reason: 'One letter', putRight: ['taxInvoice:A1', 'taxInvoice:A1'] };
		const { service, papers } = setup({ kept: ['A1'] });
		const kept = await service.keep(save(change));
		expect(kept.said).toMatchObject({ putRight: change.putRight });
		expect(papers.notHandedOut).toHaveBeenCalledWith({ kind: 'company' }, 1, {
			keys: ['taxInvoice:A1'],
			context: undefined,
		});
		expect(papers.putRight.mock.calls).toEqual([[['taxInvoice:A1'], undefined]]);
		// Printed while the window was open.
		const printed = setup();
		await expect(printed.service.keep(save(change))).rejects.toMatchObject(refused('detail_paper_handed_out'));
		expect(printed.papers.putRight).not.toHaveBeenCalled();
		// A business's own name stays on its issued papers: nothing of it can be put right.
		await expect(service.keep(save(change, { subject: { kind: 'business', id: 'biz_1' } }))).rejects.toMatchObject(
			refused('detail_paper_handed_out'),
		);
	});
});

describe('a business or a supplier whose open work carries the old details', () => {
	const party = (legalName: string): PartyOnRecord => ({
		...{ legalName, gstin: null, pan: null, stateCode: '19', stateName: 'West Bengal', phone: null, email: null },
		address: { line: '12 Example Street', city: 'Kolkata', pin: '700004' },
	});
	const STEP = { session: 'tx' } as never;
	const saveOf = (change: object | null, is = party('Nila Traders LLP')) => ({
		subject: { kind: 'business' as const, id: 'biz_1' },
		rows: undefined,
		was: party('Nila Traders'),
		is,
		madeAt: MADE,
		change: change && DetailChange.parse(change),
		by: 'usr_owner',
		now: NOW,
	});

	it('is asked about its open orders and drafts too, though no paper is issued yet', async () => {
		const { service } = setup({ newest: null, openWork: true });
		await expect(service.keepParty(saveOf(null), STEP)).rejects.toMatchObject(refused('detail_change_needed'));
		const nothing = setup({ newest: null });
		expect(await nothing.service.keepParty(saveOf(null), STEP)).toMatchObject({ rows: undefined, said: {} });
		expect(nothing.work.settle).not.toHaveBeenCalled();
	});

	it('gives the ticked ones the new details in the same step, and says which in the edit log', async () => {
		const { service, work } = setup({ newest: null, openWork: true });
		const change = { kind: 'day', on: TODAY, take: ['ord_1'] };
		const kept = await service.keepParty(saveOf(change), STEP);
		expect(kept.rows).toMatchObject([
			{ legalName: 'Nila Traders' },
			{ legalName: 'Nila Traders LLP', from: TODAY },
		]);
		expect(kept.rows?.[0]).not.toHaveProperty('phone');
		expect(kept.said).toEqual({ change: 'day', on: TODAY, reason: null, took: ['ORD-1'] });
		expect(work.settle).toHaveBeenCalledWith(
			'biz_1',
			{
				was: party('Nila Traders'),
				is: party('Nila Traders LLP'),
				change: expect.objectContaining({ take: ['ord_1'] }),
				by: 'usr_owner',
				at: NOW.toISOString(),
			},
			STEP,
		);
	});

	it('touches nothing when only its phone or email changed', async () => {
		const { service, work, papers } = setup({ openWork: true });
		const is = { ...party('Nila Traders'), phone: '+91 9830012345' };
		expect(await service.keepParty(saveOf({ kind: 'day', on: TODAY }, is), STEP)).toMatchObject({ said: {} });
		expect(papers.carried).not.toHaveBeenCalled();
		expect(work.settle).not.toHaveBeenCalled();
	});
});

describe('whose papers carry a detail', () => {
	it('reads them by the company, the locations, the business and the employee', async () => {
		const locations = [
			place('hat', 'gst_1'),
			// Billed under it until it moved to another registration.
			place('gar', 'gst_2', { places: [{ ...row(null), ...at, name: 'gar', gstRegistrationId: 'gst_1' }] }),
			place('sil', 'gst_2'),
		];
		const { service, asked } = setup({ newest: null, locations });
		const subjects: DetailSubject[] = [
			{ kind: 'company', id: 'company' },
			{ kind: 'registration', id: 'gst_1' },
			{ kind: 'location', id: 'sil' },
			{ kind: 'business', id: 'biz_1' },
			{ kind: 'supplier', id: 'biz_1' },
			{ kind: 'employee', id: 'emp_1' },
		];
		for (const subject of subjects) await service.keep(save(null, { subject }));
		expect(asked).toEqual([
			{ kind: 'company' },
			{ kind: 'places', ids: ['hat', 'gar'], unplaced: true },
			{ kind: 'places', ids: ['sil'], unplaced: false },
			{ kind: 'party', id: 'biz_1' },
			{ kind: 'party', id: 'biz_1' },
			{ kind: 'employee', id: 'emp_1' },
		]);
		// With no location at all there is none that papers without one print.
		const empty = setup({ newest: null });
		expect(await empty.service.onPapers({ kind: 'registration', id: 'gst_1' })).toBe(false);
		expect(empty.asked).toEqual([{ kind: 'places', ids: [], unplaced: false }]);
	});
});

describe('the window', () => {
	const person = (...permissions: PermissionCode[]) => ({ userId: 'usr_owner', permissions }) as never;

	it('says how many papers carry it, what isn’t issued yet, and since when the present one holds', async () => {
		const profile = CompanyProfile.parse({
			legalName: 'K.R. Marketing',
			names: [
				{ ...row(null), ...names('K.R. Marketing') },
				{ ...row('2026-06-01'), ...names('K.R. Marketing') },
			],
		});
		const locations = [place('hat', 'gst_1'), place('sil', 'gst_1')];
		const routes = new DetailChangesController(setup({ profile, locations }).service);
		const edits = person('company.edit', 'location.edit', 'supplier.edit');
		expect(await routes.view(company, { on: '2026-12-01' }, edits)).toEqual({
			issued: 1284,
			since: 31,
			open: 7,
			work: [],
			sent: [],
			heldSince: '2026-06-01',
			principalPlace: false,
			administrator: true,
			today: expect.any(String),
		});
		const view = (kind: DetailSubject['kind'], id: string) => routes.view({ kind, id }, {}, edits);
		expect(await view('registration', 'gst_1')).toMatchObject({ since: 0, heldSince: '2026-06-01' });
		expect(await view('registration', 'gone')).toMatchObject({ heldSince: null });
		expect(await view('location', 'hat')).toMatchObject({ heldSince: null, principalPlace: true });
		expect(await view('location', 'sil')).toMatchObject({ principalPlace: false });
		expect(await view('location', 'gone')).toMatchObject({ heldSince: null, principalPlace: false });
		expect(await view('supplier', 'biz_1')).toMatchObject({ heldSince: null, work: [] });
		// The company nobody has saved yet.
		const bare = new DetailChangesController(setup().service);
		expect(await bare.view(company, {}, edits)).toMatchObject({ heldSince: null });
	});

	it('lists the open work of a business, and which orders’ tax a new State changes', async () => {
		const held = { legalName: 'Nila Traders', gstin: null, pan: null, stateCode: '19' };
		const address = { line: '12 Example Street', city: 'Kolkata', pin: '700004' };
		const business = (details?: object[]) =>
			Business.parse({
				...held,
				...{ id: 'biz_1', stateName: 'West Bengal', registeredAddress: address, active: true, notes: null },
				contacts: [{ id: 'c', name: 'Nila', mobile: null, email: null }],
				roles: { supplier: true, customer: null },
				...{ createdAt: MADE, updatedAt: MADE, ...(details ? { details } : {}) },
			});
		const details = [{ ...row('2026-06-01'), ...held, address }];
		const { service, work } = setup({ business: business(details) });
		const subject = { kind: 'business', id: 'biz_1' } as const;
		const asked = { stateCode: '10', registered: true };
		expect(await service.view(subject, asked, person('business.edit'), NOW)).toMatchObject({
			work: [{ id: 'ord_1', igst: true }],
			sent: [],
			heldSince: '2026-06-01',
			principalPlace: false,
		});
		expect(work.list).toHaveBeenCalledWith('biz_1', expect.objectContaining({ legalName: 'Nila Traders' }), asked);
		const first = setup({ business: business() });
		expect(await first.service.view(subject, {}, person('business.edit'), NOW)).toMatchObject({ heldSince: null });
		// An employee keeps no rows.
		const employee = { kind: 'employee', id: 'emp_1' } as const;
		expect(await service.view(employee, {}, person('payroll.edit'), NOW)).toMatchObject({
			work: [],
			heldSince: null,
		});
	});

	it('is shown to whoever may save that detail', async () => {
		const { service } = setup();
		const supplier = { kind: 'supplier', id: 'sup_1' } as const;
		await expect(service.view(supplier, {}, person('company.edit'))).rejects.toMatchObject(
			refused('detail_not_yours'),
		);
		await expect(service.list(supplier, 1, undefined)).rejects.toMatchObject(refused('detail_not_yours'));
	});

	it('lists the papers that can still be put right first, then the others by day', async () => {
		const fresh = [{ ...paper('B7', '2027-01-02'), ackDate: '2027-01-02T04:00:00.000Z' }];
		const listed = ['B7', 'A9', 'A8'].map((number) => paper(number));
		const { service, papers } = setup({ fresh, kept: ['A9'], listed });
		const found = await service.list(company, 1, person('company.edit'), NOW);
		expect(found.more).toBe(false);
		expect(found.items).toEqual([
			{
				key: null,
				paper: 'taxInvoice',
				number: 'B7',
				day: '2027-01-02',
				can: 'cancel',
				till: '2027-01-03T04:00:00.000Z',
				opens: { page: 'taxInvoice', id: 'B7' },
			},
			expect.objectContaining({ key: 'taxInvoice:A9', number: 'A9', can: 'put_right', till: null }),
			expect.objectContaining({ key: null, number: 'A8', can: 'stays', till: null }),
		]);
		// Acknowledged within the time in which an e-invoice can be cancelled.
		expect(papers.freshEInvoices).toHaveBeenCalledWith({ kind: 'company' }, '2027-01-01T06:00:00.000Z');
		const second = await service.list(company, 2, person('company.edit'), NOW);
		expect(second.items.map((one) => one.can)).toEqual(['stays']);
		expect(papers.list).toHaveBeenLastCalledWith(
			{ kind: 'company' },
			{ skip: 200, limit: 201, without: ['B7', 'A9'] },
		);
	});

	it('says when there are more, and offers nothing to put right for somebody else’s name', async () => {
		const listed = Array.from({ length: 201 }, (_, n) => paper(`C${n}`, '2026-12-01', { record: null }));
		// An e-invoice whose own record isn't known can't be left out of the others.
		const fresh = [{ ...paper('B7', '2027-01-02', { record: null }), ackDate: '2027-01-02T04:00:00.000Z' }];
		const { service, papers } = setup({ listed, fresh, kept: ['A9'] });
		const routes = new DetailChangesController(service);
		const found = await routes.papers({ kind: 'business', id: 'biz_1' }, { page: 1 }, person('business.edit'));
		expect(found.more).toBe(true);
		expect(found.items.map(({ can }) => can)).toEqual(['cancel', ...listed.slice(1).map(() => 'stays')]);
		expect(found.items.every((one) => one.key === null)).toBe(true);
		expect(papers.notHandedOut).not.toHaveBeenCalled();
	});
});
