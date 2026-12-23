import { Reflector } from '@nestjs/core';
import { MongoInsightsRepository } from '@saha-textile/adapters-db-mongo';
import { describe, expect, it } from 'vitest';

import { AppModule } from '../src/app.module';
import { PERMISSIONS_KEY } from '../src/auth/session.guard';
import { PersistenceModule } from '../src/infra/persistence.module';
import { INSIGHTS_REPOSITORY } from '../src/infra/tokens';
import { InsightsStoreController } from '../src/insights/insights-store.controller';
import { InsightsController } from '../src/insights/insights.controller';
import { InsightsModule } from '../src/insights/insights.module';
import { InsightsReportSources } from '../src/insights/insights-report-sources';

/** Business Insights routes: each hands its call to the right service and carries its permission. */

/** A service whose every method echoes its name and arguments. */
const echo = () =>
	new Proxy(
		{},
		{
			get:
				(_target, name) =>
				(...args: unknown[]) => ({ name, args }),
		},
	) as never;

const permissionsOf = (controller: object, method: string) =>
	new Reflector().get(PERMISSIONS_KEY, (controller as Record<string, () => void>)[method] as never);

describe('InsightsController', () => {
	const controller = new InsightsController(echo(), echo(), echo());
	const p = { userId: 'u1' } as never;
	const q = { preset: 'this_month' } as never;

	it.each([
		['overview', 'overview', [p, q]],
		['series', 'series', [p, q]],
		['breakdown', 'breakdown', [p, q]],
		['sourceBreakdown', 'breakdown', [p, q]],
		['restock', 'restock', [p]],
		['stockOuts', 'stockOuts', [p]],
		['ageing', 'ageing', [p]],
		['cover', 'cover', [p]],
		['sellThrough', 'sellThrough', [p]],
		['fabricColour', 'fabricColour', [p, q]],
		['gmroi', 'gmroi', [p, q]],
		['missed', 'missed', [p, q]],
		['suppliers', 'suppliers', [p, q]],
		['abc', 'abc', [p, q]],
		['rising', 'rising', [p]],
		['portfolio', 'portfolio', [p, q]],
		['basket', 'basket', [p, q]],
		['orderValues', 'orderValues', [p, q]],
		['returnReasons', 'returnReasons', [p, q]],
		['bridge', 'bridge', [p, q]],
		['calendar', 'calendar', [p]],
		['seasonWheel', 'seasonWheel', [p]],
		['festivalLift', 'festivalLift', [p]],
		['forecast', 'forecast', [p]],
		['rfm', 'rfm', [p]],
		['cohorts', 'cohorts', [p]],
		['repeatGap', 'repeatGap', [p]],
		['abroad', 'abroad', [p, q]],
		['unitEconomics', 'unitEconomics', [p, q]],
		['profit', 'profit', [p, q]],
		['costs', 'costs', [p, q]],
		['flow', 'flow', [p, q]],
		['delivery', 'delivery', [p, q]],
		['returnsByState', 'returnsByState', [p, q]],
		['demand', 'demand', [p, q]],
		['searchMisses', 'searchMisses', [p, q]],
	])('%s calls %s and needs insights.index', (route, method, args) => {
		expect((controller as unknown as Record<string, (...a: unknown[]) => unknown>)[route]?.(...args)).toEqual({
			name: method,
			args,
		});
		expect(permissionsOf(InsightsController.prototype, route)).toEqual(['insights.index']);
	});

	it('passes the chosen saree and event on', () => {
		expect(controller.reorder(p, { variant: 'v1' })).toEqual({ name: 'reorder', args: [p, 'v1'] });
		expect(controller.events(p, { event: 'ev1' })).toEqual({ name: 'events', args: [p, 'ev1'] });
	});
});

describe('InsightsStoreController', () => {
	const controller = new InsightsStoreController(echo());
	const p = { userId: 'u1' } as never;
	const body = { name: 'x' } as never;

	it.each([
		['access', [p], 'insights.index'],
		['saveSettings', [p, body], 'insights.manage'],
		['rebuild', [p], 'insights.manage'],
		['notes', [p, body], 'insights.index'],
		['addNote', [p, body], 'insights.create'],
		['deleteNote', [p, 'n1'], 'insights.create'],
		['charts', [p], 'insights.index'],
		['createChart', [p, body], 'insights.create'],
		['updateChart', [p, 'c1', body], 'insights.create'],
		['deleteChart', [p, 'c1'], 'insights.create'],
		['boards', [p], 'insights.index'],
		['createBoard', [p, body], 'insights.create'],
		['updateBoard', [p, 'b1', body], 'insights.index'],
		['deleteBoard', [p, 'b1'], 'insights.create'],
	])('%s hands over its call and needs %s', (route, args, permission) => {
		expect((controller as unknown as Record<string, (...a: unknown[]) => unknown>)[route]?.(...args)).toEqual({
			name: route,
			args,
		});
		expect(permissionsOf(InsightsStoreController.prototype, route)).toEqual([permission]);
	});
});

describe('InsightsModule', () => {
	it('is part of the app with both controllers', () => {
		expect(AppModule.forRoot({} as never).imports).toContain(InsightsModule);
		// The Insights maps bring their own controllers (insights-customer-map.test.ts checks its own).
		expect(Reflect.getMetadata('controllers', InsightsModule)).toEqual(
			expect.arrayContaining([InsightsController, InsightsStoreController]),
		);
		// B3: the report builder's sources are lent to the reports module.
		expect(Reflect.getMetadata('exports', InsightsModule)).toEqual([InsightsReportSources]);
		expect(Reflect.getMetadata('providers', InsightsModule)).toContain(InsightsReportSources);
	});
});

describe('the persistence module', () => {
	it('builds the Mongo Insights repository and lends it to the app', () => {
		const providers = Reflect.getMetadata('providers', PersistenceModule) as Array<{
			provide: unknown;
			useFactory?: () => unknown;
		}>;
		const row = providers.find((provider) => provider.provide === INSIGHTS_REPOSITORY);
		expect(row?.useFactory?.()).toBeInstanceOf(MongoInsightsRepository);
		expect(Reflect.getMetadata('exports', PersistenceModule)).toContain(INSIGHTS_REPOSITORY);
	});
});
