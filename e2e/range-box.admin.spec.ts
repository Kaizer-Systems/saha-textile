import { expect, test, type Locator, type Page } from '@playwright/test';

import { AdminApi, ensureBooksFrom, ensureShopMakesTaxInvoices, type Json } from './business-setup';
import { ensureHomeBanners, withDatabase } from './database';
import { calendar, dayCell, indianDay, openCalendar, pickRange, shownRange, tamperRange } from './date-box';
import { HOME_LOCK_WAIT_MS, holdHome } from './home-lock';
import { ADMIN, ADMIN_STATE, API_URL } from './support';

/**
 * One box for a from and an until (date rules, Part 9), on every page that has it, from the page to the API: the two
 * days are picked with two clicks and never typed; the page's HTML changed by hand changes nothing that is sent; and a
 * script that skips the page is refused by the same rule, as it is saved or, where a draft may hold any days, as the
 * draft goes live. A sale's box is in `date-rules.admin.spec.ts`, and an automatic reply's in `inbox.admin.spec.ts`,
 * where Gmail is answered.
 */

const run = Date.now().toString(36);
const INDIA_MS = 330 * 60_000;
const [today, yesterday, tomorrow] = [indianDay(), indianDay(-1), indianDay(1)];
/** The two days picked in a plan, and in a list of what has happened. */
const PLANNED: Range = [indianDay(2), indianDay(9)];
const PAST: Range = [indianDay(-5), indianDay(-2)];
/** What a changed page is made to say. */
const TYPED = shownRange(indianDay(700), indianDay(900));
const BEYOND = indianDay(900);
const SET = 'prd_936';

type Range = [from: string, to: string];
type Answer = { status: number; body: unknown };

/** What a page sends, and where. */
interface Sent {
	method: 'POST' | 'PUT';
	path: string;
	body: Json;
}

interface RangeForm {
	what: string;
	/** The address it is sent to, after the API's own. */
	path: RegExp;
	open: (
		page: Page,
		api: AdminApi,
	) => Promise<{
		box: string;
		save: () => Promise<unknown>;
		/** Puts back what other specs read. */
		done?: () => Promise<unknown>;
	}>;
	/** What holds the two in what is sent, and their names there. */
	holder: (body: Json) => unknown;
	names: [from: string, to: string];
	/** They are sent as moments, not as days. */
	moments?: boolean;
	/** No day is shut: none may be too early or too late. */
	free?: boolean;
	/** A day that can't be the first one, near today. */
	shut?: string;
	/** Two days a script is refused, each pair with why. */
	refused: [range: Range, why: string][];
	/** Saves what a script sends as a draft, and asks for it to go live: where its days are judged. */
	judge?: (api: AdminApi, sent: Sent) => Promise<Answer>;
	/** The same with the days that were picked, which must be taken; `false`: this one is not put in force here. */
	taken?: false;
}

const pathOf = (url: string): string => url.slice(API_URL.length).replace(/\?.*$/, '');
/** India's day of what is sent, a day or a moment. */
const dayOf = (at: unknown): string =>
	String(at).length === 10 ? String(at) : new Date(Date.parse(String(at)) + INDIA_MS).toISOString().slice(0, 10);

const button = (page: Page, name: string): Locator => page.getByRole('button', { name, exact: true });

/** The same request with two other days in it. */
function withDays({ holder, names, moments }: RangeForm, sent: Sent, range: Range): Sent {
	const body = structuredClone(sent.body);
	const held = holder(body) as Record<string, unknown>;
	for (const [at, name] of names.entries()) held[name] = moments ? `${range[at]}T05:30:00.000Z` : range[at];
	return { ...sent, body };
}

const PLAN_REFUSED: RangeForm['refused'] = [
	[[yesterday, indianDay(9)], 'date_before_now'],
	[[indianDay(2), BEYOND], 'date_beyond_horizon'],
	[[indianDay(9), indianDay(2)], 'date_before_start'],
];

/* ------------------------------------------------------------ what the pages need */

