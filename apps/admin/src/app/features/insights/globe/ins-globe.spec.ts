import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';

import { TranslocoService } from '@jsverse/transloco';
import { of, Subject } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { InsightsGlobeGateway } from '@core/insights/insights-globe.gateway';

import { InsGlobe } from './ins-globe';

import type { AtlasPlace } from '@shared/ui/order-atlas/order-atlas';

/** Insights dashboard › "Where orders come from": the card around the order globe. */

const place = (key: string): AtlasPlace => ({ key, count: 1, level: 'country', name: key, at: [0, 0], order: 0 });

function render() {
	const gateway = {
		places: vi.fn(async (_params: Record<string, unknown>) => ({
			range: { from: '2026-10-01', to: '2026-12-02' },
			places: [],
		})),
		orders: vi.fn(async () => ({
			range: { from: '2026-10-01', to: '2026-12-02' },
			total: 1,
			countries: ['AE', 'IN'],
			orders: [
				{
					id: 'o1',
					orderNumber: 'ST-1',
					createdAt: '2026-12-01T10:00:00Z',
					buyerName: '',
					totalINR: 900,
					status: 'placed',
				},
			],
		})),
	};
	const translate = vi.fn((key: string, params?: Record<string, unknown>) =>
		key === 'ord_status_unknown' ? key : params ? `${key}(${Object.values(params).join(',')})` : `«${key}»`,
	);
	const navigate = vi.fn(async () => true);
	const events$ = new Subject<{ type: string }>();
	TestBed.configureTestingModule({
		providers: [
			{ provide: InsightsGlobeGateway, useValue: gateway },
			{
				provide: TranslocoService,
				useValue: { translate, langChanges$: of('en'), getActiveLang: () => 'en', events$ },
			},
			{ provide: Router, useValue: { navigate } },
		],
	});
	TestBed.overrideComponent(InsGlobe, { set: { imports: [], template: '' } });
	const fixture = TestBed.createComponent(InsGlobe);
	fixture.componentRef.setInput('params', {
		preset: 'this_month',
		from: null,
		to: null,
		season: null,
		compare: 'last_year',
		channel: 'shop',
	});
	fixture.detectChanges();
	return { card: fixture.componentInstance, gateway, navigate, translate, events$ };
}

describe('InsGlobe', () => {
	it('writes its words again once the language file has loaded (a first visit draws before it arrives)', async () => {
		const { card, translate, events$ } = render();
		const before = { labels: card.labels(), format: card.format(), range: card.range() };
		expect(before.labels.world).toBe('«ins_globe_world»');
		translate.mockImplementation((key: string) =>
			key === 'ins_globe_world' ? 'World' : key === 'ins_preset_last_30_days' ? 'Last 30 days' : key,
		);
		// Another event, such as a load starting, changes nothing.
		events$.next({ type: 'translationLoadStart' });
		await new Promise((resolve) => setTimeout(resolve));
		expect(card.labels()).toBe(before.labels);
		events$.next({ type: 'translationLoadSuccess' });
		await new Promise((resolve) => setTimeout(resolve));
		const after = card.labels();
		expect(after).not.toBe(before.labels);
		expect(after.world).toBe('World');
		expect(card.format()).not.toBe(before.format);
		expect(card.range().label).toBe('Last 30 days');
		// A later file that changes none of its words (another part of the admin loading) keeps the globe as it is.
		const format = card.format();
		events$.next({ type: 'translationLoadSuccess' });
		await new Promise((resolve) => setTimeout(resolve));
		expect(card.labels()).toBe(after);
		expect(card.format()).toBe(format);
	});

	it('reads with its own dates and the page filters, and names the dates for the legend', async () => {
		const { card, gateway } = render();
		expect(card.labels().world).toBe('«ins_globe_world»');
		expect(card.format().count(1500)).toBe('1,500');
		expect(card.range()).toMatchObject({ from: '', to: '', label: '«ins_preset_last_30_days»' });
		await card.source.counts('country', [place('Asia')], card.range());
		expect(gateway.places).toHaveBeenCalledWith(
			expect.objectContaining({
				channel: 'shop',
				preset: 'last_30_days',
				compare: 'none',
				level: 'country',
				atContinent: 'Asia',
			}),
		);
		expect(gateway.places.mock.calls[0]?.[0]).not.toHaveProperty('season');
		card.pick('this_quarter');
		expect(card.range().label).toBe('«ins_preset_this_quarter»');
		// Custom range: the admin's range picker.
		card.setCustom({ period: 'custom', from: '2026-11-01', to: '2026-11-15' });
		expect(card.preset()).toBe('custom');
		expect(card.range()).toMatchObject({
			from: '2026-11-01',
			to: '2026-11-15',
			label: '1 «ins_month_11» 2026 – 15 «ins_month_11» 2026',
		});
		await card.source.counts('continent', [], card.range());
		expect(gateway.places).toHaveBeenLastCalledWith(
			expect.objectContaining({ preset: 'custom', from: '2026-11-01', to: '2026-11-15' }),
		);
		// Custom picked before any dates came: the preset stays until they do.
		card.custom.set(null);
		expect(card.range().label).toBe('«ins_preset_custom»');
	});

	it('names statuses and walk-in buyers, opens an order, and opens Orders on a place and its dates', async () => {
		const { card, gateway, navigate } = render();
		const path = [place('Asia')];
		const orders = await card.source.orders(path, card.range(), 40);
		expect(gateway.orders).toHaveBeenCalledWith(expect.objectContaining({ atContinent: 'Asia', limit: 40 }));
		expect(orders.rows[0]).toMatchObject({ who: '«ins_globe_walk_in»', status: '«ord_status_placed»' });
		card.openOrder(orders.rows[0] as never);
		expect(navigate).toHaveBeenCalledWith(['/order/details', 'o1']);
		card.openAll({ path });
		expect(navigate).toHaveBeenLastCalledWith(['/order'], {
			queryParams: { from: '2026-10-01', to: '2026-12-02', country: 'AE,IN' },
		});
		card.openAll({ path: [place('Europe')] });
		expect(navigate).toHaveBeenLastCalledWith(['/order'], {
			queryParams: { from: '2026-10-01', to: '2026-12-02' },
		});
		gateway.orders.mockResolvedValueOnce({
			range: { from: '2026-10-01', to: '2026-12-02' },
			total: 1,
			countries: undefined as never,
			orders: [
				{
					id: 'o2',
					orderNumber: 'ST-2',
					createdAt: '2026-12-01T10:00:00Z',
					buyerName: 'Rupa Sen',
					totalINR: 1,
					status: 'unknown',
				},
			],
		});
		const unnamed = await card.source.orders([place('Africa')], card.range(), 40);
		expect(unnamed.rows[0]).toMatchObject({ who: 'Rupa Sen', status: 'unknown' });
		card.openAll({ path: [place('Africa')] });
		expect(navigate).toHaveBeenLastCalledWith(['/order'], {
			queryParams: { from: '2026-10-01', to: '2026-12-02' },
		});
	});
});
