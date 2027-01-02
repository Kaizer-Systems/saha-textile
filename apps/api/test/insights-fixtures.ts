import { InsightSettings } from '@saha-textile/contracts';
import { emptySums, type InsightSums, type InsightsRepository, type JobLeasePort } from '@saha-textile/core-domain';
import { vi } from 'vitest';

import type { AuthenticatedPrincipal } from '../src/auth/session.guard';
import { InsightsContext } from '../src/insights/insights-context';

import { MemoryLeases } from './cluster-memory-ports';

/** Shared fakes for the Business Insights API tests. Today is Sunday 29 Nov 2026 in India. */
export const NOW = new Date('2026-11-29T06:00:00.000Z');

export const SETTINGS = InsightSettings.parse({
	seasons: [
		{ id: 'puja26', name: { en: 'Puja shopping 2026' }, from: '2026-09-23', to: '2026-10-21' },
		{ id: 'puja25', name: { en: 'Puja shopping 2025' }, from: '2025-09-04', to: '2025-10-02' },
		{ id: 'wed26', name: { en: 'Wedding season 2026–27' }, from: '2026-11-15', to: '2027-02-15' },
	],
	attributeRoles: { fabric: 'fabric', colour: 'colour', occasion: null },
	kindLevel: 1,
	demandWeights: { faster: 25, hearts: 25, searches: 25, alerts: 25, soldOut: 25 },
	packingPerOrder: 20,
	tabAccess: [{ roleId: 'r-mgr', tabs: ['overview', 'sales'] }],
	revision: 3,
	updatedAt: null,
	updatedBy: null,
});

export const sums = (over: Partial<InsightSums> = {}): InsightSums => ({ ...emptySums(), ...over });

export const principal = (
	permissions: string[] = ['insights.index', 'stock.cost', 'accounts.index'],
	userId = 'u-owner',
): AuthenticatedPrincipal => ({
	userId,
	sessionId: 's1',
	audience: 'admin',
	role: null,
	permissions,
	// The session guard's own answer, worked out for every admin request.
	administrator: userId === 'u-owner',
});

/** The colours with a swatch; one of them has two. */
const PAINTED: Record<string, string[]> = { red: ['#b22222'], 'black-green': ['#000000', '#2e7d32'] };

export type FakeRepo = { [K in keyof InsightsRepository]: ReturnType<typeof vi.fn> };

export function fakeRepo(over: Partial<FakeRepo> = {}): FakeRepo {
	return {
		refresh: vi.fn(async () => ({ orders: 0, rows: 0 })),
		refreshState: vi.fn(async () => ({ watermark: NOW.toISOString(), refreshedAt: NOW.toISOString() })),
		grouped: vi.fn(async () => []),
		returnsByDay: vi.fn(async () => []),
		creditsByPart: vi.fn(async () => []),
		returnsGrouped: vi.fn(async () => []),
		returnsCube: vi.fn(async () => []),
		stockFacts: vi.fn(async () => []),
		purchaseFacts: vi.fn(async () => []),
		costFacts: vi.fn(async () => []),
		orderKinds: vi.fn(async () => []),
		customerOrders: vi.fn(async () => []),
		customerMapFacts: vi.fn(async () => []),
		variantDaily: vi.fn(async () => []),
		summaryLines: vi.fn(async () => []),
		reportNames: vi.fn(async () => ({ orders: {}, customers: {} })),
		labels: vi.fn(async (_dim: string, keys: string[]) =>
			Object.fromEntries(keys.filter((key) => key !== 'unlabelled').map((key) => [key, { en: `L:${key}` }])),
		),
		swatches: vi.fn(async (keys: string[]) =>
			Object.fromEntries(keys.filter((key) => key in PAINTED).map((key) => [key, PAINTED[key] as string[]])),
		),
		kinds: vi.fn(async () => []),
		attributes: vi.fn(async () => [{ code: 'fabric', name: { en: 'Fabric' } }]),
		stock: vi.fn(async () => []),
		balances: vi.fn(async (ids: string[], range: { from: string; to: string }) => {
			const days = Math.round((Date.parse(range.to) - Date.parse(range.from)) / 86_400_000) + 1;
			return new Map(ids.map((id) => [id, new Array<number>(days).fill(1)]));
		}),
		openingStock: vi.fn(async () => new Map()),
		received: vi.fn(async () => new Map()),
		reorderHistory: vi.fn(async () => ({ orders: [], arrivals: [] })),
		suppliers: vi.fn(async () => []),
		orderPaths: vi.fn(async () => []),
		deliveries: vi.fn(async () => []),
		returnReasons: vi.fn(async () => []),
		undeliveredByState: vi.fn(async () => new Map()),
		hearts: vi.fn(async () => new Map()),
		alerts: vi.fn(async () => new Map()),
		searchClicks: vi.fn(async () => new Map()),
		searchMisses: vi.fn(async () => ({ daily: true, rows: [] })),
		events: vi.fn(async () => []),
		expenses: vi.fn(async () => []),
		courierBilled: vi.fn(async () => ({ orders: 0, amount: 0 })),
		settings: vi.fn(async () => SETTINGS),
		saveSettings: vi.fn(async (input: object) => ({ ...SETTINGS, ...input, revision: 4 })),
		notes: vi.fn(async () => []),
		note: vi.fn(async () => null),
		addNote: vi.fn(async () => undefined),
		deleteNote: vi.fn(async () => true),
		charts: vi.fn(async () => []),
		chart: vi.fn(async () => null),
		saveChart: vi.fn(async (id: string, input: object, owner: { id: string; name: string }) => ({
			id,
			...input,
			ownerId: owner.id,
			ownerName: owner.name,
			revision: 0,
			createdAt: NOW.toISOString(),
			updatedAt: NOW.toISOString(),
		})),
		deleteChart: vi.fn(async () => true),
		boards: vi.fn(async () => []),
		board: vi.fn(async () => null),
		saveBoard: vi.fn(async (id: string, input: object, owner: { id: string; name: string }) => ({
			id,
			...input,
			ownerId: owner.id,
			ownerName: owner.name,
			revision: 0,
			createdAt: NOW.toISOString(),
			updatedAt: NOW.toISOString(),
		})),
		deleteBoard: vi.fn(async () => true),
		...over,
	};
}

/** A context whose clock is fixed, with an Administrator (`u-owner`) and a store manager (`u-mgr`). */
export function context(
	repo: FakeRepo,
	users: Record<string, { displayName?: string; username?: string; email?: string }> = {
		'u-owner': { displayName: 'Owner' },
	},
	leases: JobLeasePort = new MemoryLeases(),
): InsightsContext {
	const ctx = new InsightsContext(
		repo as never,
		{ findByKey: async () => ({ id: 'r-admin' }) } as never,
		{
			listActiveForUser: async (userId: string) =>
				userId === 'u-owner' ? [{ roleId: 'r-admin' }] : userId === 'u-mgr' ? [{ roleId: 'r-mgr' }] : [],
		} as never,
		{ findById: async (id: string) => users[id] ?? null } as never,
		leases,
		'api-a',
	);
	ctx.now = () => NOW;
	return ctx;
}