/** A commission rule set of this case's own: 1% on what is sold between two days. */
async function commissionRules(api: AdminApi, what: string): Promise<string> {
	const { ruleSet } = await api.ok<{ ruleSet: { id: string; revision: number } }>(
		'POST',
		'/admin/commission/rule-sets',
		{ name: `${what} ${run}` },
	);
	const { id, revision } = ruleSet;
	const when = {
		kind: 'group',
		id: 'when-1',
		join: 'all',
		items: [{ kind: 'condition', id: 'sold-1', field: 'month.saleDate', op: 'between', value: PAST }],
	};
	const result = (at: string, earns: Json) => ({ kind: 'result', id: at, result: earns });
	const node = {
		kind: 'if',
		id: 'if-1',
		when,
		then: result('then-1', { kind: 'percent', percent: 1, pay: { after: 'saleMonth' } }),
		otherwise: result('else-1', { kind: 'nothing' }),
	};
	await api.ok('PUT', `/admin/commission/rule-sets/${id}`, {
		name: `${what} ${run}`,
		draft: { steps: [{ id: 'step-1', node }] },
		revision,
	});
	return id;
}

/** Saves the working copy a script sends, and asks for it to go in force. */
async function activated(api: AdminApi, { path, body }: Sent): Promise<Answer> {
	const { ruleSet } = await api.ok<{ ruleSet: { revision: number } }>('GET', path);
	const saved = await api.ok<{ ruleSet: { revision: number } }>('PUT', path, { ...body, revision: ruleSet.revision });
	return api.try('POST', `${path}/activate`, { revision: saved.ruleSet.revision });
}

const SECTION = {
	schemaVersion: 1,
	hidden: false,
	screens: { phone: true, tablet: true, computer: true },
	languages: 'all',
	from: null,
	until: null,
	look: { spaceAbove: 'none', spaceBelow: 'm', width: 'page', align: 'start', background: 'none' },
	block: null,
};
const NEWS = { ...SECTION, id: 'news', type: 'newsletter', title: { en: 'Join the list' }, subtitle: {} };
const HERO = {
	...SECTION,
	id: 'hero',
	type: 'banner_arrangement',
	arrangement: 'hero_full',
	phoneSides: 'below_side_by_side',
	pieces: [
		{
			name: 'main',
			pictures: [
				{
					images: { desktop: 'med_e2e_range', tablet: null, phone: null },
					localeImages: {},
					versions: {},
					containsText: false,
					heading: { en: 'Handloom' },
					subheading: {},
					ctaLabel: {},
					spot: 'middle_start',
					ink: 'brand_dark',
					backing: 'none',
					link: { href: '/collections', external: false },
					alt: { en: 'Handloom sarees' },
					decorative: false,
					from: null,
					until: null,
				},
			],
			slider: { seconds: 15, controls: 'bottom_center', after: 'loop' },
		},
	],
};

/** A layout of Home with this one section, laid in the database. It never goes live. */
async function layout(id: string, section: Json): Promise<{ done: () => Promise<unknown> }> {
	const [_id, revision, now] = [`lay_e2e_${id}`, `rev_e2e_${id}`, new Date()];
	await withDatabase(async (db) => {
		await db.collection('pageLayouts').insertOne({
			_id: _id as never,
			pageType: 'home',
			target: 'page',
			name: `e2e ${id}`,
			template: null,
			draftRevisionId: revision,
			lastLiveRevisionId: null,
			revisionCount: 1,
			reviewRequest: null,
			createdAt: now,
			updatedAt: now,
			updatedBy: null,
		});
		await db.collection('pageLayoutRevisions').insertOne({
			_id: revision as never,
			layoutId: _id,
			number: 1,
			sections: [section],
			assetIds: [],
			createdAt: now,
			createdBy: null,
			wentLiveAt: null,
		});
	});
	return {
		done: () =>
			withDatabase(async (db) => {
				await db.collection('pageLayoutRevisions').deleteMany({ layoutId: _id });
				await db.collection('pageLayouts').deleteOne({ _id: _id as never });
			}),
	};
}

/**
 * Saves the layout a script sends, and asks for it to go live. The refusal names the section and which of its days;
 * the checks beside Go Live say why.
 */
