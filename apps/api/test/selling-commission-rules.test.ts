import {
	AdminCommissionRuleSetDetail,
	AdminCommissionWhere,
	AdminCartLine,
	CommissionTryResult,
	CounterCommissionStatus,
	type AuditLog,
	type CommissionException,
	type CommissionRuleSet,
	type CommissionRuleSetSave,
	type CommissionSettings,
	type CommissionTryRequest,
	type Employee,
	type Location,
	type OrderLine,
} from '@saha-textile/contracts';
import { istDay } from '@saha-textile/core-domain';
import { describe, expect, it } from 'vitest';

import { PickedCategories } from '../src/catalog/picked-categories';
import { CommissionRulesService, byListOrder, usageOf } from '../src/commission/commission-rules.service';
import { BY_VALUE, CommissionMemory, ONE_PERCENT, person, place, ruleSet, version } from './selling-commission-memory';
import { inSteps } from './steps';

/**
 * Settings › Commission rules (Salesman and commission brief, pictures b1, b2, c1, c2, f1): rule sets and their
 * versions, Try it, where the rules apply, exceptions, and the counter's Sold by card. Two people at once are played by
 * the store's `beaten`: the second save is refused, naming the first.
 */

const TODAY = istDay(new Date());
const settings = (over: Partial<CommissionSettings> = {}): CommissionSettings => ({
	enabled: true,
	switchedAt: '2026-11-01T00:00:00.000Z',
	switchedBy: 'adm_owner',
	shops: [
		{
			locationId: 'loc_mad',
			enabled: true,
			ruleSetId: 'crs_1',
			since: '2026-04-01T00:00:00.000Z',
			updatedBy: 'adm_owner',
		},
	],
	revision: 2,
	updatedAt: '2026-11-01T00:00:00.000Z',
	updatedBy: 'adm_owner',
	...over,
});
const exception = (over: Partial<CommissionException> = {}): CommissionException => ({
	id: 'cex_1',
	target: { kind: 'employee', employeeId: 'emp_sohini' },
	locationId: null,
	choice: { kind: 'ruleSet', ruleSetId: 'crs_1' },
	note: '',
	since: '2026-05-01T00:00:00.000Z',
	updatedAt: '2026-05-01T00:00:00.000Z',
	updatedBy: 'adm_owner',
	...over,
});
/** A priced line as Create order gives it; `taxable` is what its tax invoice would show. */
const priced = (over: Partial<AdminCartLine> = {}): AdminCartLine =>
	AdminCartLine.parse({
		lineId: 'l1',
		productId: 'p_a',
		variationId: null,
		title: 'Cotton saree',
		sku: 'COT-1',
		quantity: 1,
		imageUrl: null,
		unitPriceINR: 1_050,
		unitPrice: 1_050,
		lineTotal: 1_050,
		lineTotalINR: 1_050,
		zonePrice: null,
		problem: null,
		...over,
	});

function setup(
	over: {
		staff?: Employee[];
		places?: Location[];
		boxes?: Array<{ locationId: string; active: boolean; kind: string }>;
		cart?: AdminCartLine[];
		scope?: { all: boolean; ids: string[] };
		withoutRecords?: boolean;
		/** Every category was deleted meanwhile. */
		categoriesGone?: boolean;
		/** The saved `accounts.returns`; none: the built-in 7 days. */
		returns?: { windowDays: number };
	} = {},
) {
	const memory = new CommissionMemory();
	memory.ruleSets.set('crs_1', ruleSet({ activeVersion: 1, hasDraftChanges: false, updatedBy: 'adm_owner' }));
	memory.versions.push(version());
	memory.settings = settings();
	const staff = over.staff ?? [person()];
	const audited: AuditLog[] = [];
	const askedAt: Array<{ day: string; locationId: string }> = [];
	const service = new CommissionRulesService(
		memory,
		{ list: async () => staff, get: async (id: string) => staff.find((one) => one.id === id) ?? null },
		{
			list: async () =>
				over.places ?? [
					place('loc_mad', 'Madhyamgram shop'),
					place('loc_godown', 'Godown'),
					place('loc_shut', 'Old shop', { active: false }),
				],
		},
		{
			boxes: async () =>
				over.boxes ?? [
					{ locationId: 'loc_mad', active: true, kind: 'day_sheet' },
					{ locationId: 'loc_shut', active: true, kind: 'day_sheet' },
					{ locationId: 'loc_godown', active: true, kind: 'petty' },
				],
		} as never,
		{
			findById: async (id: string) =>
				id === 'p_gone' ? null : { categoryIds: ['cat_1'], soldBy: id === 'p_f' ? 'metre' : 'piece' },
		} as never,
		{ get: async () => over.returns ?? null } as never,
		{
			price: async (cart: { lines: Array<{ productId: string }> }, at: Date, locationId: string) => {
				askedAt.push({ day: at.toISOString().slice(0, 10), locationId });
				return { lines: over.cart ?? cart.lines.map((line, i) => priced({ ...line, lineId: `l${i + 1}` })) };
			},
		} as never,
		{
			counterPreview: async (lines: OrderLine[]) => ({
				totals: { taxableINR: Math.round(((lines[0] as OrderLine).lineTotalINR * 10_000) / 105) / 100 },
			}),
		} as never,
		{ scope: async () => ({ current: null, ...(over.scope ?? { all: true, ids: [] }) }) } as never,
		over.withoutRecords ? undefined : ({ append: async (row: AuditLog) => void audited.push(row) } as never),
		over.withoutRecords
			? undefined
			: ({
					findById: async (id: string) =>
						({ adm_owner: { displayName: 'Shop Owner' }, adm_1: { displayName: 'Manager' } })[id] ?? null,
				} as never),
		null,
		over.categoriesGone ? new PickedCategories({ hold: async () => [] }, inSteps) : undefined,
	);
	return { memory, service, audited, askedAt };
}
type Made = ReturnType<typeof setup>;
const coded = (code: string, path?: string) => ({
	response: { issues: [expect.objectContaining({ code, ...(path ? { path } : {}) })] },
});
const save = (over: Partial<CommissionRuleSetSave> = {}): CommissionRuleSetSave => ({
	name: 'Madhyamgram — sales staff',
	description: '',
	use: 'counter',
	draft: ONE_PERCENT,
	testSales: [],
	revision: 0,
	...over,
});
const testSale = (over: Partial<CommissionRuleSet['testSales'][number]> = {}) => ({
	id: 'ts_1',
	name: 'One cotton saree',
	locationId: 'loc_mad',
	saleDate: '2026-11-02',
	employeeId: 'emp_sohini',
	lines: [{ productId: 'p_a', variationId: null, quantity: 1 }],
	expectedINR: 10,
	...over,
});

