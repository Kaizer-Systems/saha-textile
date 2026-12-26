import {
	DEFAULT_DOCUMENT_NUMBERING,
	DocumentNumberingSettings,
	type DocumentNumberingWrite,
	type NumberSeriesKey,
	type OpeningNumber,
	type OpeningNumberWrite,
	type OrderNumberFormat,
	type SeriesFormat,
} from '@saha-textile/contracts';
import { LAW_YEARS, StaleRevisionError } from '@saha-textile/core-domain';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { OrderSettingsService } from '../src/orders-setup/order-settings.service';

/**
 * Settings › Document numbering (numbering review, 23 Dec 2026): where every series stands, the formats and what
 * refuses them, a format as it is typed, the opening numbers and the go-live answer. The store of settings refuses an
 * older revision, and the register sets an opening number once, as the Mongo ones do.
 */

const BOSS = 'adm_boss';
const WB = { id: 'gst_wb', gstin: '19DBYPS6736R1ZZ', stateCode: '19', legalName: 'Sample Traders' };
const MH = { id: 'gst_mh', gstin: '27DBYPS6736R1ZY', stateCode: '27', legalName: 'Sample Traders' };
const NOW = new Date('2026-12-10T06:30:00.000Z'); // 12:00 in India

const keyOf = (key: NumberSeriesKey) => `${key.series}|${key.scope}|${key.year}`;

interface Options {
	settings?: Partial<DocumentNumberingSettings>;
	registrations?: unknown[];
	/** The last count each counter issued, by series, scope and year. */
	issued?: Record<string, number>;
	openings?: OpeningNumber[];
	/** GST's years as installed; none stands for a day no GST year covers. */
	gstYears?: readonly unknown[];
	people?: Record<string, unknown>;
	highestOrder?: number | null;
	nextOrder?: number;
	/** The prefixes of the paper invoice books. */
	paperBooks?: string[];
	/** Built by hand without a register of people or an answer to who is an Administrator. */
	bare?: boolean;
}

function setup(options: Options = {}) {
	let stored = DocumentNumberingSettings.parse({ ...DEFAULT_DOCUMENT_NUMBERING, revision: 3, ...options.settings });
	const openings = [...(options.openings ?? [])];
	const issued = options.issued ?? {};
	const logged: { action: string; actorUserId: string | null; metadata: Record<string, unknown> }[] = [];
	const asked: { peeked: NumberSeriesKey[]; highest: unknown[][] } = { peeked: [], highest: [] };
	const openingAt = (key: NumberSeriesKey) => openings.find((one) => keyOf(one) === keyOf(key)) ?? null;
	const service = new OrderSettingsService(
		{} as never,
		{
			get: async () => stored,
			save: async (next: DocumentNumberingSettings, revision: number) => {
				if (revision !== stored.revision) throw new StaleRevisionError('number formats', 'settings');
				stored = { ...next, revision: revision + 1 };
				return stored;
			},
		} as never,
		{
			peek: async (key: NumberSeriesKey) => (asked.peeked.push(key), options.nextOrder ?? 1),
			highestRunningNumber: async (...query: unknown[]) => (
				asked.highest.push(query),
				options.highestOrder ?? null
			),
			openingNumbers: async () => openings,
			stands: async (keys: NumberSeriesKey[]) =>
				keys.map((key) => {
					const count = issued[keyOf(key)];
					const opening = openingAt(key);
					return {
						key,
						nextCount: (count ?? opening?.lastNumber ?? 0) + 1,
						last: count ? { number: `issued ${count}`, issuedAt: '2026-12-09T05:00:00.000Z' } : null,
						opening,
					};
				}),
			setOpeningNumber: async (opening: OpeningNumber, replaces: number | null) => {
				if (issued[keyOf(opening)]) return { outcome: 'already_issued' };
				const saved = openingAt(opening);
				if (saved && saved.lastNumber !== replaces) return { outcome: 'already_set', opening: saved };
				if (saved) openings.splice(openings.indexOf(saved), 1);
				openings.unshift(opening);
				return { outcome: 'set', opening };
			},
		} as never,
		{ listRegistrations: async () => options.registrations ?? [WB] } as never,
		{ years: async () => ({ gstYears: options.gstYears ?? LAW_YEARS.entries, booksStartMonth: 4 }) } as never,
		{ append: async (entry: (typeof logged)[number]) => void logged.push(entry) } as never,
		null,
		null,
		options.bare ? null : ({ isAdministrator: async (id: string | null) => id === BOSS } as never),
		options.bare
			? null
			: ({
					findById: async (id: string) => {
						if (id === 'adm_unread') throw new Error('not answering');
						return (options.people ?? {})[id] ?? null;
					},
				} as never),
		options.paperBooks ? ({ list: async () => options.paperBooks?.map((prefix) => ({ prefix })) } as never) : null,
	);
	return { service, logged, openings, asked, saved: () => stored };
}