async function wentLive(api: AdminApi, { path, body }: Sent): Promise<Answer> {
	const at = path.replace(/\/draft$/, '');
	const { draft } = await api.ok<{ draft: { id: string } }>('GET', at);
	const saved = await api.try('PUT', path, { ...body, expectedDraftId: draft.id });
	// A picture that stops before it starts is no draft either.
	if (saved.status === 400) return saved;
	expect(saved.status, JSON.stringify(saved.body).slice(0, 300)).toBeLessThan(300);
	const expectedDraftId = (saved.body as { draft: { id: string } }).draft.id;
	const { status, body: refusal } = await api.try('POST', `${at}/go-live`, { expectedDraftId });
	expect(JSON.stringify(refusal)).toContain('"code":"show_days"');
	return { status, body: await api.ok('GET', `${at}/go-live`) };
}
/** Its days are judged by the plan's rule, each named by its reason. */
const SHOWN_REFUSED = PLAN_REFUSED.map(([range, why]): [Range, string] => [
	range,
	`"why":"${why.replace('date_', '')}"`,
]);

const templateCode = `RS-E2E-${run.toUpperCase()}`;

/* ------------------------------------------------------------ the forms */

const FORMS: RangeForm[] = [
	{
		what: 'A coupon’s days',
		path: /^\/admin\/coupons\/[^/]+$/,
		open: async (page, api) => {
			const { id } = await api.ok('POST', '/admin/coupons', {
				code: `RANGE${run}`.toUpperCase(),
				title: 'Ten off',
				kind: 'percentOff',
				value: 10,
				usesPerCustomer: null,
				combines: true,
			});
			await page.goto(`${ADMIN}/coupon/edit/${id}`);
			await page.getByRole('link', { name: 'Dates and limits' }).click();
			return { box: '#cpn_window', save: () => button(page, 'Save as draft').click() };
		},
		holder: (body) => body,
		names: ['validFrom', 'validUntil'],
		moments: true,
		shut: yesterday,
		refused: [...PLAN_REFUSED.slice(0, 2), [[indianDay(9), indianDay(2)], 'ends_before_start']],
	},
	{
		what: 'The days of a price zone’s rule',
		path: /^\/admin\/zones\/[^/]+$/,
		open: async (page, api) => {
			const { id } = await api.ok('POST', '/admin/zones', {
				code: `RANGE${run}`.toUpperCase(),
				name: `Range ${run}`,
				description: '',
				rules: [
					{
						id: 'r1',
						name: '10% off everything',
						enabled: true,
						scope: { tier: 'allProducts' },
						when: null,
						price: { kind: 'percentOffBase', base: 'regularSelling', percent: 10 },
						rounding: 'none',
						floorINR: null,
						ceilingINR: null,
						minQuantityPerLine: null,
						validFrom: null,
						validUntil: null,
					},
				],
			});
			await page.goto(`${ADMIN}/zones/${id}`);
			return { box: '#zone_window_r1', save: () => button(page, 'Save').click() };
		},
		holder: (body) => (body['rules'] as Json[])[0],
		names: ['validFrom', 'validUntil'],
		moments: true,
		shut: yesterday,
		refused: PLAN_REFUSED,
	},
	{
		what: 'A banner’s days on the home page',
		path: /^\/admin\/content-blocks$/,
		open: async (page) => {
			test.setTimeout(HOME_LOCK_WAIT_MS + 90_000);
			const release = await holdHome('change');
			const putBack = await ensureHomeBanners().catch((error: unknown) => {
				release();
				throw error;
			});
			const done = () => putBack().finally(release);
			await page
				.goto(`${ADMIN}/home-banners`)
				.catch((error: unknown) => done().then(() => Promise.reject(error)));
			return { box: '#item_1_days', save: () => page.locator('#item_1_save').click(), done };
		},
		holder: (body) => body,
		names: ['startsAt', 'endsAt'],
		moments: true,
		shut: yesterday,
		refused: [...PLAN_REFUSED.slice(0, 2), [[indianDay(9), indianDay(2)], 'banner_ends_before_start']],
	},
	{
		what: 'The days a section of a page shows',
		path: /^\/admin\/page-builder\/layouts\/[^/]+\/draft$/,
		open: async (page) => {
			const { done } = await layout(`range_section_${run}`, NEWS);
			await page.goto(`${ADMIN}/page-builder/home/layouts/lay_e2e_range_section_${run}`);
			await page.locator('#pb_tab_look').click();
			// It saves by itself, after each change: here of its title, on the other tab.
			const save = async () => {
				await page.locator('#pb_tab_content').click();
				await changed(page.locator('#pb_title'), 'Join our list');
			};
			return { box: '#pb_days', save, done };
		},
		holder: (body) => (body['sections'] as Json[])[0],
		names: ['from', 'until'],
		moments: true,
		shut: yesterday,
		refused: SHOWN_REFUSED,
		judge: wentLive,
		taken: false,
	},
	{
		what: 'The days a picture of a page shows',
		path: /^\/admin\/page-builder\/layouts\/[^/]+\/draft$/,
		open: async (page) => {
			const { done } = await layout(`range_picture_${run}`, HERO);
			await page.goto(`${ADMIN}/page-builder/home/layouts/lay_e2e_range_picture_${run}`);
			await page.locator('.pb-picture-open').first().click();
			return { box: '#pb_pic_days', save: () => page.locator('#pb_picture_done').click(), done };
		},
		holder: (body) => (body as unknown as { sections: (typeof HERO)[] }).sections[0]?.pieces[0]?.pictures[0],
		names: ['from', 'until'],
		moments: true,
		shut: yesterday,
		refused: [
			...SHOWN_REFUSED.slice(0, 2),
			[[indianDay(9), indianDay(2)], 'a picture must stop showing after it starts'],
		],
		judge: wentLive,
		taken: false,
	},
	{
		what: 'The days a set is sold',
		path: /^\/admin\/catalog\/products\/[^/]+\/bundle\/build$/,
		open: async (page) => {
			const kept = await withDatabase((db) => db.collection('productBundles').findOne({ productId: SET }));
			await page.goto(`${ADMIN}/product/bundle/${SET}`);
			await page.locator('.nav-tabs').getByText('Details', { exact: true }).click();
			return {
				box: '#bundle_window',
				save: () => button(page, 'Save').click(),
				// The shop's own specs buy this set.
				done: () =>
					withDatabase(async (db) => {
						if (kept) await db.collection('productBundles').replaceOne({ _id: kept._id }, kept);
					}),
			};
		},
		holder: (body) => body['saleWindow'],
		names: ['from', 'to'],
		moments: true,
		shut: yesterday,
		refused: PLAN_REFUSED,
	},
	{
		what: 'The days a commission rule set is in force',
		path: /^\/admin\/commission\/rule-sets\/[^/]+$/,
		open: async (page, api) => {
			const id = await commissionRules(api, 'In force');
			await page.goto(`${ADMIN}/setting/commission-rules/${id}`);
			return { box: '#scm_in_force', save: () => page.locator('#scm_save_draft').click() };
		},
		holder: (body) => (body['draft'] as Json)['inForce'],
		names: ['from', 'to'],
		refused: [
			[[indianDay(2), BEYOND], 'date_beyond_horizon'],
			[[indianDay(9), indianDay(2)], 'in_force_backwards'],
		],
		judge: activated,
	},
	{
		what: 'The days a commission rule asks a sale to lie between',
		path: /^\/admin\/commission\/rule-sets\/[^/]+$/,
		open: async (page, api) => {
			const id = await commissionRules(api, 'Sold between');
			await page.goto(`${ADMIN}/setting/commission-rules/${id}`);
			return { box: '#sold-1_days', save: () => page.locator('#scm_save_draft').click() };
		},
		holder: (body) => {
			const [step] = (body['draft'] as { steps: { node: { when: { items: Json[] } } }[] }).steps;
			return step?.node.when.items[0]?.['value'];
		},
		names: ['0', '1'],
		free: true,
		refused: [[[indianDay(9), indianDay(2)], 'condition_impossible']],
		judge: activated,
	},
	{
		what: 'The days of a festival season',
		path: /^\/admin\/insights\/settings$/,
		open: async (page, api) => {
			const saved = async () =>
				(await api.ok<{ settings: Json & { seasons: Json[] } }>('GET', '/admin/insights/access')).settings;
			const before = await saved();
			await page.goto(`${ADMIN}/setting/insights`);
			await page.locator('#ins_season_add').click();
			const at = before.seasons.length;
			await changed(page.locator(`#ins_season_name_${at}`), `Range ${run}`);
			return {
				box: `#ins_season_days_${at}`,
				save: () => page.locator('#ins_settings_save').click(),
				done: async () =>
					api.ok('PUT', '/admin/insights/settings', { ...before, revision: (await saved())['revision'] }),
			};
		},
		holder: (body) => (body['seasons'] as Json[]).at(-1),
		names: ['from', 'to'],
		refused: [
			[[indianDay(890), BEYOND], 'date_beyond_horizon'],
			[[indianDay(9), indianDay(2)], 'must not end before it starts'],
			[[indianDay(2), indianDay(500)], 'at most a year'],
		],
	},
	{
		what: 'The days offer SMS hours are in force',
		path: /^\/admin\/offer-sms-hours$/,
		open: async (page, api) => {
			type Rule = { key: string; country: string | null; season: string | null };
			type Row = { rule: Rule; state: string; canChange: boolean };
			const { rows } = await api.ok<{ rows: Row[] }>('GET', '/admin/offer-sms-hours');
			const own = rows.find(
				({ rule, state, canChange }) =>
					canChange && state === 'in_force' && rule.season === null && rule.country && rule.country !== 'IN',
			);
			expect(own, 'a country with hours all year round').toBeTruthy();
			await page.goto(`${ADMIN}/setting/offer-sms-hours`);
			await page.locator(`#sms_hours_change_${own?.rule.key}`).click();
			return { box: '#h_days', save: () => page.locator('#h_save').click() };
		},
		holder: (body) => body,
		names: ['from', 'to'],
		shut: yesterday,
		refused: [
			[[yesterday, indianDay(9)], 'starts_in_past'],
			[[indianDay(9), indianDay(2)], 'ends_before_start'],
		],
	},
	{
		what: 'The days an entry of the law’s lists holds',
		path: /^\/admin\/accounts\/templates\/[^/]+\/draft$/,
		open: async (page, api) => {
			await api.ok('POST', '/admin/accounts/templates', {
				code: templateCode,
				kind: 'taxRules',
				name: `Range ${run}`,
				appliesTo: { all: true, kinds: [] },
				list: 'lawValues',
			});
			await page.goto(`${ADMIN}/setting/accounts-templates/rules/${templateCode}`);
			await page.locator('#rs_add').click();
			return { box: '#rs_in_force', save: () => page.locator('#rs_save').click() };
		},
		holder: (body) => (body['content'] as { entries: Json[] }).entries[0],
		names: ['from', 'to'],
		free: true,
		refused: [[[indianDay(9), indianDay(2)], 'template_entry_dates']],
		judge: async (api, { path, body }) => {
			const template = path.replace(/\/draft$/, '');
			const { updatedAt } = await api.ok('GET', template);
			const saved = await api.ok('PUT', path, { ...body, expectedUpdatedAt: updatedAt });
			return api.try('POST', `${template}/publish`, { expectedUpdatedAt: saved['updatedAt'] });
		},
		// Published, it would be one more of the law's lists for every spec after this one.
		taken: false,
	},
	{
		what: 'The days an entry comes back every month',
		path: /^\/admin\/accounts\/assets\/recurring$/,
		open: async (page) => {
			await page.goto(`${ADMIN}/accounts/recurring`);
			await page.locator('#recurring_add').click();
			const popup = page.locator('.modal-content');
			await popup.locator('#rec_what').fill(`Range ${run}`);
			for (const list of ['Ledger', 'Location']) {
				const choice = popup.locator('tbody tr').first().getByRole('combobox', { name: list });
				await expect(choice.locator('option').nth(1)).toBeAttached();
				await choice.selectOption({ index: 1 });
			}
			return { box: '#rec_days', save: () => popup.locator('#rec_save').click() };
		},
		holder: (body) => body,
		names: ['startOn', 'endOn'],
		shut: yesterday,
		refused: [
			[[yesterday, indianDay(9)], 'date_before_now'],
			[[indianDay(9), indianDay(2)], 'recurring_ends_before_start'],
		],
	},
];

