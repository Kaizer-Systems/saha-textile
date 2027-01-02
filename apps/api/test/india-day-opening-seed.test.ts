import { afterEach, beforeEach, expect, it, vi } from 'vitest';

/** The local opening-stock seed runs on import; the database is a stand-in and nothing is read from `.env`. */
const h = vi.hoisted(() => ({
	disconnect: vi.fn(async () => undefined),
	created: [] as Date[],
	check: vi.fn(async (_rows: Array<Record<string, unknown>>) => ({ rows: [] })),
}));
vi.mock('dotenv/config', () => ({}));
vi.mock('@saha-textile/adapters-db-mongo', () => {
	const plain = class {};
	const reads = (value: () => unknown) => {
		const read = { lean: () => ({ exec: async () => value() }) };
		return { ...read, select: () => read };
	};
	return {
		connectMongo: async () => undefined,
		disconnectMongo: h.disconnect,
		ProductVariantModel: {
			find: () =>
				reads(() =>
					h.created.map((_, n) => ({
						_id: `v${n}`,
						productId: `p${n}`,
						sku: `S${n}`,
						priceINR: 100,
						stock: { quantity: 1 },
					})),
				),
			updateMany: () => ({ exec: async () => undefined }),
			updateOne: () => ({ exec: async () => undefined }),
		},
		ProductModel: {
			find: () => reads(() => h.created.map((createdAt, n) => ({ _id: `p${n}`, soldBy: 'piece', createdAt }))),
		},
		InventoryLedgerModel: { distinct: () => ({ exec: async () => [] }) },
		InventoryCostLayerModel: { distinct: () => ({ exec: async () => [] }) },
		MongoAdminUserRepository: plain,
		MongoAdminUserRoleAssignmentRepository: plain,
		MongoAuditLogRepository: plain,
		MongoInventoryCostLayerRepository: plain,
		MongoInventorySettingsRepository: plain,
		MongoMediaAssetRepository: plain,
		MongoNumberAllocator: plain,
		MongoOpeningStockRepository: plain,
		MongoProductRepository: plain,
		MongoRoleRepository: plain,
		MongoSearchOutboxRepository: plain,
		MongoStockHoldRepository: plain,
		MongoStockMovement: plain,
		MongoStockReadRepository: plain,
		MongoTransactionManager: plain,
		MongoCompanyRepository: plain,
		MongoCashRepository: plain,
		MongoYearCloseRepository: plain,
		MongoDocumentNumberingRepository: plain,
		MongoLocationRepository: plain,
		MongoShopDetailsRepository: plain,
		MongoTaxInvoiceRepository: plain,
	};
});
vi.mock('../src/purchasing/opening-stock.service', () => ({
	OpeningStockService: class {
		check = h.check;
		post = async () => ({ number: 'OS/1', totalUnits: 0, totalValueINR: 0 });
	},
}));
vi.mock('../src/purchasing/opening-stock-days', () => ({
	OpeningStockDays: class {
		start = async () => '2027-04-02';
	},
}));
vi.mock('../src/purchasing/purchasing-support', () => ({ PurchasingSupport: class {} }));
vi.mock('../src/purchasing/stock-writer', () => ({ StockWriter: class {} }));

const argv = process.argv;
beforeEach(() => {
	vi.stubEnv('NODE_ENV', 'test');
	vi.stubEnv('MONGODB_HOST', '');
	vi.stubEnv('MONGODB_DB_NAME', 'saha_textile_local');
	process.argv = ['node', 'script.js', '--i-am-local'];
	vi.spyOn(console, 'log').mockImplementation(() => undefined);
	vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
	process.argv = argv;
	process.exitCode = undefined;
	vi.useRealTimers();
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
});

it('receives a product’s stock on the day in India it was made, and one made once the books had started by their eve', async () => {
	// Now is 02:30 on 1 April in India, still 31 March in UTC.
	vi.useFakeTimers({ now: new Date('2027-03-31T21:00:00.000Z'), toFake: ['Date'] });
	// The books start on 2 April. The last one is 1 April on UTC's clock, but 2 April in India.
	h.created = ['2027-03-31T18:29:59.999Z', '2027-03-31T20:30:00.000Z', '2027-04-01T18:30:00.000Z'].map(
		(at) => new Date(at),
	);
	await import('../src/seed-local-opening-stock.js');
	await vi.waitFor(() => expect(h.disconnect).toHaveBeenCalled());
	expect(h.check.mock.calls[0]?.[0]?.map((row) => row['receivedOn'])).toEqual(['2027-03-31', '2027-04-01', null]);
}, 60_000);