/** One percent on the lines of one category, nothing on the others. */
const FOR_ZARI: CommissionRuleSet['draft'] = {
	...ONE_PERCENT,
	steps: [
		{
			id: 'step-1',
			scope: 'eachLine',
			node: {
				kind: 'if',
				id: 'zari',
				when: {
					kind: 'group',
					id: 'zari-when',
					join: 'all',
					items: [
						{
							kind: 'condition',
							id: 'zari-cat',
							field: 'line.category',
							op: 'isOneOf',
							value: ['cat_zari'],
						},
					],
				},
				then: {
					kind: 'result',
					id: 'r-1',
					result: { kind: 'percent', percent: 1, pay: { after: 'saleMonth' } },
				},
				otherwise: { kind: 'result', id: 'r-2', result: { kind: 'nothing' } },
			},
		},
	],
};

describe('the rule sets (b1)', () => {
	it('lists the business’s own by name, then the pre-made ones as designed, with where each is used and who saved it', async () => {
		const { memory, service } = setup();
		const premade = (id: string, premadeKey: string | null) =>
			ruleSet({ id, name: id, kind: 'premade', premadeKey, activeVersion: 1 });
		memory.ruleSets = new Map(
			[
				premade('by value', 'by-line-value'),
				premade('unknown', 'taken-out-since'),
				premade('same percent', 'same-percent'),
				ruleSet({ id: 'crs_2', name: 'Zari counter', updatedBy: 'adm_gone' }),
				ruleSet({ updatedBy: 'adm_owner', name: 'All staff' }),
			].map((one) => [one.id, one] as const),
		);
		memory.exceptions = [exception(), exception({ id: 'cex_2', choice: { kind: 'none' } })];
		const rows = await service.list();
		expect(rows.map((row) => row.ruleSet.name)).toEqual([
			'All staff',
			'Zari counter',
			'same percent',
			'by value',
			'unknown',
		]);
		expect(rows[0]).toMatchObject({
			usage: { locationIds: ['loc_mad'], exceptionIds: ['cex_1'] },
			usedAt: ['Madhyamgram shop'],
			updatedByName: 'Shop Owner',
		});
		// Saved by an account that is gone, and never saved by anyone.
		expect(rows[1]).toMatchObject({
			usage: { locationIds: [], exceptionIds: [] },
			usedAt: [],
			updatedByName: null,
		});
		expect(rows[2]?.updatedByName).toBeNull();
	});

	it('orders two pre-made sets without a known key after the others, as they come', () => {
		const loose = ruleSet({ kind: 'premade', premadeKey: null });
		expect(byListOrder(loose, ruleSet({ kind: 'premade', premadeKey: null }))).toBe(0);
		expect(byListOrder(ruleSet({ kind: 'premade', premadeKey: 'same-percent' }), loose)).toBeLessThan(0);
		expect(byListOrder(ruleSet({ kind: 'premade' }), ruleSet())).toBe(1);
		expect(usageOf('crs_9', settings(), [exception()])).toEqual({ locationIds: [], exceptionIds: [] });
	});

	it('shows one with its versions and its checks, and refuses one that is not there', async () => {
		const { memory, service } = setup();
		memory.versions.push(version({ version: 2, activatedAt: '2026-06-01T00:00:00.000Z', activatedBy: null }));
		const detail = AdminCommissionRuleSetDetail.parse(await service.detail('crs_1'));
		expect(detail.versions).toEqual([
			{
				version: 2,
				activatedAt: '2026-06-01T00:00:00.000Z',
				activatedBy: null,
				inForce: { from: null, to: null },
			},
			{
				version: 1,
				activatedAt: '2026-04-01T00:00:00.000Z',
				activatedBy: 'adm_1',
				inForce: { from: null, to: null },
			},
		]);
		expect(detail).toMatchObject({ issues: [], canActivate: true, usedAt: ['Madhyamgram shop'] });
		await expect(service.detail('crs_none')).rejects.toMatchObject({
			response: { issues: [{ code: 'rule_set_not_found' }] },
		});
	});

	it('starts a new one blank, or as a copy that keeps the other’s blocks and test sales', async () => {
		const { memory, service, audited } = setup();
		memory.ruleSets.set(
			'crs_p',
			ruleSet({ id: 'crs_p', kind: 'premade', draft: BY_VALUE, testSales: [testSale()] }),
		);
		const input = { name: 'Zari counter', description: 'Zari pieces', use: 'counter' as const };
		const blank = await service.create({ ...input, copyFromId: null }, 'adm_1');
		expect(blank.ruleSet).toMatchObject({
			name: 'Zari counter',
			kind: 'own',
			copiedFromId: null,
			activeVersion: null,
			hasDraftChanges: true,
			draft: { steps: [] },
			testSales: [],
			revision: 0,
			updatedBy: 'adm_1',
		});
		expect(blank.canActivate).toBe(false);
		const copy = await service.create({ ...input, copyFromId: 'crs_p' }, null);
		expect(copy.ruleSet).toMatchObject({ kind: 'own', copiedFromId: 'crs_p', draft: BY_VALUE });
		expect(copy.ruleSet.testSales).toHaveLength(1);
		expect(audited.map((row) => [row.action, row.actorUserId, row.metadata])).toEqual([
			['commission_rule_set.create', 'adm_1', { copiedFromId: null }],
			['commission_rule_set.create', null, { copiedFromId: 'crs_p' }],
		]);
		await expect(service.create({ ...input, copyFromId: 'crs_none' }, null)).rejects.toMatchObject({
			response: { issues: [{ code: 'rule_set_not_found' }] },
		});
	});

	it('copies one that still names a category which is gone', async () => {
		const { memory, service } = setup({ categoriesGone: true });
		memory.ruleSets.set('crs_old', ruleSet({ id: 'crs_old', draft: FOR_ZARI }));
		const input = { name: 'Zari again', description: '', use: 'counter' as const, copyFromId: 'crs_old' };
		const copy = await service.create(input, 'adm_1');
		expect(copy.ruleSet).toMatchObject({ copiedFromId: 'crs_old', draft: FOR_ZARI });
		expect(memory.ruleSets.get(copy.ruleSet.id)).toMatchObject({ draft: FOR_ZARI });
	});
});