/** Types into a box that is read as it is left. */
async function changed(input: Locator, text: string): Promise<void> {
	await input.fill(text);
	await input.blur();
}

/** The keyboard types nothing into the box, which goes on saying what it said. */
async function typesNothing(page: Page, box: Locator): Promise<void> {
	const shown = ((await box.textContent()) ?? '').trim();
	await box.focus();
	await page.keyboard.type('09112027');
	await expect(box).toHaveText(shown);
	await expect(calendar(page)).toHaveCount(0);
}

/** Both times stand on one line, beside the box or under it. */
async function timesTogether(page: Page, id: string): Promise<void> {
	const tops = await page
		.locator(`${id}_from_time, ${id}_to_time`)
		.evaluateAll((lists) => lists.map((list) => Math.round(list.getBoundingClientRect().top)));
	expect(new Set(tops).size, 'lines the times stand on').toBeLessThanOrEqual(1);
}

/** The open menu is as wide as its calendar: the limits above it make it no wider. */
async function menuFits(page: Page, box: Locator, limits = true): Promise<void> {
	await openCalendar(page, box, limits);
	const widthOf = (part: string) =>
		calendar(page)
			.locator(part)
			.first()
			.evaluate((drawn) => drawn.getBoundingClientRect().width);
	expect((await widthOf('ngb-datepicker')) - (await widthOf('.ngb-dp-week'))).toBeLessThan(16);
	await page.keyboard.press('Escape');
	await expect(calendar(page)).toHaveCount(0);
}

