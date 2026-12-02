import { ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { INSIGHT_SIGN_IN_METHODS, InsightQuery } from '@saha-textile/contracts';
import { INSIGHT_SIGN_IN_ORDER, type InsightCustomerMapOrder } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { PERMISSIONS_KEY } from '../src/auth/session.guard';
import { InsightsCustomerMapController } from '../src/insights/insights-customer-map.controller';
import { CUSTOMER_MAP_LIMIT, InsightsCustomerMapService } from '../src/insights/insights-customer-map.service';
import { InsightsModule } from '../src/insights/insights.module';
import { context, fakeRepo, NOW, principal } from './insights-fixtures';

/** The customer map (Insights, Customers tab): customers placed where their orders were delivered. */

const sale = (over: Partial<InsightCustomerMapOrder> = {}): InsightCustomerMapOrder => ({
	orderId: 'o1',
	day: '2026-11-20',
	sales: 1000.456,
	country: 'IN',
	state: 'WB',
	city: 'Kolkata',
	returning: false,
	shop: true,
	locale: 'bn',
	gstin: false,
	...over,
});

const buyer = (customerId: string, orders: InsightCustomerMapOrder[]) => ({
	customerId,
	orders,
	account: true,
	providers: ['google'],
	password: false,
	preferredLocale: null,
});

describe('InsightsCustomerMapService', () => {
	it('answers each State with its name, Abroad as one tile and its countries', async () => {
		const repo = fakeRepo({
			customerMapFacts: vi.fn(async () => [
				buyer('c1', [sale(), sale({ orderId: 'o2', returning: true })]),
				buyer('c2', [sale({ orderId: 'o3', state: 'unlabelled' })]),
				// Billed in India for GST, delivered to London: abroad.
				buyer('c3', [sale({ orderId: 'o4', country: 'GB', state: null, city: 'London', gstin: true })]),
			]),
		});
		const service = new InsightsCustomerMapService(context(repo));
		const answer = await service.map(principal(), InsightQuery.parse({ preset: 'this_month', market: 'india' }));

		expect(answer.range).toEqual({ from: '2026-11-01', to: '2026-11-29' });
		expect(answer.refreshedAt).toBe(NOW.toISOString());
		expect(repo.customerMapFacts).toHaveBeenCalledWith(
			{ range: { from: '2026-11-01', to: '2026-11-29' }, filters: { market: 'india' } },
			CUSTOMER_MAP_LIMIT,
		);
		expect(repo.labels).toHaveBeenCalledWith('state', ['unlabelled', 'WB']);
		expect(answer.states.map((place) => [place.key, place.label, place.customers, place.sales])).toEqual([
			['unlabelled', 'unlabelled', 1, 1000.46],
			['WB', { en: 'L:WB' }, 1, 2000.91],
		]);
		expect(answer.states[1]).toMatchObject({ orders: 2, returning: 1, languages: [{ code: 'bn', customers: 1 }] });
		expect(answer.abroad).toMatchObject({ key: 'abroad', label: 'abroad', customers: 1, business: 1 });
		expect(answer.countries).toEqual([{ country: 'GB', customers: 1 }]);
	});

	it('answers no Abroad tile when nobody is abroad', async () => {
		const repo = fakeRepo({ customerMapFacts: vi.fn(async () => [buyer('c1', [sale()])]) });
		const answer = await new InsightsCustomerMapService(context(repo)).map(principal(), InsightQuery.parse({}));
		expect(answer.abroad).toBeNull();
		expect(answer.countries).toEqual([]);
	});

	it('is refused to a role without the Customers tab', async () => {
		const service = new InsightsCustomerMapService(context(fakeRepo()));
		await expect(
			service.map(principal(['insights.index'], 'u-mgr'), InsightQuery.parse({})),
		).rejects.toBeInstanceOf(ForbiddenException);
	});

	it('names the ways of signing in as the contracts do', () => {
		expect(INSIGHT_SIGN_IN_ORDER).toEqual(INSIGHT_SIGN_IN_METHODS);
	});
});

describe('InsightsCustomerMapController', () => {
	it('hands the call to the service and needs insights.index', () => {
		const map = vi.fn(() => 'answer');
		const controller = new InsightsCustomerMapController({ map } as never);
		const query = InsightQuery.parse({});
		expect(controller.map(principal(), query)).toBe('answer');
		expect(map).toHaveBeenCalledWith(principal(), query);
		expect(new Reflector().get(PERMISSIONS_KEY, InsightsCustomerMapController.prototype.map)).toEqual([
			'insights.index',
		]);
	});

	it('is part of the Insights module', () => {
		const reflect = (key: string) => Reflect.getMetadata(key, InsightsModule) as unknown[];
		expect(reflect('controllers')).toContain(InsightsCustomerMapController);
		expect(reflect('providers')).toContain(InsightsCustomerMapService);
	});
});