const opening = (over: Partial<OpeningNumber> = {}): OpeningNumber => ({
	series: 'taxInvoice',
	scope: 'gst_wb',
	year: '2026-27',
	lastNumber: 412,
	note: 'From the earlier billing program',
	setBy: BOSS,
	setAt: '2026-12-01T05:00:00.000Z',
	...over,
});

/** What the screen sends: the settings it read, with some series changed. */
const written = (
	from: DocumentNumberingSettings,
	series: Partial<Record<string, Partial<SeriesFormat>>> = {},
	order: OrderNumberFormat = from.order,
): DocumentNumberingWrite => {
	const { lockedTypes: _locked, openingConfirmed: _confirmed, updatedAt: _at, updatedBy: _by, ...rest } = from;
	const changed = Object.fromEntries(
		Object.entries(series).map(([type, patch]) => [type, { ...from.series[type as 'journal'], ...patch }]),
	);
	return { ...rest, order, series: { ...from.series, ...changed } };
};

/** What a refusal says: its code (or the codes of a whole form, with their fields), and its status. */
async function refusal(work: Promise<unknown>) {
	const error = (await work.then(
		() => null,
		(e: unknown) => e,
	)) as { status: number; response: { issues: { path: string; code: string; params?: object }[] } } | null;
	return error && { status: error.status, issues: error.response.issues.map(({ path, code }) => `${path}: ${code}`) };
}

beforeEach(() => void vi.useFakeTimers({ now: NOW, toFake: ['Date'] }));
afterEach(() => void vi.useRealTimers());