describe('saving a working copy', () => {
	it('says there are unsaved changes only while the copy differs from the active version', async () => {
		const { service, audited } = setup();
		const changed = await service.save('crs_1', save({ name: 'Renamed', draft: BY_VALUE }), 'adm_1');
		expect(changed.ruleSet).toMatchObject({
			name: 'Renamed',
			hasDraftChanges: true,
			activeVersion: 1,
			revision: 1,
			updatedBy: 'adm_1',
		});
		const back = await service.save('crs_1', save({ revision: 1 }), 'adm_1');
		expect(back.ruleSet).toMatchObject({ hasDraftChanges: false, revision: 2 });
		expect(audited.at(-1)).toMatchObject({ action: 'commission_rule_set.save', metadata: { revision: 2 } });
	});

	it('always has changes to make active before the first version, and when that version is not on record', async () => {
		const { memory, service } = setup();
		memory.ruleSets.set('crs_new', ruleSet({ id: 'crs_new' }));
		expect((await service.save('crs_new', save(), null)).ruleSet.hasDraftChanges).toBe(true);
		memory.ruleSets.set('crs_odd', ruleSet({ id: 'crs_odd', activeVersion: 4 }));
		expect((await service.save('crs_odd', save(), null)).ruleSet.hasDraftChanges).toBe(true);
	});

	it('refuses a pre-made set, and a second save over newer work, naming who saved first', async () => {
		const { memory, service, audited } = setup();
		memory.ruleSets.set('crs_p', ruleSet({ id: 'crs_p', kind: 'premade' }));
		await expect(service.save('crs_p', save(), 'adm_1')).rejects.toMatchObject({
			status: 403,
			...coded('premade_locked'),
		});
		await expect(service.save('crs_1', save({ revision: 5 }), 'adm_1')).rejects.toMatchObject({
			status: 409,
			response: { issues: [{ code: 'stale_revision', path: 'revision', params: { changedBy: 'Shop Owner' } }] },
		});
		// Someone saved between the check and the write: the newest save is the one named, here their own other tab.
		memory.beaten = () =>
			memory.ruleSets.set(
				'crs_1',
				ruleSet({ revision: 1, updatedBy: 'adm_1', updatedAt: '2026-11-03T00:00:00.000Z' }),
			);
		await expect(service.save('crs_1', save(), 'adm_1')).rejects.toMatchObject({
			response: {
				issues: [
					{
						code: 'stale_revision',
						params: { changedBy: 'Manager', changedByYou: 1, changedAt: '2026-11-03T00:00:00.000Z' },
					},
				],
			},
		});
		// Last saved by nobody we can name.
		memory.ruleSets.set('crs_1', ruleSet({ revision: 7, updatedBy: null }));
		const nobody = await service.save('crs_1', save(), 'adm_1').catch((error: unknown) => error);
		expect(nobody).toMatchObject({ response: { issues: [{ code: 'stale_revision' }] } });
		expect(JSON.stringify(nobody)).not.toContain('changedBy');
		memory.ruleSets.set('crs_1', ruleSet({ revision: 7, updatedBy: 'adm_gone' }));
		const gone = await service.save('crs_1', save(), 'adm_1').catch((error: unknown) => error);
		expect(JSON.stringify(gone)).not.toContain('changedBy');
		expect(audited).toEqual([]);
	});
});

