import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
	runDemoOrders: vi.fn(),
	clock: { set: vi.fn(), real: vi.fn(), restore: vi.fn() },
	exportCollections: vi.fn(async () => ({
		database: 'saha_textile_sandbox',
		takenAt: '2026-12-03T10:00:00.000Z',
		collections: { orders: [{ _id: 'ord_1' }, { _id: 'ord_2' }], customers: [{ _id: 'cus_1' }] },
	})),
	writeSnapshotFile: vi.fn(async () => undefined),
	loadPostalPlaces: vi.fn(async () => ({ places: 12, countries: 3, skipped: 0 })),
	gzipLines: vi.fn(() => 'lines'),
}));

vi.mock('../src/sandbox/demo-orders-tool', () => ({ runDemoOrders: h.runDemoOrders }));
vi.mock('../src/sandbox/replay-clock', () => ({ installReplayClock: () => h.clock }));
vi.mock('../src/bootstrap', () => ({ createApp: vi.fn() }));
vi.mock('../src/config/app-config', () => ({ loadConfig: () => ({ loaded: true }) }));
vi.mock('../src/insights/postal-places-load', () => ({ gzipLines: h.gzipLines, loadPostalPlaces: h.loadPostalPlaces }));
vi.mock('../src/sandbox/sandbox-snapshot-file', () => ({
	SANDBOX_RUNTIME_COLLECTIONS: ['authSessions'],
	writeSnapshotFile: h.writeSnapshotFile,
}));
vi.mock('@saha-textile/adapters-db-mongo', () => ({
	buildMongoConfig: () => ({ dbName: 'saha_textile_sandbox' }),
	InventoryCostLayerModel: { name: 'layers' },
	InventoryLedgerModel: { name: 'ledger' },
	ProductModel: { name: 'products' },
	ProductVariantModel: { name: 'variants' },
	MongoPostalPlaceRepository: class {},
	MongoSandboxStore: class {
		exportCollections = h.exportCollections;
	},
}));

const heldArgv = process.argv;
let out = '';
let err = '';

async function run(argv: string[]) {
	vi.resetModules();
	process.argv = ['node', 'sandbox-demo-orders.js', ...argv];
	await import('../src/sandbox-demo-orders.js');
	await vi.waitFor(() => expect(h.clock.restore).toHaveBeenCalled());
}

beforeEach(() => {
	out = '';
	err = '';
	vi.spyOn(process.stdout, 'write').mockImplementation(((text: string) => ((out += text), true)) as never);
	vi.spyOn(process.stderr, 'write').mockImplementation(((text: string) => ((err += text), true)) as never);
});

afterEach(() => {
	process.argv = heldArgv;
	process.exitCode = undefined;
	h.clock.restore.mockClear();
	vi.restoreAllMocks();
});

describe('the demo orders command (brief 16.5)', () => {
	it('passes its flags and the sandbox’s settings to the tool, with the replay clock', async () => {
		h.runDemoOrders.mockResolvedValueOnce({ placed: 600, outcomes: {}, failures: [] });
		await run(['--orders', '40', '--seed', '9', '--postal-places', 'places.gz', '--snapshot', 'demo.json.gz']);
		const [options, deps] = h.runDemoOrders.mock.calls[0] as [Record<string, unknown>, Record<string, never>];
		expect(options).toMatchObject({ orders: 40, seed: 9 });
		expect(String(options['postalPlaces'])).toMatch(/places\.gz$/);
		expect(String(options['snapshot'])).toMatch(/demo\.json\.gz$/);
		expect(deps).toMatchObject({ config: { loaded: true }, databaseName: 'saha_textile_sandbox', clock: h.clock });
		expect(typeof (deps as unknown as { typedStock: { take: unknown } }).typedStock.take).toBe('function');
		const { loadPostalPlaces, writeSnapshot, say } = deps as unknown as {
			loadPostalPlaces: (file: string, countries: string[]) => Promise<string>;
			writeSnapshot: (file: string) => Promise<string>;
			say: (line: string) => void;
		};
		expect(await loadPostalPlaces('places.gz', ['IN', 'US'])).toBe('Loaded 12 postal places in 3 countries.');
		expect(h.loadPostalPlaces).toHaveBeenCalledWith(
			'lines',
			expect.any(Object),
			expect.objectContaining({ only: new Set(['IN', 'US']) }),
		);
		const quiet = (h.loadPostalPlaces.mock.calls[0] as unknown as [unknown, unknown, { say: () => void }])[2];
		expect(quiet.say()).toBeUndefined();
		expect(await writeSnapshot('/tmp/demo.json.gz')).toBe(
			'Saved 3 documents of saha_textile_sandbox to /tmp/demo.json.gz',
		);
		expect(h.exportCollections).toHaveBeenCalledWith({ exclude: ['authSessions'] });
		say('a line');
		expect(out).toBe('a line\n');
		expect(process.exitCode).toBeUndefined();
	});

	it('runs 600 orders from the fixed seed by default, and exits 2 when some orders stopped', async () => {
		h.runDemoOrders.mockResolvedValueOnce({ placed: 590, outcomes: {}, failures: [{}] });
		await run([]);
		expect(h.runDemoOrders.mock.calls.at(-1)?.[0]).toMatchObject({
			orders: 600,
			seed: 20251001,
			postalPlaces: null,
			snapshot: null,
		});
		expect(process.exitCode).toBe(2);
	});

	it('says why it refused, and exits 1', async () => {
		h.runDemoOrders.mockRejectedValueOnce(new Error('Refused: not a sandbox'));
		await run([]);
		expect(err).toBe('Refused: not a sandbox\n');
		expect(process.exitCode).toBe(1);
		h.runDemoOrders.mockRejectedValueOnce('plain words');
		await run([]);
		expect(err).toContain('plain words\n');
	});
});