describe('where every series stands', () => {
	it('gives a GST series one row per registration and year, and a company series one per year', async () => {
		const { service } = setup({
			registrations: [WB, MH],
			issued: { 'taxInvoice|gst_wb|2026-27': 128 },
			openings: [opening({ scope: 'gst_mh' })],
			people: { [BOSS]: { displayName: 'Ananya Das' } },
		});
		const view = await service.getNumbering(BOSS);
		const invoices = view.standings.filter((row) => row.type === 'taxInvoice');
		expect(invoices.map((row) => [row.gstRegistrationId, row.year, row.current, row.nextNumber])).toEqual([
			['gst_wb', '2025-26', false, 'TI/25-26/000001'],
			['gst_wb', '2026-27', true, 'TI/26-27/000129'],
			['gst_wb', '2027-28', false, 'TI/27-28/000001'],
			['gst_mh', '2025-26', false, 'TI/25-26/000001'],
			['gst_mh', '2026-27', true, 'TI/26-27/000413'],
			['gst_mh', '2027-28', false, 'TI/27-28/000001'],
		]);
		expect(invoices[1]).toMatchObject({
			lastNumber: 'issued 128',
			lastIssuedAt: '2026-12-09T05:00:00.000Z',
			opening: null,
			started: true,
		});
		expect(invoices[4]).toMatchObject({
			lastNumber: null,
			lastIssuedAt: null,
			started: false,
			opening: { lastNumber: 412, setByName: 'Ananya Das' },
		});
		const journals = view.standings.filter((row) => row.type === 'journal');
		expect(journals.map((row) => [row.gstRegistrationId, row.year])).toEqual([
			[null, '2025-26'],
			[null, '2026-27'],
			[null, '2027-28'],
		]);
		expect(view.registrations).toEqual([
			{ id: 'gst_wb', gstin: WB.gstin, stateCode: '19' },
			{ id: 'gst_mh', gstin: MH.gstin, stateCode: '27' },
		]);
		expect([view.administrator, view.openingConfirmed]).toEqual([true, null]);
	});

	it('counts a GST series for the company while it has no registration', async () => {
		const view = await setup({
			registrations: [],
			issued: { 'taxInvoice|company|2026-27': 7 },
		}).service.getNumbering();
		const invoices = view.standings.filter((row) => row.type === 'taxInvoice');
		expect(invoices.map((row) => [row.gstRegistrationId, row.nextNumber])).toEqual([
			[null, 'TI/25-26/000001'],
			[null, 'TI/26-27/000008'],
			[null, 'TI/27-28/000001'],
		]);
		// Nobody is asking: not an Administrator.
		expect(view.administrator).toBe(false);
	});

	it('has one row for a count that never restarts, printing the year of today, or the books year without a GST one', async () => {
		const never = { ...DEFAULT_DOCUMENT_NUMBERING.series.taxInvoice, reset: 'never' as const };
		const settings = { series: { ...DEFAULT_DOCUMENT_NUMBERING.series, taxInvoice: never } };
		const rows = async (options: Options) => {
			const view = await setup({
				settings,
				issued: { 'taxInvoice|gst_wb|all': 40 },
				...options,
			}).service.getNumbering();
			return {
				standings: view.standings
					.filter((row) => row.type === 'taxInvoice')
					.map((row) => [row.year, row.current, row.nextNumber]),
				row: view.rows.find((row) => row.type === 'taxInvoice'),
				challans: view.standings.filter((row) => row.type === 'creditNote').length,
			};
		};
		const usual = await rows({});
		expect(usual.standings).toEqual([['all', true, 'TI/26-27/000041']]);
		expect(usual.row).toMatchObject({ resetsEachYear: false, gst: true, locked: false, scope: 'gstRegistration' });
		// No GST year is installed for today: the never-ending count still shows, and a yearly GST series has no year to show.
		const without = await rows({ gstYears: [] });
		expect(without.standings).toEqual([['all', true, 'TI/26-27/000041']]);
		expect(without.row?.example).toMatch(/^TI\/26-27\/\d{6}$/);
		expect(without.challans).toBe(0);
	});

	it('shows the order row’s own year rule and which series are locked', async () => {
		const { service } = setup({
			settings: {
				order: { kind: 'financialYearSequence', prefix: 'SO', separator: '/', digits: 6 },
				lockedTypes: ['purchaseEntry'],
			},
		});
		const { rows } = await service.getNumbering();
		expect(rows.slice(0, 4).map((row) => [row.type, row.resetsEachYear, row.scope])).toEqual([
			['order', true, 'company'],
			['parcel', false, 'company'],
			['return', false, 'company'],
			['paymentRequest', false, 'company'],
		]);
		expect(rows[0]?.example).toMatch(/^SO\/26-27\/\d{6}$/);
		expect(rows.filter((row) => row.locked).map((row) => row.type)).toEqual(['purchaseEntry']);
	});

	it('names people by display name, else email, else user name, and nobody it can’t read', async () => {
		const people = {
			adm_named: { displayName: 'Ananya Das', email: 'a@example.test' },
			adm_mail: { displayName: '', email: 'b@example.test' },
			adm_login: { displayName: null, email: null, username: 'store-login' },
			adm_blank: { displayName: null, email: null, username: null },
		};
		const answered = async (by: string | null) => {
			const openingConfirmed = { answer: 'starts_at_one' as const, by, at: '2026-12-01T05:00:00.000Z' };
			return (await setup({ people, settings: { openingConfirmed } }).service.getNumbering()).openingConfirmed
				?.byName;
		};
		expect(await answered('adm_named')).toBe('Ananya Das');
		expect(await answered('adm_mail')).toBe('b@example.test');
		expect(await answered('adm_login')).toBe('store-login');
		for (const by of ['adm_blank', 'adm_gone', 'adm_unread', null]) expect(await answered(by)).toBeNull();
		// An opening number whose setter was not kept, and a service built without the people.
		const unsigned = setup({ openings: [opening({ setBy: null })] });
		const bare = setup({ openings: [opening()], bare: true });
		for (const { service } of [unsigned, bare]) {
			const shown = (await service.getNumbering(BOSS)).standings.find((row) => row.opening);
			expect(shown?.opening).toMatchObject({ lastNumber: 412, setByName: null });
		}
		expect((await bare.service.getNumbering(BOSS)).administrator).toBe(false);
	});
});

