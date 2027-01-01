import { type ContentBlock, type Coupon, PriceZone, ZoneRule } from '@saha-textile/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ProductBuilderService } from '../src/catalog/product-builder.service';
import { momentAsKept, ShopPlanDateRecords } from '../src/date-rules/records-shop-plans';
import { LanguageStore } from '../src/languages/language-store';
import { ContentBlocksService } from '../src/media/content-blocks.service';
import { CouponsService } from '../src/orders-setup/coupons.service';
import { ZonesService } from '../src/orders-setup/zones.service';
import { dateRulesOver, refusedDay } from './date-rules-memory';

/** 10 in the morning of 26 December 2026 in India. */
const NOW = new Date('2026-12-26T04:30:00.000Z');
/** When these were saved the first time: long past now. */
const LONG_AGO = '2026-11-01T04:30:00.000Z';
const HALF_AN_HOUR_AGO = '2026-12-26T04:00:00.000Z';
const TWO_HOURS_AGO = '2026-12-26T02:30:00.000Z';
const NEW_YEAR = '2026-12-31T18:30:00.000Z';
const LAST_MINUTE_OF_JANUARY = '2027-01-31T18:29:00.000Z';

beforeEach(() => {
	vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
});
afterEach(() => {
	vi.useRealTimers();
});

it('the calendar of any of them reads limits that need no record', async () => {
	const { readers } = new ShopPlanDateRecords();
	expect(await Promise.all(Object.values(readers).map((reader) => reader.read({})))).toEqual(Array(30).fill({}));
});

describe('a coupon’s start and end', () => {
	const setup = () => {
		const stored = new Map<string, Coupon>();
		const repo = {
			findById: async (id: string) => stored.get(id) ?? null,
			save: async (coupon: Coupon) => (stored.set(coupon.id, coupon), coupon),
			setEnabled: async (ids: string[], enabled: boolean) => {
				for (const id of ids) stored.set(id, { ...(stored.get(id) as Coupon), enabled });
				return ids;
			},
		};
		return { service: new CouponsService(repo as never, null, undefined, null, dateRulesOver()), stored };
	};
	const write = (over: Record<string, unknown> = {}) =>
		({
			code: 'TEN',
			title: 'Ten off',
			kind: 'percentOff',
			value: 10,
			validFrom: null,
			validUntil: null,
			...over,
		}) as never;

	it('start from now on, end ahead, after the start and within the planning horizon', async () => {
		const { service } = setup();
		const sent = (validFrom: string | null, validUntil: string | null) =>
			refusedDay(service.create(write({ validFrom, validUntil }), 'adm'));
		expect(await sent(null, null)).toBe('taken');
		// "Now" may be some minutes old by the time the form is sent.
		expect(await sent(HALF_AN_HOUR_AGO, LAST_MINUTE_OF_JANUARY)).toBe('taken');
		expect(await sent(TWO_HOURS_AGO, null)).toMatchObject({ code: 'date_before_now', path: 'validFrom' });
		expect(await sent(null, HALF_AN_HOUR_AGO)).toMatchObject({ code: 'date_before_now', path: 'validUntil' });
		expect(await sent(LAST_MINUTE_OF_JANUARY, NEW_YEAR)).toMatchObject({
			code: 'date_before_start',
			path: 'validUntil',
		});
		expect(await sent(null, '2099-01-01T00:00:00.000Z')).toMatchObject({
			code: 'date_beyond_horizon',
			path: 'validUntil',
		});
	});

	it('is one moment, however a script writes it', async () => {
		const { service } = setup();
		// 6 pm in India: 12:30 in UTC. Kept as sent, it would have held until 6 pm in UTC.
		const made = await service.create(
			write({ validFrom: '2026-12-27T00:00+05:30', validUntil: '2026-12-27T18:00:00+05:30' }),
			null,
		);
		expect([made.validFrom, made.validUntil]).toEqual(['2026-12-26T18:30:00.000Z', '2026-12-27T12:30:00.000Z']);
		expect(momentAsKept(null)).toBeNull();
	});

	it('a coupon that began long ago is edited, and switched off and on, with the days it has', async () => {
		const { service, stored } = setup();
		const made = await service.create(write(), 'adm');
		stored.set(made.id, { ...made, validFrom: LONG_AGO, validUntil: HALF_AN_HOUR_AGO });
		const update = (over: Record<string, unknown>) =>
			refusedDay(
				service.update(
					made.id,
					write({ validFrom: LONG_AGO, validUntil: HALF_AN_HOUR_AGO, revision: 0, ...over }),
					'adm',
				),
			);
		expect(await update({ title: 'Ten per cent off' })).toBe('taken');
		await service.setEnabled(made.id, false, 'adm');
		await service.setEnabled(made.id, true, 'adm');
		expect(stored.get(made.id)).toMatchObject({ enabled: true, validFrom: LONG_AGO, validUntil: HALF_AN_HOUR_AGO });
		// A new end is judged, though the start stays: the coupon goes on until then.
		expect(await update({ validUntil: TWO_HOURS_AGO })).toMatchObject({
			code: 'date_before_now',
			path: 'validUntil',
		});
		expect(await update({ validUntil: LAST_MINUTE_OF_JANUARY })).toBe('taken');
		// A start moved past the end that stays is told at the start.
		expect(
			await update({ validFrom: '2027-03-01T04:30:00.000Z', validUntil: LAST_MINUTE_OF_JANUARY }),
		).toMatchObject({
			code: 'date_after_end',
			path: 'validFrom',
		});
	});
});