describe('making a version active', () => {
	it('makes the next version of a set whose checks and test sales hold', async () => {
		const { memory, service, audited } = setup();
		memory.ruleSets.set('crs_1', ruleSet({ activeVersion: 1, testSales: [testSale()], revision: 3 }));
		const result = await service.activate('crs_1', { revision: 3, acceptChanges: [] }, 'adm_1');
		expect(result).toMatchObject({
			outcome: 'activated',
			version: 2,
			detail: { ruleSet: { activeVersion: 2, hasDraftChanges: false, revision: 4 } },
		});
		expect(memory.versions.at(-1)).toMatchObject({ version: 2, activatedBy: 'adm_1', acceptedChanges: [] });
		expect(audited.at(-1)).toMatchObject({
			action: 'commission_rule_set.activate',
			retentionTier: 'financial_security',
			metadata: { version: 2, acceptedChanges: [] },
		});
	});

	it('makes version 1 of a new set, keeping the amounts accepted for its test sales', async () => {
		const { memory, service } = setup();
		memory.ruleSets.set(
			'crs_new',
			ruleSet({
				id: 'crs_new',
				draft: BY_VALUE,
				testSales: [testSale({ expectedINR: null }), testSale({ id: 'ts_2', expectedINR: 15 })],
			}),
		);
		const refused = await service.activate('crs_new', { revision: 0, acceptChanges: [] }, null);
		// ₹1,000 before GST at 1.5% is ₹15.
		expect(refused).toEqual({
			outcome: 'testSalesChanged',
			changes: [{ testSaleId: 'ts_1', name: 'One cotton saree', fromINR: null, toINR: 15 }],
		});
		// An amount other than the one it now gives is no acceptance.
		await expect(
			service.activate('crs_new', { revision: 0, acceptChanges: [{ testSaleId: 'ts_1', toINR: 14 }] }, null),
		).resolves.toMatchObject({ outcome: 'testSalesChanged' });
		const done = await service.activate(
			'crs_new',
			{ revision: 0, acceptChanges: [{ testSaleId: 'ts_1', toINR: 15 }] },
			null,
		);
		expect(done).toMatchObject({ outcome: 'activated', version: 1 });
		expect(memory.versions.at(-1)?.acceptedChanges).toEqual([{ testSaleId: 'ts_1', fromINR: null, toINR: 15 }]);
		expect(memory.ruleSets.get('crs_new')?.testSales.map((one) => one.expectedINR)).toEqual([15, 15]);
	});

	it('refuses a set whose checks fail, and works a test sale with no shop or day at the first counter, today', async () => {
		const { memory, service, askedAt } = setup();
		memory.ruleSets.set('crs_blank', ruleSet({ id: 'crs_blank', draft: { ...ONE_PERCENT, steps: [] } }));
		await expect(service.activate('crs_blank', { revision: 0, acceptChanges: [] }, null)).resolves.toMatchObject({
			outcome: 'invalid',
			issues: [{ code: 'no_steps' }],
		});
		// Bands on the MRP with nothing for a piece that has none, as this saree.
		const byMrp = structuredClone(BY_VALUE);
		const bands = byMrp.steps[0]?.node as { field: string; otherwise: unknown };
		bands.field = 'line.mrp';
		memory.ruleSets.set('crs_gap', ruleSet({ id: 'crs_gap', draft: byMrp }));
		await expect(service.activate('crs_gap', { revision: 0, acceptChanges: [] }, null)).resolves.toMatchObject({
			outcome: 'invalid',
			issues: [{ code: 'bands_value_missing' }],
		});
		bands.otherwise = { kind: 'result', id: 'none', result: { kind: 'nothing' } };
		// No shop and no day named: the first shop with a counter, today.
		memory.ruleSets.set(
			'crs_gap',
			ruleSet({ id: 'crs_gap', draft: byMrp, testSales: [testSale({ locationId: null, saleDate: null })] }),
		);
		await expect(service.activate('crs_gap', { revision: 0, acceptChanges: [] }, null)).resolves.toEqual({
			outcome: 'testSalesChanged',
			changes: [{ testSaleId: 'ts_1', name: 'One cotton saree', fromINR: 10, toINR: 0 }],
		});
		expect(askedAt).toEqual([{ day: TODAY, locationId: 'loc_mad' }]);
	});

	it('cannot work a test sale out while no shop has a counter', async () => {
		const { memory, service, askedAt } = setup({ boxes: [] });
		memory.ruleSets.set('crs_1', ruleSet({ testSales: [testSale({ locationId: null })] }));
		await expect(service.activate('crs_1', { revision: 0, acceptChanges: [] }, null)).resolves.toMatchObject({
			outcome: 'testSalesChanged',
			changes: [{ toINR: null }],
		});
		expect(askedAt).toEqual([]);
	});

	it('makes one version when two people press at once', async () => {
		const { memory, service } = setup();
		await expect(service.activate('crs_1', { revision: 9, acceptChanges: [] }, 'adm_1')).rejects.toMatchObject(
			coded('stale_revision'),
		);
		memory.beaten = () => undefined;
		await expect(service.activate('crs_1', { revision: 0, acceptChanges: [] }, 'adm_1')).rejects.toMatchObject(
			coded('stale_revision'),
		);
		expect(memory.versions).toHaveLength(1);
	});
});