describe('saving the number formats', () => {
	it('is the Administrator’s alone', async () => {
		const { service, saved } = setup();
		const before = saved();
		for (const actor of ['adm_1', null])
			expect(await refusal(service.saveNumbering(written(before), actor))).toMatchObject({
				status: 403,
				issues: [expect.stringContaining('numbering_super_admin_only')],
			});
		expect(saved()).toBe(before);
	});

	it('names every field that can’t be saved, a locked series among them, and saves nothing', async () => {
		const { service, saved, logged } = setup({ settings: { lockedTypes: ['purchaseEntry'] } });
		const before = saved();
		const bad = written(before, {
			taxInvoice: { prefix: 'TAXINV', digits: 8 },
			purchaseEntry: { digits: 7 },
			journal: { includeFinancialYear: false },
			stockCount: { prefix: 'JV' },
		});
		const refused = await refusal(service.saveNumbering(bad, BOSS));
		expect(refused?.status).toBe(400);
		expect(refused?.issues).toEqual(
			expect.arrayContaining([
				'series.taxInvoice: too_long_for_gst',
				'series.purchaseEntry: locked_after_first_issue',
				'series.journal: repeats_each_year',
				'series.stockCount: prefix_clash',
			]),
		);
		expect(saved()).toBe(before);
		expect(logged).toEqual([]);
	});

	it('refuses a running order number that would start at or below one already printed (B-24)', async () => {
		const running = (start: number): OrderNumberFormat => ({
			kind: 'runningNumber',
			prefix: 'ST',
			digits: 5,
			start,
		});
		const made = setup({ highestOrder: 10_482, nextOrder: 1 });
		expect(await refusal(made.service.saveNumbering(written(made.saved(), {}, running(10_482)), BOSS))).toEqual({
			status: 400,
			issues: ['order: order_start_below_issued'],
		});
		expect(made.asked.peeked).toEqual([{ series: 'order', scope: 'company', year: 'all' }]);
		expect(made.asked.highest).toEqual([['order', 'company', 'ST']]);
		const next = await made.service.saveNumbering(written(made.saved(), {}, running(10_483)), BOSS);
		expect(next.settings.order).toEqual(running(10_483));
		// An order number that restarts each year has nothing to move back: the register is not asked.
		const yearly = setup({ highestOrder: 10_482 });
		const order: OrderNumberFormat = { kind: 'financialYearSequence', prefix: 'SO', separator: '/', digits: 6 };
		await yearly.service.saveNumbering(written(yearly.saved(), {}, order), BOSS);
		expect(yearly.asked).toEqual({ peeked: [], highest: [] });
	});

	it('keeps a paper invoice book’s prefix for the book: no series and no order number may take it', async () => {
		const { service, saved, logged } = setup({ paperBooks: ['HB/', 'HC/'] });
		const order: OrderNumberFormat = { kind: 'yearMonthRandom', prefix: 'HC', separator: '-', randomDigits: 6 };
		const series = { journal: { prefix: 'HB' }, stockCount: { prefix: 'HB2' } };
		expect(await refusal(service.saveNumbering(written(saved(), series, order), BOSS))).toEqual({
			status: 400,
			issues: [
				'series.journal: prefix_clash',
				'series.stockCount: not_unique_without_separators',
				'order: prefix_clash',
			],
		});
		expect(logged).toEqual([]);
		const typed = {
			type: 'journal' as const,
			format: { ...saved().series.journal, prefix: 'HB' },
			year: '2026-27',
		};
		expect((await service.previewSeries(typed)).problems).toEqual(['prefix_clash']);
	});

	it('saves who changed what, keeping the locks and the go-live answer as they are', async () => {
		const openingConfirmed = { answer: 'starts_at_one' as const, by: BOSS, at: '2026-12-01T05:00:00.000Z' };
		const { service, saved, logged } = setup({ settings: { lockedTypes: ['taxInvoice'], openingConfirmed } });
		const before = saved();
		const view = await service.saveNumbering(written(before, { journal: { prefix: 'JR' } }), BOSS);
		expect(view.settings).toMatchObject({
			revision: 4,
			updatedBy: BOSS,
			updatedAt: NOW.toISOString(),
			lockedTypes: ['taxInvoice'],
			openingConfirmed,
		});
		expect(view.rows.find((row) => row.type === 'journal')?.example).toMatch(/^JR\/26-27\/\d{6}$/);
		expect(logged).toHaveLength(1);
		expect(logged[0]).toMatchObject({
			action: 'orders.numbering',
			actorUserId: BOSS,
			metadata: {
				order: before.order,
				orderBefore: before.order,
				series: { journal: { before: { prefix: 'JV' }, after: { prefix: 'JR' } } },
			},
		});
		expect(Object.keys(logged[0]?.metadata['series'] as object)).toEqual(['journal']);
		// The same form sent again carries the revision it read: somebody else's save stands.
		expect(await refusal(service.saveNumbering(written(before, { journal: { prefix: 'JX' } }), BOSS))).toEqual({
			status: 409,
			issues: ['revision: stale_revision'],
		});
		expect(saved().series.journal.prefix).toBe('JR');
	});
});