describe('the days of a price zone’s rule', () => {
	const rule = (id: string, validFrom: string | null, validUntil: string | null) =>
		ZoneRule.parse({
			id,
			scope: { tier: 'allProducts' },
			price: { kind: 'percentOffBase', base: 'regularSelling', percent: 20 },
			validFrom,
			validUntil,
		});
	const old = rule('r_old', LONG_AGO, TWO_HOURS_AGO);
	const zone = PriceZone.parse({ id: 'zone_w', code: 'WHOLESALE', name: 'Wholesale', status: 'live', rules: [old] });
	const save = vi.fn(async (row: PriceZone) => row);
	const service = new ZonesService(
		{ findById: async () => zone, save } as never,
		{ countByZone: async () => 0 } as never,
		null,
		dateRulesOver(),
	);
	const write = (...rules: ZoneRule[]) => ({
		code: 'WHOLESALE',
		name: 'Wholesale',
		description: '',
		rules,
		revision: 0,
	});

	it('are judged for each rule that is new or changed, and named by its place in the list', async () => {
		const update = (...rules: ZoneRule[]) => refusedDay(service.update('zone_w', write(...rules) as never, 'adm'));
		expect(await update(old, rule('r_new', null, LAST_MINUTE_OF_JANUARY))).toBe('taken');
		expect(await update(old, rule('r_new', TWO_HOURS_AGO, null))).toMatchObject({
			code: 'date_before_now',
			path: 'rules.1.validFrom',
		});
		expect(await update(rule('r_old', LONG_AGO, HALF_AN_HOUR_AGO))).toMatchObject({
			code: 'date_before_now',
			path: 'rules.0.validUntil',
		});
		expect(await update(rule('r_old', LONG_AGO, LAST_MINUTE_OF_JANUARY))).toBe('taken');
		expect(await update(rule('r_old', NEW_YEAR, NEW_YEAR))).toMatchObject({ code: 'date_before_start' });
	});

	it('are judged in a new zone too, and kept as one moment however they were sent', async () => {
		expect(await refusedDay(service.create(write(rule('r_1', TWO_HOURS_AGO, null)) as never, 'adm'))).toMatchObject(
			{ code: 'date_before_now', path: 'rules.0.validFrom' },
		);
		const made = await service.create(write(rule('r_1', null, '2027-01-31T23:59+05:30')) as never, 'adm');
		expect(made.rules[0]?.validUntil).toBe(LAST_MINUTE_OF_JANUARY);
	});
});