describe('deleting a rule set', () => {
	it('refuses one a shop or an exception uses, then deletes it at the revision asked', async () => {
		const { memory, service, audited } = setup();
		await expect(service.remove('crs_1', 0, 'adm_1')).rejects.toMatchObject(coded('rule_set_in_use'));
		memory.settings = settings({ shops: [] });
		memory.exceptions = [exception()];
		await expect(service.remove('crs_1', 0, 'adm_1')).rejects.toMatchObject(coded('rule_set_in_use'));
		memory.exceptions = [];
		await expect(service.remove('crs_1', 4, 'adm_1')).rejects.toMatchObject(coded('stale_revision'));
		memory.beaten = () => undefined;
		await expect(service.remove('crs_1', 0, 'adm_1')).rejects.toMatchObject(coded('stale_revision'));
		expect(memory.ruleSets.has('crs_1')).toBe(true);
		await service.remove('crs_1', 0, 'adm_1');
		expect(memory.ruleSets.has('crs_1')).toBe(false);
		expect(audited).toMatchObject([
			{ action: 'commission_rule_set.delete', metadata: { name: 'Madhyamgram — sales staff' } },
		]);
	});

	it('works without an audit log or the admins’ names', async () => {
		const { memory, service } = setup({ withoutRecords: true });
		memory.settings = null;
		await service.remove('crs_1', 0, null);
		expect(memory.ruleSets.size).toBe(0);
	});
});

describe('Try it on a sale (c1)', () => {
	const request = (over: Partial<CommissionTryRequest> = {}): CommissionTryRequest => ({
		body: BY_VALUE,
		locationId: 'loc_mad',
		saleDate: '2026-11-02',
		employeeId: 'emp_sohini',
		lines: [{ productId: 'p_a', variationId: null, quantity: 1 }],
		paidBy: ['cash'],
		buyerHasGstin: false,
		...over,
	});

	it('works each line out as the counter would sell it, with its rule, its pay date and the payroll month', async () => {
		const { service, askedAt } = setup({
			cart: [
				priced({ unitPriceINR: 63_000, lineTotalINR: 63_000, title: 'Jamdani', mrpINR: 70_000 }),
				priced({ lineId: 'l2', productId: 'p_gone' }),
				// 2.5 m of fabric at ₹210 a metre.
				priced({
					lineId: 'l3',
					productId: 'p_f',
					soldBy: 'metre',
					quantity: 25,
					unitPriceINR: 210,
					lineTotalINR: 525,
				}),
			],
		});
		const tried = CommissionTryResult.parse(await service.tryRuleSet(request()));
		expect(askedAt).toEqual([{ day: '2026-11-02', locationId: 'loc_mad' }]);
		expect(tried).toMatchObject({ status: 'worked', totalINR: 1_522.5, inForce: true, adjustments: [] });
		expect(tried.lines).toMatchObject([
			{
				lineId: 'l1',
				title: 'Jamdani',
				quantity: 1,
				sellingPriceINR: 63_000,
				taxableINR: 60_000,
				amountINR: 1_500,
				payDate: '2027-01-31',
				payrollMonth: '2027-01',
				trace: [{ percent: 2.5, band: 3, delayDays: 90 }],
			},
			{ lineId: 'l2', amountINR: 15, payDate: '2026-11-09', payrollMonth: '2026-11' },
			{ lineId: 'l3', quantity: 2.5, taxableINR: 500, amountINR: 7.5 },
		]);
	});

	it('leaves a set’s own line out and works on its pieces, sold by the piece', async () => {
		const child = (key: string, quantity: number, priceINR: number) => ({
			role: 'piece' as const,
			key,
			parentKey: null,
			level: null,
			productId: `p_${key}`,
			title: `Piece ${key}`,
			sku: `SKU-${key}`,
			image: null,
			variantId: null,
			variantLabel: '',
			quantity,
			priceINR,
			mrpINR: null,
		});
		const { service } = setup({
			cart: [
				priced({
					unitPriceINR: 2_100,
					lineTotalINR: 2_100,
					setHeading: 'components',
					children: [child('a', 1, 1_050), child('b', 1, 1_050)] as never,
				}),
			],
		});
		const tried = await service.tryRuleSet(request());
		expect(tried.lines.map((line) => [line.title, line.quantity, line.taxableINR, line.amountINR])).toEqual([
			['Piece a', 1, 1_000, 15],
			['Piece b', 1, 1_000, 15],
		]);
	});

	it('pays no earlier than the end of the return window the business saved', async () => {
		const { service } = setup({ returns: { windowDays: 15 } });
		const tried = await service.tryRuleSet(request());
		expect(tried.lines).toMatchObject([{ payDate: '2026-11-17' }]);
	});

	it('tries it with no salesman picked, and gives no pay date to what earns nothing', async () => {
		const { service } = setup();
		const nothing = structuredClone(ONE_PERCENT);
		nothing.steps = [
			{ id: 's1', scope: 'eachLine', node: { kind: 'result', id: 'r1', result: { kind: 'nothing' } } },
		];
		nothing.inForce = { from: '2027-04-01', to: null };
		const tried = await service.tryRuleSet(request({ employeeId: null, body: nothing }));
		expect(tried).toMatchObject({
			totalINR: 0,
			inForce: false,
			lines: [{ amountINR: 0, payDate: null, payrollMonth: null }],
		});
	});

	it('refuses a salesman it doesn’t know and a product that can’t be priced there', async () => {
		await expect(setup().service.tryRuleSet(request({ employeeId: 'emp_none' }))).rejects.toMatchObject(
			coded('employee_not_found', 'employeeId'),
		);
		for (const problem of ['unavailable', 'noZonePrice'] as const) {
			const { service } = setup({ cart: [priced(), priced({ lineId: 'l2', problem })] });
			await expect(service.tryRuleSet(request())).rejects.toMatchObject(
				coded('commission_try_line_unpriced', 'lines.1'),
			);
		}
	});
});