describe('a format as it is typed', () => {
	it('shows the first number it would print this year and what the save would refuse, and saves nothing', async () => {
		const { service, saved, logged } = setup();
		const before = saved();
		const typed = (patch: Partial<SeriesFormat>) => ({ ...before.series.taxInvoice, ...patch });
		expect(await service.previewSeries({ type: 'taxInvoice', format: typed({ separator: '-' }) })).toEqual({
			example: 'TI-26-27-000001',
			problems: [],
		});
		expect(
			await service.previewSeries({ type: 'taxInvoice', format: typed({ prefix: 'TAXINV', digits: 8 }) }),
		).toEqual({
			example: 'TAXINV/26-27/00000001',
			problems: ['too_long_for_gst'],
		});
		expect(saved()).toBe(before);
		expect(logged).toEqual([]);
		// With no GST year installed for today, the example takes the books year.
		const preview = setup({ gstYears: [] }).service.previewSeries({ type: 'taxInvoice', format: typed({}) });
		expect((await preview).example).toBe('TI/26-27/000001');
	});
});

describe('the go-live answer (N6)', () => {
	it('is the Administrator’s alone, and "the opening numbers are right" needs one saved', async () => {
		const { service, saved } = setup();
		expect(await refusal(service.confirmOpening({ answer: 'starts_at_one', revision: 3 }, 'adm_1'))).toMatchObject({
			status: 403,
			issues: [expect.stringContaining('opening_number_super_admin_only')],
		});
		expect(await refusal(service.confirmOpening({ answer: 'opening_numbers', revision: 3 }, BOSS))).toEqual({
			status: 400,
			issues: ['answer: opening_numbers_none_saved'],
		});
		expect(saved().openingConfirmed).toBeNull();
	});

	it('is kept once with who and when: a second answer over the same reading is told the settings changed', async () => {
		const { service, saved, logged } = setup({
			openings: [opening()],
			people: { [BOSS]: { displayName: 'Ananya Das' } },
		});
		const view = await service.confirmOpening({ answer: 'opening_numbers', revision: 3 }, BOSS);
		const answer = { answer: 'opening_numbers', by: BOSS, at: NOW.toISOString() };
		expect(view.openingConfirmed).toEqual({ ...answer, byName: 'Ananya Das' });
		expect(saved()).toMatchObject({ openingConfirmed: answer, revision: 4 });
		expect(await refusal(service.confirmOpening({ answer: 'starts_at_one', revision: 3 }, BOSS))).toEqual({
			status: 409,
			issues: ['revision: stale_revision'],
		});
		expect(logged.map((entry) => [entry.action, entry.metadata])).toEqual([['orders.numbering.confirmed', answer]]);
	});
});