describe('the days a set is sold on', () => {
	const kit = {
		id: 'prd_kit',
		slug: 'kit',
		type: 'bundle',
		status: 'live',
		lowStockThreshold: null,
		media: { gallery: [] },
	};
	const setup = (saleWindow: unknown = null) => {
		const save = vi.fn(async (row: unknown) => row);
		const service = new ProductBuilderService(
			{
				getProduct: async () => kit,
				inTransaction: async (work: () => Promise<void>) => work(),
				askForSets: async () => undefined,
				record: async () => undefined,
			} as never,
			{} as never,
			{} as never,
			LanguageStore.fixed(['en', 'bn']),
			null,
			{ findByProductId: async () => (saleWindow ? { id: 'bnd_1', saleWindow } : null), save } as never,
			null,
			null,
			null,
			dateRulesOver(),
		);
		const write = (window: unknown) =>
			service.saveBundle(
				'kit',
				{
					levels: [],
					extras: [],
					pricing: {
						methodId: 'bpm_pieces_added_up',
						params: {},
						rules: [],
						combine: 'all',
						capAtSeparately: false,
						roundTo: 'one',
					},
					saleWindow: window,
					styledPhoto: null,
					dearerReason: null,
				} as never,
				'adm',
			);
		return { write };
	};

	it('are whole days in India, from today on, the last one until 11:59 pm', async () => {
		const { write } = setup();
		const saved = await write({ from: HALF_AN_HOUR_AGO, to: '2027-01-31T06:00:00.000Z' });
		expect(saved.saleWindow).toEqual({ from: '2026-12-25T18:30:00.000Z', to: LAST_MINUTE_OF_JANUARY });
		expect((await write(null)).saleWindow).toBeNull();
		expect((await write({ from: null, to: null })).saleWindow).toEqual({ from: null, to: null });
		// Sold today only.
		expect(await refusedDay(write({ from: TWO_HOURS_AGO, to: HALF_AN_HOUR_AGO }))).toBe('taken');
	});

	it('refuse a day gone by and an end before the start, and leave the days a set has', async () => {
		const { write } = setup();
		expect(await refusedDay(write({ from: LONG_AGO, to: null }))).toMatchObject({
			code: 'date_before_now',
			path: 'saleWindow.from',
			first: '2026-12-26',
		});
		expect(await refusedDay(write({ from: LAST_MINUTE_OF_JANUARY, to: NEW_YEAR }))).toMatchObject({
			code: 'date_before_start',
			path: 'saleWindow.to',
		});
		const running = setup({ from: LONG_AGO, to: LONG_AGO });
		expect(await refusedDay(running.write({ from: LONG_AGO, to: LONG_AGO }))).toBe('taken');
		expect(await refusedDay(running.write({ from: LONG_AGO, to: LAST_MINUTE_OF_JANUARY }))).toBe('taken');
	});
});

describe('when a banner shows', () => {
	const input = (startsAt: string | null, endsAt: string | null) =>
		({
			ownerType: 'home',
			ownerId: null,
			position: 'hero',
			slot: 'main',
			images: { desktop: 'm1', tablet: null, phone: null },
			containsText: false,
			localeImages: {},
			heading: {},
			subheading: {},
			ctaLabel: {},
			link: null,
			alt: {},
			status: 'draft',
			startsAt,
			endsAt,
			expectedUpdatedAt: null,
		}) as never;
	const setup = (existing: Partial<ContentBlock> | null = null) =>
		new ContentBlocksService(
			{ findByKey: async () => existing, save: async () => undefined } as never,
			{
				findManyByIds: async () => [{ id: 'm1', purpose: 'banner', processing: { state: 'ready' } }],
			} as never,
			{} as never,
			{} as never,
			LanguageStore.fixed(['en', 'bn']),
			dateRulesOver(),
		);

	it('starts from now on and ends after it; a banner already showing keeps its start', async () => {
		const sent = (service: ContentBlocksService, startsAt: string | null, endsAt: string | null) =>
			refusedDay(service.upsert(input(startsAt, endsAt), null));
		expect(await sent(setup(), NEW_YEAR, LAST_MINUTE_OF_JANUARY)).toBe('taken');
		expect(await sent(setup(), TWO_HOURS_AGO, null)).toMatchObject({ code: 'date_before_now', path: 'startsAt' });
		expect(await sent(setup(), null, TWO_HOURS_AGO)).toMatchObject({ code: 'date_before_now', path: 'endsAt' });
		const showing = setup({ id: 'cbk_1', startsAt: LONG_AGO, endsAt: null });
		expect(await sent(showing, LONG_AGO, LAST_MINUTE_OF_JANUARY)).toBe('taken');
		expect(await sent(showing, LONG_AGO, HALF_AN_HOUR_AGO)).toMatchObject({
			code: 'date_before_now',
			path: 'endsAt',
		});
	});
});