describe('where commission rules apply (b2)', () => {
	it('shows the shops with a counter, the exceptions, and who can be named in one', async () => {
		const { memory, service } = setup({
			staff: [
				person({ id: 'emp_2', name: 'Sourav Ghosh', code: 'E002', designation: ' Sales ' }),
				person({ id: 'emp_3', name: 'Anindita Roy', code: 'E003', designation: '' }),
				person({ id: 'emp_4', name: 'Bimal Das', designation: 'Cashier', leftOn: TODAY }),
				person({ id: 'emp_5', name: 'Left Long Ago', designation: 'Tailor', leftOn: '2020-01-01' }),
				person(),
			],
			places: [place('loc_mad', 'Madhyamgram shop'), place('loc_kol', 'Kolkata shop')],
			boxes: [
				{ locationId: 'loc_mad', active: true, kind: 'day_sheet' },
				{ locationId: 'loc_kol', active: true, kind: 'day_sheet' },
			],
		});
		memory.exceptions = [
			exception({ locationId: 'loc_kol' }),
			exception({ id: 'cex_2', target: { kind: 'designation', designation: 'Sales' }, choice: { kind: 'none' } }),
			exception({
				id: 'cex_3',
				target: { kind: 'employee', employeeId: 'emp_gone' },
				locationId: 'loc_gone',
				choice: { kind: 'ruleSet', ruleSetId: 'crs_gone' },
			}),
		];
		const where = AdminCommissionWhere.parse(await service.where());
		expect(where.switchedByName).toBe('Shop Owner');
		expect(where.shops).toEqual([
			{
				locationId: 'loc_mad',
				name: 'Madhyamgram shop',
				enabled: true,
				ruleSetId: 'crs_1',
				ruleSetName: 'Madhyamgram — sales staff',
				activeVersion: 1,
				since: '2026-04-01T00:00:00.000Z',
			},
			{
				locationId: 'loc_kol',
				name: 'Kolkata shop',
				enabled: false,
				ruleSetId: null,
				ruleSetName: null,
				activeVersion: null,
				since: null,
			},
		]);
		expect(
			where.exceptions.map((row) => [row.employeeName, row.employeeCode, row.locationName, row.ruleSetName]),
		).toEqual([
			['Sohini Pal', 'E015', 'Kolkata shop', 'Madhyamgram — sales staff'],
			[null, null, null, null],
			[null, null, null, null],
		]);
		expect(where.ruleSets).toEqual([
			{ id: 'crs_1', name: 'Madhyamgram — sales staff', kind: 'own', activeVersion: 1 },
		]);
		expect(where.designations).toEqual(['Cashier', 'Sales']);
		expect(where.people.map((one) => one.name)).toEqual([
			'Anindita Roy',
			'Bimal Das',
			'Sohini Pal',
			'Sourav Ghosh',
		]);
		// Turned by an account that is gone, or never turned.
		memory.settings = settings({ switchedBy: 'adm_gone' });
		expect((await service.where()).switchedByName).toBeNull();
		memory.settings = null;
		expect(await service.where()).toMatchObject({
			switchedByName: null,
			settings: { enabled: false, revision: 0 },
		});
	});

	it('turns the whole business on and off, keeping who turned it and when only when it turned', async () => {
		const { memory, service, audited } = setup();
		memory.settings = null;
		const on = await service.setSwitch({ enabled: true, revision: 0 }, 'adm_1');
		expect(on).toMatchObject({ switchedByName: 'Manager', settings: { enabled: true, revision: 1 } });
		const { switchedAt } = on.settings;
		// The same position again, by someone else: still who turned it.
		const same = await service.setSwitch({ enabled: true, revision: 1 }, 'adm_owner');
		expect(same.settings).toMatchObject({ switchedBy: 'adm_1', switchedAt, revision: 2, updatedBy: 'adm_owner' });
		expect(audited.map((row) => row.metadata)).toEqual([
			{ enabled: true, was: false },
			{ enabled: true, was: true },
		]);
	});

	it.each([
		['the switch', (made: Made, revision: number) => made.service.setSwitch({ enabled: false, revision }, 'adm_1')],
		['the shops', (made: Made, revision: number) => made.service.saveShops({ shops: [], revision }, 'adm_1')],
	])('refuses a second save of %s over newer settings', async (_what, press) => {
		const made = setup();
		await expect(press(made, 1)).rejects.toMatchObject({
			response: { issues: [{ code: 'stale_revision', params: { changedBy: 'Shop Owner' } }] },
		});
		made.memory.beaten = () => {
			made.memory.settings = settings({ revision: 3, updatedBy: 'adm_gone' });
		};
		const gone = await press(made, 2).catch((error: unknown) => error);
		expect(gone).toMatchObject(coded('stale_revision'));
		expect(JSON.stringify(gone)).not.toContain('changedBy');
		// Never saved before, yet someone else was first.
		made.memory.settings = null;
		await expect(press(made, 5)).rejects.toMatchObject(coded('stale_revision'));
		made.memory.beaten = () => undefined;
		await expect(press(made, 0)).rejects.toMatchObject(coded('stale_revision'));
		expect(made.audited).toEqual([]);
	});

	it('saves each shop’s switch and rule set, dating only what changed, and keeps a shop the page did not send', async () => {
		const { memory, service, audited } = setup({
			places: [place('loc_mad', 'Madhyamgram shop'), place('loc_kol', 'Kolkata shop')],
			boxes: [
				{ locationId: 'loc_mad', active: true, kind: 'day_sheet' },
				{ locationId: 'loc_kol', active: true, kind: 'day_sheet' },
				{ locationId: 'loc_old', active: false, kind: 'day_sheet' },
			],
		});
		const closed = { ...(settings().shops[0] as CommissionSettings['shops'][number]), locationId: 'loc_old' };
		memory.settings = settings({ shops: [...settings().shops, closed] });
		await service.saveShops(
			{
				revision: 2,
				shops: [
					{ locationId: 'loc_mad', enabled: true, ruleSetId: 'crs_1' },
					{ locationId: 'loc_kol', enabled: false, ruleSetId: null },
				],
			},
			'adm_1',
		);
		expect(memory.settings.shops).toEqual([
			settings().shops[0],
			{
				locationId: 'loc_kol',
				enabled: false,
				ruleSetId: null,
				since: expect.any(String),
				updatedBy: 'adm_1',
			},
			closed,
		]);
		expect(audited.at(-1)).toMatchObject({
			action: 'commission_settings.shops',
			metadata: {
				shops: [
					{ locationId: 'loc_mad', enabled: true, ruleSetId: 'crs_1' },
					{ locationId: 'loc_kol', enabled: false, ruleSetId: null },
				],
			},
		});
		// Turned off, then another rule set: dated again each time.
		await service.saveShops(
			{ revision: 3, shops: [{ locationId: 'loc_mad', enabled: false, ruleSetId: 'crs_1' }] },
			'adm_1',
		);
		expect(memory.settings.shops[0]).toMatchObject({ enabled: false, updatedBy: 'adm_1' });
		await service.saveShops(
			{ revision: 4, shops: [{ locationId: 'loc_mad', enabled: false, ruleSetId: null }] },
			'adm_owner',
		);
		expect(memory.settings.shops[0]).toMatchObject({ ruleSetId: null, updatedBy: 'adm_owner' });
	});

	it('refuses a place without a counter, a shop twice, and a shop turned on with no active rule set', async () => {
		const { memory, service } = setup();
		memory.settings = null;
		memory.ruleSets.set('crs_draft', ruleSet({ id: 'crs_draft' }));
		const shop = (over: object) => ({ locationId: 'loc_mad', enabled: true, ruleSetId: 'crs_1', ...over });
		const press = (...shops: Array<ReturnType<typeof shop>>) => service.saveShops({ revision: 0, shops }, 'adm_1');
		await expect(press(shop({ locationId: 'loc_godown' }))).rejects.toMatchObject(
			coded('commission_shop_unknown', 'shops.0.locationId'),
		);
		await expect(press(shop({}), shop({}))).rejects.toMatchObject(
			coded('commission_shop_twice', 'shops.1.locationId'),
		);
		for (const ruleSetId of [null, 'crs_draft', 'crs_none'])
			await expect(press(shop({ ruleSetId }))).rejects.toMatchObject(
				coded('rule_set_not_active', 'shops.0.ruleSetId'),
			);
		expect(memory.settings).toBeNull();
	});

	it('refuses a rule set that went after it was picked, for a shop and for an exception, and keeps nothing', async () => {
		const { memory, service, audited } = setup();
		memory.settings = null;
		memory.holdRuleSet = async () => false;
		await expect(
			service.saveShops(
				{ revision: 0, shops: [{ locationId: 'loc_mad', enabled: true, ruleSetId: 'crs_1' }] },
				'adm_1',
			),
		).rejects.toMatchObject(coded('rule_set_not_active', 'shops.0.ruleSetId'));
		const { target, locationId, note } = exception();
		await expect(
			service.saveException(
				null,
				{ target, locationId, choice: { kind: 'ruleSet', ruleSetId: 'crs_1' }, note },
				'adm_1',
			),
		).rejects.toMatchObject(coded('rule_set_not_active', 'choice.ruleSetId'));
		expect([memory.settings, audited]).toEqual([null, []]);
	});
});

