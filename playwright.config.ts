import { defineConfig, devices } from '@playwright/test';

/**
 * The races between two API copies (e2e/two-copies, NCOPY-DESIGN §3.4) run only in their own project, which exists when
 * `pnpm e2e:stack -- --two-copies` names the copies in E2E_API_COPIES.
 */
const RACES = /\.race\.spec\.ts$/;

/**
 * The admin specs that take an order through its tax invoice, and the one that switches Tax invoices off for the whole
 * shop: they run in their own project (`admin-tax-invoices`).
 */
const TAX_INVOICES =
	/[\\/](order-days|orders|parcel-ends|split-shipments|stock|tax-invoice-email|tax-invoices-off)\.admin\.spec\.ts$/;

/**
 * The specs that date the books, and the one that changes the numbers of Settings › Date rules, which every page of the
 * shop and the admin follows: they run in their own project (`admin-money-screens`), after those that sell.
 */
const MONEY_SCREENS =
	/[\\/](books-dates|business-set-off|date-settings|eway-times|money-screens|opening-stock|party-money|tds-payments)\.admin\.spec\.ts$/;

/** The one that empties the details papers print, and the one that gives the company another name (`admin-shop-details`). */
const SHOP_DETAILS = /[\\/](shop-details|detail-changes)\.admin\.spec\.ts$/;

/**
 * Pays at the test gateway in every case, so it is listed only when the gateway simulator runs: in the gateway round of
 * `pnpm e2e:stack`, which names it in E2E_GATEWAY_SIMULATOR_URL.
 */
const NEEDS_GATEWAY = process.env['E2E_GATEWAY_SIMULATOR_URL'] ? [] : [/pay-at-gateway\.admin\.spec\.ts/];

/**
 * End-to-end tests against a running shop. Start the API and the storefront first, or point
 * `E2E_BASE_URL` at a production build. Uses the installed Chrome, so no browser download.
 */
export default defineConfig({
	testDir: './e2e',
	// The admin cases share one saved session, and a slow computer needs longer for them than its token lasts.
	globalSetup: './e2e/admin-session.ts',
	outputDir: process.env['E2E_OUTPUT'] ?? 'node_modules/.cache/playwright',
	fullyParallel: true,
	forbidOnly: !!process.env['CI'],
	retries: 0,
	workers: 4,
	timeout: 45_000,
	expect: { timeout: 10_000 },
	reporter: [['list']],
	use: {
		baseURL: process.env['E2E_BASE_URL'] ?? 'https://localhost:4200',
		ignoreHTTPSErrors: true,
		channel: 'chrome',
		trace: 'retain-on-failure',
		screenshot: 'only-on-failure',
	},
	projects: [
		// A test that only applies to one screen carries `@desktop-only` or `@phone-only`, and the other project leaves it
		// out, so every test listed runs (none reports as skipped).
		{
			name: 'desktop',
			testIgnore: [/admin/, RACES],
			grepInvert: /@phone-only/,
			use: { ...devices['Desktop Chrome'], channel: 'chrome' },
		},
		{
			name: 'phone',
			// proof.spec.ts checks data and server behaviour, proven once on the laptop project.
			testIgnore: [/admin/, /proof\.spec\.ts/, RACES],
			grepInvert: /@desktop-only/,
			use: { ...devices['Pixel 7'], channel: 'chrome' },
		},
		{ name: 'admin-setup', testMatch: /admin\.setup\.ts/, use: { channel: 'chrome' } },
		{
			name: 'admin',
			testMatch: /admin\.spec\.ts/,
			testIgnore: [/dark-mode\.admin\.spec\.ts/, SHOP_DETAILS, MONEY_SCREENS, TAX_INVOICES, ...NEEDS_GATEWAY],
			dependencies: ['admin-setup'],
			use: {
				...devices['Desktop Chrome'],
				channel: 'chrome',
				storageState: 'node_modules/.cache/playwright/admin-state.json',
			},
		},
		// Shop details empties the phone and the email papers print, and detail-changes renames the company for a moment: they
		// run after every other admin spec rather than beside the business flows that buy stock.
		{
			name: 'admin-shop-details',
			testMatch: SHOP_DETAILS,
			dependencies: ['admin'],
			use: {
				...devices['Desktop Chrome'],
				channel: 'chrome',
				storageState: 'node_modules/.cache/playwright/admin-state.json',
			},
		},
		// Create order to Delivered on the real screens, as the Order to Invoice flow goes: each piece checked on its
		// stock-out note, the note's tax invoice making the order Packed. As test data these specs give the pieces they
		// sell an older cost, which the business flows must not meet (they check that their saree leaves stock at the
		// cost of their own purchase), and the invoice reads Shop details, which the shop-details spec empties. So they
		// run after both; one file at a time, as both set the shop up first. The spec that switches Tax invoices off is
		// here for the same reason: with the switch off no order can be packed, so nothing that packs may run beside it.
		{
			name: 'admin-tax-invoices',
			testMatch: TAX_INVOICES,
			dependencies: ['admin-shop-details'],
			workers: 1,
			use: {
				...devices['Desktop Chrome'],
				channel: 'chrome',
				storageState: 'node_modules/.cache/playwright/admin-state.json',
			},
		},
		// The set-off spec and the screens of the books, stock and payroll date the books from last month, and those
		// screens switch payroll on, which every other spec sells without: they run once those are done. So do the
		// payments with TDS, which date the books and give the company its TAN.
		{
			name: 'admin-money-screens',
			testMatch: MONEY_SCREENS,
			dependencies: ['admin-tax-invoices'],
			workers: 1,
			use: {
				...devices['Desktop Chrome'],
				channel: 'chrome',
				storageState: 'node_modules/.cache/playwright/admin-state.json',
			},
		},
		// The light/dark comparison opens each signed-in screen once and switches it in place, so both modes show the
		// same data; its contrast checks read whole pages in each mode. It runs after every other project, when no test
		// is placing orders or changing products.
		{
			name: 'admin-visual',
			testMatch: /dark-mode\.admin\.spec\.ts/,
			dependencies: [
				'admin',
				'admin-shop-details',
				'admin-tax-invoices',
				'admin-money-screens',
				'desktop',
				'phone',
			],
			use: {
				...devices['Desktop Chrome'],
				channel: 'chrome',
				storageState: 'node_modules/.cache/playwright/admin-state.json',
			},
		},
		// Each race signs the test administrator in through the API itself and sends its requests to both copies.
		...(process.env['E2E_API_COPIES'] ? [{ name: 'races', testMatch: RACES, workers: 1 }] : []),
	],
});