test.use({ storageState: ADMIN_STATE });

test.describe('One box for a from and an until', () => {
	test.setTimeout(90_000);
	let api: AdminApi;

	test.beforeAll(async ({ browser }) => {
		const context = await browser.newContext({ storageState: ADMIN_STATE });
		try {
			const setup = new AdminApi(context.request);
			await ensureShopMakesTaxInvoices(setup);
			// The books of these cases hold last month, so a list has days to choose from on the first of a month too.
			await ensureBooksFrom(setup, `${indianDay(-Number(today.slice(8))).slice(0, 7)}-01`);
		} finally {
			await context.close();
		}
	});
	test.beforeEach(({ page }) => {
		api = new AdminApi(page.request);
	});

	for (const form of FORMS) {
		test(`${form.what}: picked with two clicks, unmoved by a changed page, and refused from a script`, async ({
			page,
		}) => {
			// What the page sends is kept from the API: the script sends it instead, each time with other days.
			let last: Sent | null = null;
			await page.route(
				(url) => url.href.startsWith(API_URL) && form.path.test(pathOf(url.href)),
				async (route) => {
					const request = route.request();
					const method = request.method();
					if (method !== 'POST' && method !== 'PUT') return route.fallback();
					last = { method, path: pathOf(request.url()), body: request.postDataJSON() as Json };
					return route.abort();
				},
			);
			const { box: id, save, done } = await form.open(page, api);
			try {
				const box = page.locator(id);
				await expect(box).toBeVisible();
				await typesNothing(page, box);
				await menuFits(page, box, !form.free);
				await pickRange(page, box, ...PLANNED, !form.free);
				await timesTogether(page, id);
				await tamperRange(page, box, form.shut ?? null, TYPED);

				last = null;
				await save();
				await expect.poll(() => last).not.toBeNull();
				const sent = last as unknown as Sent;
				const held = form.holder(sent.body) as Record<string, unknown>;
				expect(
					form.names.map((name) => dayOf(held[name])),
					'the days the page sends',
				).toEqual(PLANNED);
				// The page is left: it would go on trying to save.
				await page.goto('about:blank');

				const judge = form.judge ?? ((by, { method, path, body }) => by.try(method, path, body));
				for (const [range, why] of form.refused) {
					const answer = await judge(api, withDays(form, sent, range));
					expect(JSON.stringify(answer.body), `${range.join(' – ')} is refused`).toContain(why);
					// A rule set that isn't whole is answered with what is missing, not with an error.
					expect(answer.status === 400 || (answer.body as Json)['outcome'] === 'invalid').toBe(true);
				}
				// The same request as the page made it is taken: the days alone were refused, and nothing was saved before.
				if (form.taken === false) return;
				const taken = await judge(api, sent);
				expect(taken.status, JSON.stringify(taken.body)).toBeLessThan(300);
				expect((taken.body as Json)['outcome'] ?? 'activated').toBe('activated');
			} finally {
				await done?.();
			}
		});
	}

	/** The lists of what has happened between two days: the days go in the address, and are judged as it is read. */
	const LISTS: {
		what: string;
		page: string;
		box: string;
		path: string;
		ask?: string;
		/** It opens without days; every other list fills in days of its own once the API has said which it takes. */
		opensEmpty?: true;
		early: string;
		order: string;
	}[] = [
		{
			what: 'The books’ export',
			page: 'accounts/export',
			box: '#exp_days',
			path: '/admin/accounts/export',
			ask: '#export_make',
			early: 'date_after_today',
			order: 'report_period_backwards',
		},
		{
			what: 'The stock report of CARO',
			page: 'accounts/reports/caro-stock',
			box: '#caro_days',
			path: '/admin/accounts/reports/caro-stock',
			early: 'date_after_today',
			order: 'date_before_start',
		},
		{
			what: 'Bills that differ from the products',
			page: 'purchase-entries/differences',
			box: '#pe_diff_days',
			path: '/admin/purchases/entries/differences',
			early: 'date_after_today',
			order: 'date_before_start',
		},
		{
			what: 'Stock movements',
			page: 'stock/movements',
			box: '#moves_days',
			path: '/admin/stock-reports/movements',
			opensEmpty: true,
			early: 'report_day_in_future',
			order: 'date_before_start',
		},
	];

	for (const list of LISTS) {
		test(`${list.what}: read for the two days picked, whatever the page is made to say, and for no day to come`, async ({
			page,
		}) => {
			await page.goto(`${ADMIN}/${list.page}`);
			const box = page.locator(list.box);
			// The box stands there before the page has filled in its days: what is typed must not be judged against that.
			if (list.opensEmpty) await expect(box).toBeVisible();
			else await expect(box).toContainText('–');
			await typesNothing(page, box);
			await menuFits(page, box);
			// A day to come is grey, or on a page that can't be turned to.
			await openCalendar(page, box);
			const shut = await dayCell(page, tomorrow);
			if (await shut.count()) await expect(shut).toHaveClass(/disabled/);
			else await expect(calendar(page).locator('.ngb-dp-arrow button').last()).toBeDisabled();
			await page.keyboard.press('Escape');
			await expect(calendar(page)).toHaveCount(0);

			const daysAsked = (url: string) => {
				const { searchParams } = new URL(url);
				return [searchParams.get('from'), searchParams.get('to')];
			};
			const asked: string[] = [];
			page.on('request', (request) => {
				const url = request.url();
				if (request.method() === 'GET' && url.startsWith(API_URL) && pathOf(url) === list.path) asked.push(url);
			});
			await pickRange(page, box, ...PAST);
			await tamperRange(page, box, tomorrow, TYPED);
			if (list.ask) await page.locator(list.ask).click();
			await expect.poll(() => asked.map(daysAsked)).toContainEqual(PAST);
			const url = new URL(asked.find((one) => daysAsked(one).join() === PAST.join()) as string);
			expect(
				asked
					.map(daysAsked)
					.flat()
					.filter((day) => day && day > today),
			).toEqual([]);

			const read = (from: string, to: string) => {
				url.searchParams.set('from', from);
				url.searchParams.set('to', to);
				return api.try('GET', `${list.path}?${url.searchParams}`);
			};
			const early = await read(yesterday, tomorrow);
			expect([early.status, JSON.stringify(early.body)]).toEqual([400, expect.stringContaining(list.early)]);
			const order = await read(today, yesterday);
			expect([order.status, JSON.stringify(order.body)]).toEqual([400, expect.stringContaining(list.order)]);
			const taken = await read(...PAST);
			expect(taken.status, JSON.stringify(taken.body).slice(0, 300)).toBe(200);
		});
	}
});