describe('exceptions', () => {
	const write = (over: Partial<CommissionException> = {}) => {
		const { target, locationId, choice, note } = exception(over);
		return { target, locationId, choice, note };
	};

	it('adds one, changes it keeping since when, and removes it', async () => {
		const { memory, service, audited } = setup();
		const made = await service.saveException(null, write({ locationId: 'loc_mad' }), 'adm_1');
		expect(made).toMatchObject({ id: expect.stringMatching(/^cex_/), locationId: 'loc_mad', updatedBy: 'adm_1' });
		expect(made.since).toBe(made.updatedAt);
		// The second answer to the save that made it.
		expect(await service.exception(made.id)).toEqual(made);
		await expect(service.exception('cex_gone')).rejects.toMatchObject({ status: 404 });
		const shown = exception();
		memory.exceptions = [shown];
		const change = write({ choice: { kind: 'none' } });
		// Somebody else's copy, or none at all: refused, and what is there stays.
		for (const older of ['2026-04-01T00:00:00.000Z', null])
			await expect(service.saveException('cex_1', change, null, older)).rejects.toMatchObject({
				status: 409,
				response: { issues: [{ code: 'stale_revision', path: 'expectedUpdatedAt' }] },
			});
		expect(memory.exceptions).toEqual([shown]);
		const none = await service.saveException('cex_1', change, null, shown.updatedAt);
		expect(none).toMatchObject({ id: 'cex_1', choice: { kind: 'none' }, since: '2026-05-01T00:00:00.000Z' });
		memory.exceptions = [exception({ since: undefined, updatedAt: undefined })];
		const undated = await service.saveException('cex_1', write(), null);
		expect(undated.since).toBe(undated.updatedAt);
		await service.removeException('cex_1', 'adm_1');
		expect(memory.exceptions).toEqual([]);
		expect(audited.map((row) => row.action)).toEqual([
			'commission_exception.create',
			'commission_exception.update',
			'commission_exception.update',
			'commission_exception.delete',
		]);
	});

	it('keeps whom it was made for, whatever a request written by hand says', async () => {
		const sales = { kind: 'designation', designation: 'Sales' } as const;
		const sohini = { kind: 'employee', employeeId: 'emp_sohini' } as const;
		const shown = [exception(), exception({ id: 'cex_2', target: sales })];
		const { memory, service, audited } = setup();
		memory.exceptions = shown;
		const change = (id: string, target: CommissionException['target']) =>
			service.saveException(id, write({ target, choice: { kind: 'none' } }), null, shown[0]?.updatedAt);
		for (const [id, target] of [
			['cex_1', sales],
			['cex_2', sohini],
			['cex_2', { ...sales, designation: 'Packing' }],
		] as const)
			await expect(change(id, target)).rejects.toMatchObject({
				status: 409,
				response: { issues: [{ code: 'exception_target_fixed', path: 'target' }] },
			});
		expect([memory.exceptions, audited]).toEqual([shown, []]);
		expect((await change('cex_2', sales)).choice).toEqual({ kind: 'none' });
	});

	it('refuses one that is gone, and a person, place or rule set that is not there', async () => {
		const { service, audited } = setup();
		await expect(service.saveException('cex_9', write(), null)).rejects.toMatchObject({
			response: { issues: [{ code: 'exception_not_found' }] },
		});
		await expect(service.removeException('cex_9', null)).rejects.toMatchObject({
			response: { issues: [{ code: 'exception_not_found' }] },
		});
		await expect(
			service.saveException(null, write({ target: { kind: 'employee', employeeId: 'emp_none' } }), null),
		).rejects.toMatchObject(coded('employee_not_found', 'target.employeeId'));
		await expect(service.saveException(null, write({ locationId: 'loc_none' }), null)).rejects.toMatchObject(
			coded('location_unknown', 'locationId'),
		);
		await expect(
			service.saveException(null, write({ choice: { kind: 'ruleSet', ruleSetId: 'crs_none' } }), null),
		).rejects.toMatchObject(coded('rule_set_not_active', 'choice.ruleSetId'));
		expect(audited).toEqual([]);
	});
});