describe('an opening number (GL-3)', () => {
	const asked = (over: Partial<OpeningNumberWrite> = {}): OpeningNumberWrite => ({
		type: 'taxInvoice',
		gstRegistrationId: 'gst_wb',
		year: '2026-27',
		lastNumber: 412,
		note: 'From the earlier billing program',
		replaces: null,
		...over,
	});

	it('is set by the Administrator, and ours is the next number', async () => {
		const { service, openings, logged } = setup();
		expect(await refusal(service.setOpeningNumber(asked(), 'adm_1'))).toMatchObject({ status: 403 });
		expect(openings).toEqual([]);
		const kept = opening({ setAt: NOW.toISOString() });
		expect(await service.setOpeningNumber(asked(), BOSS)).toEqual({ opening: kept, nextNumber: 'TI/26-27/000413' });
		expect(openings).toEqual([kept]);
		expect(logged.map((entry) => [entry.action, entry.metadata])).toEqual([['orders.numbering.opening', kept]]);
		// A company series names no registration.
		const journal = asked({ type: 'journal', gstRegistrationId: null, lastNumber: 9 });
		expect(await service.setOpeningNumber(journal, BOSS)).toMatchObject({
			opening: { series: 'journal', scope: 'company' },
			nextNumber: 'JV/26-27/000010',
		});
	});

	it('is refused for a registration that isn’t the company’s, a year not open, or a count past the digits', async () => {
		const { service, openings } = setup();
		const why = async (over: Partial<OpeningNumberWrite>) =>
			(await refusal(service.setOpeningNumber(asked(over), BOSS)))?.issues[0];
		expect(await why({ gstRegistrationId: null })).toBe('lastNumber: registration_required');
		expect(await why({ gstRegistrationId: 'gst_gone' })).toBe('lastNumber: registration_unknown');
		expect(await why({ type: 'journal' })).toBe('lastNumber: registration_not_used');
		expect(await why({ year: '2023-24' })).toBe('lastNumber: opening_year_unknown');
		expect(await why({ lastNumber: 999_999 })).toBe('lastNumber: opening_number_too_long');
		expect(openings).toEqual([]);
	});

	it('is corrected only over the number its editor read, and never once the series has issued one', async () => {
		const { service, openings, logged } = setup({
			openings: [opening()],
			issued: { 'taxInvoice|gst_wb|2025-26': 88 },
		});
		expect(await refusal(service.setOpeningNumber(asked({ lastNumber: 500 }), BOSS))).toEqual({
			status: 409,
			issues: ['lastNumber: opening_already_set'],
		});
		expect(await refusal(service.setOpeningNumber(asked({ year: '2025-26' }), BOSS))).toEqual({
			status: 409,
			issues: ['year: series_already_issued'],
		});
		expect(logged).toEqual([]);
		const corrected = await service.setOpeningNumber(asked({ lastNumber: 400, replaces: 412 }), BOSS);
		expect(corrected.nextNumber).toBe('TI/26-27/000401');
		expect(openings.map((one) => one.lastNumber)).toEqual([400]);
	});

	it('for a count that never restarts prints the year of today, or the year as asked without a GST one', async () => {
		const never = { ...DEFAULT_DOCUMENT_NUMBERING.series.taxInvoice, reset: 'never' as const };
		const settings = { series: { ...DEFAULT_DOCUMENT_NUMBERING.series, taxInvoice: never } };
		const one = await setup({ settings }).service.setOpeningNumber(asked({ year: 'all' }), BOSS);
		expect(one).toMatchObject({ opening: { year: 'all' }, nextNumber: 'TI/26-27/000413' });
		const plain = { series: { ...settings.series, taxInvoice: { ...never, includeFinancialYear: false } } };
		const none = setup({ settings: plain, gstYears: [] });
		expect((await none.service.setOpeningNumber(asked({ year: 'all' }), BOSS)).nextNumber).toBe('TI/000413');
	});
});
