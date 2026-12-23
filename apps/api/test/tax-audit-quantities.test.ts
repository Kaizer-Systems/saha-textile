import { Reflector } from '@nestjs/core';
import { describe, expect, it, vi } from 'vitest';

import { PERMISSIONS_KEY } from '../src/auth/session.guard';
import { ReportsModule } from '../src/reports/reports.module';
import { TaxAuditQuantitiesController, TaxAuditQuantitiesService } from '../src/reports/tax-audit-quantities';

/** Form 3CD clause 35 (audit A-27 situation outputs): quantities of goods traded, with whether a tax audit applies. */

const LIMITS = [
	{
		key: 'tax_audit_turnover',
		limitINR: 10_000_000,
		from: '2012-04-01',
		to: null,
		kinds: null,
		testedOn: 'year_end',
	},
	{
		key: 'tax_audit_turnover_low_cash',
		limitINR: 100_000_000,
		from: '2020-04-01',
		to: null,
		kinds: null,
		testedOn: 'year_end',
	},
];

function build(options: { confirmed?: unknown; profile?: unknown; limits?: unknown[] } = {}) {
	const events = {
		movedBySource: vi.fn(async () => [
			{ variantId: 'v1', source: 'purchase_invoice', inUnits: 20, outUnits: 0 },
			{ variantId: 'v1', source: 'order_placed', inUnits: 0, outUnits: 18 },
		]),
		movedBetween: vi.fn(async ({ after, sources }: { after: string; sources?: { only?: string[] } }) =>
			// Goods on the way now: 3 of v1 sent between locations and not yet received.
			sources?.only
				? new Map([['v1', -3]])
				: // After 31 March 2026: 2 net in (the year's 20 in, 18 out); after 31 March 2027: nothing.
					new Map(after.startsWith('2026-03-31') ? [['v1', 2]] : []),
		),
	};
	const stock = {
		variantIdsInScope: vi.fn(async () => ['v1']),
		items: vi.fn(
			async () =>
				new Map([
					[
						'v1',
						{ productId: 'p1', title: { en: 'Banarasi saree' }, sku: 'SAR-1', soldBy: 'piece', onHand: 12 },
					],
					['v2', { productId: 'p2', title: {}, sku: 'CLO-1', soldBy: 'metre', onHand: 0 }],
				]),
		),
	};
	const books = {
		balancesAt: vi.fn(async (day: string) =>
			day === '2027-03-31' ? { led_sales: -2_500_000_000 } : { led_sales: -500_000_000 },
		),
	};
	const service = new TaxAuditQuantitiesService(
		events as never,
		stock as never,
		{
			getProfile: async () => (options.profile === undefined ? { kind: 'proprietorship' } : options.profile),
		} as never,
		{ turnoverFor: vi.fn(async () => options.confirmed ?? null) } as never,
		{ ruleSetEntries: vi.fn(async () => options.limits ?? LIMITS) } as never,
		{
			chart: async () => ({
				groups: [{ id: 'g_sales', parentId: null, systemKey: 'sales_accounts' }],
				ledgers: [
					{ id: 'led_sales', groupId: 'g_sales' },
					// A sales ledger with nothing in it.
					{ id: 'led_sales_export', groupId: 'g_sales' },
				],
			}),
		} as never,
		books as never,
	);
	return { service, events };
}

describe('the quantities of goods traded (Form 3CD clause 35)', () => {
	it('gives each item’s year by the day things happened, and the tax audit on the books’ sales', async () => {
		const { service, events } = build();
		const report = await service.report({ year: '2026-27' });
		expect(report).toMatchObject({
			year: '2026-27',
			from: '2026-04-01',
			to: '2027-03-31',
			// ₹2 crore of sales in the year: above ₹1 crore, within ₹10 crore — the cash share decides.
			taxAudit: {
				turnoverINR: 20_000_000,
				turnoverFrom: 'books',
				limitINR: 10_000_000,
				lowCashLimitINR: 100_000_000,
				applies: 'depends_on_cash_share',
			},
		});
		expect(report.items).toEqual([
			// On hand 12 and 3 on the way between locations: the company's own 15.
			expect.objectContaining({
				productId: 'p1',
				title: 'Banarasi saree',
				opening: 13,
				purchases: 20,
				sales: 18,
				closing: 15,
			}),
			expect.objectContaining({ productId: 'p2', title: 'CLO-1', soldBy: 'metre', opening: 0, closing: 0 }),
		]);
		expect(events.movedBySource).toHaveBeenCalledWith({
			after: '2026-03-31T18:29:59.999Z',
			until: '2027-03-31T18:29:59.999Z',
		});
	});

	it('reads the owner’s confirmed turnover first, and says when no limit is in force', async () => {
		const confirmed = await build({ confirmed: { businessINR: 150_000_000 } }).service.report({ year: '2026-27' });
		expect(confirmed.taxAudit).toMatchObject({
			turnoverINR: 150_000_000,
			turnoverFrom: 'confirmed',
			applies: 'yes',
		});
		const none = await build({ limits: [], profile: null }).service.report({ year: '2026-27' });
		expect(none.taxAudit).toMatchObject({ limitINR: null, applies: 'no_rule_data' });
		const july = await build({ profile: { kind: 'private_limited', financialYearStartMonth: 7 } }).service.report({
			year: '2026-27',
		});
		expect(july).toMatchObject({ from: '2026-07-01', to: '2027-06-30' });
	});

	it('answers on the reports route with accounts.index', async () => {
		const quantities = { report: vi.fn(async () => 'report') };
		expect(await new TaxAuditQuantitiesController(quantities as never).report({ year: '2026-27' })).toBe('report');
		expect(new Reflector().get(PERMISSIONS_KEY, TaxAuditQuantitiesController.prototype.report)).toEqual([
			'accounts.index',
		]);
		expect(Reflect.getMetadata('controllers', ReportsModule)).toContain(TaxAuditQuantitiesController);
		expect(Reflect.getMetadata('providers', ReportsModule)).toContain(TaxAuditQuantitiesService);
	});
});