describe('the counter’s Sold by card (a1, a2, f2)', () => {
	const staff = [
		person({ id: 'emp_2', name: 'Sourav Ghosh', code: 'E002' }),
		person(),
		person({ id: 'emp_far', name: 'Far Away', locationId: 'loc_kol' }),
		person({ id: 'emp_left', name: 'Left Already', leftOn: '2020-01-01' }),
		person({ id: 'emp_soon', name: 'Starts Later', joinedOn: '2999-01-01' }),
	];

	it('offers this shop’s own staff on the payroll, by name or code, never their pay', async () => {
		const { service } = setup({ staff, scope: { all: false, ids: ['loc_mad'] } });
		const all = await service.salesmen({ locationId: 'loc_mad', q: '' }, undefined);
		expect(all).toEqual([
			{ employeeId: 'emp_sohini', name: 'Sohini Pal', code: 'E015', designation: 'Sales' },
			{ employeeId: 'emp_2', name: 'Sourav Ghosh', code: 'E002', designation: 'Sales' },
		]);
		const names = async (q: string) =>
			(await service.salesmen({ locationId: 'loc_mad', q }, undefined)).map((one) => one.name);
		expect(await names('sOuR')).toEqual(['Sourav Ghosh']);
		expect(await names('e015')).toEqual(['Sohini Pal']);
		expect(await names('nobody')).toEqual([]);
		await expect(service.salesmen({ locationId: 'loc_kol', q: '' }, undefined)).rejects.toMatchObject({
			response: { message: 'location_out_of_scope' },
		});
	});

	it('says whether commission is worked out here now and by which rule set, never an amount', async () => {
		const { memory, service } = setup();
		const status = async (locationId = 'loc_mad') =>
			CounterCommissionStatus.parse(await service.status(locationId, undefined));
		expect(await status()).toEqual({
			businessOn: true,
			shopOn: true,
			ruleSet: { id: 'crs_1', name: 'Madhyamgram — sales staff', version: 1 },
		});
		// A place not on the page has no rule set, nor has a shop whose version is not in force today.
		expect(await status('loc_godown')).toEqual({ businessOn: true, shopOn: false, ruleSet: null });
		memory.versions = [version({ body: { ...ONE_PERCENT, inForce: { from: null, to: '2020-01-01' } } })];
		expect((await status()).ruleSet).toBeNull();
	});
});
