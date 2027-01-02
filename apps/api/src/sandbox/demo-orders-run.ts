import { istDay } from '@saha-textile/core-domain';

import {
	type DemoOrderPlan,
	type DemoPlace,
	type DemoStep,
	DEMO_ORDERS_DEFAULT_SEED,
	seededRandom,
	tally,
} from './demo-orders-plan';
import type { DemoTypedStock } from './demo-typed-stock';

/**
 * Places the planned demo orders through the admin's own routes (brief 16.5): the checkout's quote and Place order,
 * payment requests and their check, the status steps with packing ticks, parcels and delivery, returns with their
 * credit notes and refunds, cancellations and receipts on account. Each step runs at its planned moment on the
 * replay clock, signed in as the demo Administrator, so the totals, documents, books and Insights summaries are the
 * ones those routes make. A refused step is written down and that order goes no further; the others carry on.
 *
 * First it sets the demo shop up the way an owner would in Settings, through the same routes, and only what is
 * missing, all dated the first day of the books (1 April 2025): the demo catalogue's stock as an opening-stock load
 * with its value as the books' opening balance (and the bank's), the GSTIN and a warehouse, tax invoices, a bank for UPI, card and PayPal, PayPal for foreign
 * currencies, the four other currencies, the shop's two shipping rule sets with exports billed to India, an HSN code
 * on each category, and three business buyers with credit.
 */

export interface DemoAnswer {
	status: number;
	json: unknown;
}

/** The admin API as the demo Administrator: `signIn` starts a fresh session at the clock's moment. */
export interface DemoApi {
	call(method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown): Promise<DemoAnswer>;
	signIn(): Promise<void>;
}

export interface DemoClock {
	set(at: string): void;
}

export interface DemoRunResult {
	placed: number;
	outcomes: Record<string, number>;
	failures: Array<{ n: number; step: DemoStep; status: number; message: string }>;
}

type Json = Record<string, unknown>;
type Card = { productId: string; hasVariants: boolean; soldBy: string; stock: number | null; isBundle?: boolean };
/** A product that can be ordered, with the pieces the run has not yet used. */
type Shelf = { productId: string; stock: number };
type OrderDetail = {
	order: {
		id: string;
		orderNumber: string;
		revision: number;
		totalINR: number;
		currency: string;
		lines: Array<{ lineId: string }>;
	};
	payments: Array<{ state: string }>;
	requests: Array<{ id: string }>;
};

/** A refusal from a route, with what it said. */
export class DemoStepRefused extends Error {
	constructor(
		readonly status: number,
		readonly body: unknown,
		what: string,
	) {
		super(`${what}: ${status} ${JSON.stringify(body).slice(0, 300)}`);
		this.name = 'DemoStepRefused';
	}
}

/** The setup's own moment: the first day of the financial year before the orders begin. */
export const DEMO_SETUP_AT = '2025-04-01T04:30:00.000Z';
const BOOKS_FROM = '2025-04-01';
/** Opening stock rows per load, so each posting stays a small transaction. */
const OPENING_ROWS_PER_LOAD = 400;
/** The demo cost of opening stock: this share of the selling price, as the local opening-stock seed uses. */
const OPENING_COST_PERCENT = 55;
const SEED_GSTIN = '19AAKCS1234D1ZJ';
/** What Settings › Company asks of a private limited company before it is saved. */
const DEMO_COMPANY = {
	kind: 'private_limited',
	cin: 'U52100WB2025PTC123456',
	directors: [
		{ id: 'dir_demo_a', name: 'Arindam Demo', din: '01234567', since: BOOKS_FROM, paidAs: 'none' },
		{ id: 'dir_demo_b', name: 'Rupa Demo', din: '07654321', since: BOOKS_FROM, paidAs: 'none' },
	],
};

const BUSINESSES = [
	{
		legalName: 'Bose Handloom House',
		gstin: '19AAHFB4821K1ZB',
		stateCode: '19',
		line: '18 College Street',
		city: 'Kolkata',
		pin: '700073',
	},
	{
		legalName: 'Mehta Saree Emporium',
		gstin: '24AAJFM7305L1Z4',
		stateCode: '24',
		line: '9 Relief Road',
		city: 'Ahmedabad',
		pin: '380001',
	},
	{
		legalName: 'Iyer Silks',
		gstin: '33AAEFI2290M1ZA',
		stateCode: '33',
		line: '42 Usman Road',
		city: 'Chennai',
		pin: '600017',
	},
] as const;

const COURIERS_INDIA = ['Delhivery', 'Blue Dart', 'DTDC', 'Ekart'] as const;
const COURIERS_ABROAD = ['DHL Express', 'FedEx', 'Aramex'] as const;

/** HSN by what a category holds: silk sarees and fabrics 5007, cotton 5208, the rest man-made 5407 (all 5% GST). */
export function hsnForCategory(name: string): string {
	if (/silk|banarasi|katan|tussar|baluchari|muga|kanjivaram|kanchipuram|organza/i.test(name)) return '5007';
	if (/cotton|tant|jamdani|khadi|handloom|mulmul|linen/i.test(name)) return '5208';
	return '5407';
}

const asJson = (value: unknown): Json => (value && typeof value === 'object' ? (value as Json) : {});
/** The API's CSRF refusal (`403` with `reason: csrf_rejected`): the session behind the token has gone. */
const refusedForCsrf = (answer: DemoAnswer): boolean =>
	answer.status === 403 && asJson(asJson(answer.json)['error'])['reason'] === 'csrf_rejected';

/** A list route's rows, whether it answers a bare list or one under `items` or `rows`. */
const rows = (value: unknown): Json[] => {
	if (Array.isArray(value)) return value as Json[];
	const body = asJson(value);
	return (body['items'] ?? body['rows'] ?? []) as Json[];
};

export class DemoOrdersRun {
	private readonly ids = new Map<number, string>();
	private readonly broken = new Set<number>();
	private readonly failures: DemoRunResult['failures'] = [];
	private bankLedgerId = '';
	/** What the opening stock loaded in this run is worth at cost, for the books' opening balance. */
	private openingValueINR = 0;
	private businessIds: string[] = [];
	private customers: Array<{ id: string; name: string; phone: string | null }> = [];
	private cards: Shelf[] = [];
	private readonly random: () => number;

	constructor(
		private readonly api: DemoApi,
		private readonly clock: DemoClock,
		private readonly seed = DEMO_ORDERS_DEFAULT_SEED,
		private readonly say: (line: string) => void = () => undefined,
		private readonly typedStock: DemoTypedStock | null = null,
	) {
		this.random = seededRandom(seed ^ 0x5eed);
	}

	/** A call that must succeed. */
	private async ok<T = Json>(method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown): Promise<T> {
		let answer = await this.api.call(method, path, body);
		if (answer.status === 401 || refusedForCsrf(answer)) {
			// A session made at a replayed moment can be swept by the database's expiry check, taking its CSRF token
			// with it; sign in again once.
			await this.api.signIn();
			answer = await this.api.call(method, path, body);
		} else if (answer.status >= 500) {
			// Once more after a server error: the address checks read the map files from storage, which can stall.
			answer = await this.api.call(method, path, body);
		}
		if (answer.status >= 300) throw new DemoStepRefused(answer.status, answer.json, `${method} ${path}`);
		return answer.json as T;
	}

	/* -------------------------------------------------------------------------------------- setup ---- */

	async setUp(): Promise<void> {
		this.clock.set(DEMO_SETUP_AT);
		await this.api.signIn();
		await this.startBooks();
		await this.openStock();
		const registrations = rows(await this.ok('GET', '/admin/company/registrations'));
		const registration =
			registrations[0] ??
			(await this.ok<Json>('POST', '/admin/company/registrations', {
				gstin: SEED_GSTIN,
				legalName: 'Saha Textile Demo Private Limited',
				tradeName: 'Saha Textile',
				terms: { from: BOOKS_FROM, kind: 'regular', scheme: 'monthly' },
			}));
		const features = await this.ok<{ rows: Array<{ key: string; on: boolean }>; updatedAt: string | null }>(
			'GET',
			'/admin/company/features',
		);
		const wanted = ['locations', 'exports', 'business_accounts', 'paypal', 'tax_invoices'];
		if (wanted.some((key) => !features.rows.find((row) => row.key === key)?.on)) {
			const on = Object.fromEntries(features.rows.map((row) => [row.key, row.on || wanted.includes(row.key)]));
			await this.ok('PUT', '/admin/company/features', { on, expectedUpdatedAt: features.updatedAt });
		}
		const location =
			rows(await this.ok('GET', '/admin/locations'))[0] ??
			(await this.ok<Json>('POST', '/admin/locations', {
				name: 'Kolkata warehouse',
				shortCode: 'KOL',
				warehouse: true,
				shipsOnline: true,
				courierPickup: true,
				address: '12 Burrabazar Street',
				pin: '700007',
				city: 'Kolkata',
				stateCode: '19',
				gstRegistrationId: registration['id'],
				hours: [],
				shifts: [],
				cashLimitINR: null,
				cashLimitTell: 'business',
				biometricColumns: null,
			}));
		await this.openingBalances(String(location['id']));
		await this.setUpMoney();
		await this.setUpShipping();
		await this.setUpCatalogue();
		await this.setUpBusinesses();
		this.say('The demo shop is set up.');
	}

	/** The demo company, with the day its books start: opening stock stands on the day before. A saved one stays. */
	private async startBooks(): Promise<void> {
		const company = await this.ok<Json & { booksStartOn: string | null; updatedAt: string | null }>(
			'GET',
			'/admin/company',
		);
		if (company.booksStartOn) return;
		await this.ok('PUT', '/admin/company', {
			profile: { ...company, ...DEMO_COMPANY, booksStartOn: BOOKS_FROM },
			expectedUpdatedAt: company.updatedAt,
		});
	}

	/**
	 * The demo catalogue's typed stock becomes opening stock, keyed on the books' first day through the Opening stock
	 * check and post, so every sale comes after the stock it sells. Then no load may be keyed after that day: one loaded
	 * later (by the local opening-stock seed, say) would show stock sold before it existed, so the run stops.
	 */
	private async openStock(): Promise<void> {
		if (this.typedStock) {
			const typed = await this.typedStock.take();
			let loaded = 0;
			for (let at = 0; at < typed.length; at += OPENING_ROWS_PER_LOAD) {
				const rows = typed.slice(at, at + OPENING_ROWS_PER_LOAD).map((row, index) => ({
					row: index + 2,
					sku: row.sku,
					quantity: row.quantity,
					unitCostINR: Math.round(row.sellingINR * OPENING_COST_PERCENT) / 100,
					// The day before the books start.
					receivedOn: null,
					note: 'Demo opening stock',
				}));
				const checked = await this.ok<{ rows: Array<{ sku: string; result: string }> }>(
					'POST',
					'/admin/opening-stock/check',
					{ rows },
				);
				const refused = checked.rows.filter((row) => row.result !== 'ready').map((row) => row.sku);
				await this.typedStock.giveBack(refused);
				const ready = rows.filter((row) => !refused.includes(row.sku));
				if (!ready.length) continue;
				const load = await this.ok<{ totalValueINR: number }>('POST', '/admin/opening-stock', {
					rows: ready,
					requestKey: `sandbox-demo-opening-${BOOKS_FROM}-${at}`,
				});
				loaded += ready.length;
				this.openingValueINR += load.totalValueINR;
			}
			if (typed.length)
				this.say(
					`Opening stock for books from ${BOOKS_FROM}: ${loaded} SKUs (${typed.length - loaded} refused).`,
				);
		}
		const loads = rows(await this.ok('GET', '/admin/opening-stock')) as Array<{ number: string; postedAt: string }>;
		const late = loads.find((load) => istDay(load.postedAt) > BOOKS_FROM);
		if (late) {
			throw new Error(
				`Opening stock ${late.number} was posted on ${istDay(late.postedAt)}, after the books begin: build the sandbox without seed:local-opening-stock, so the demo orders load it on ${BOOKS_FROM}.`,
			);
		}
	}

	/**
	 * The opening stock's value enters the books as their opening balance, through the books import (one opening
	 * journal as at 31 March 2025, the day before the books start): Stock in hand against Capital, the stock the owners
	 * brought in. Only for stock loaded in this run, so a second run brings nothing in twice.
	 */
	private async openingBalances(locationId: string): Promise<void> {
		if (!this.openingValueINR) return;
		const value = this.openingValueINR.toFixed(2);
		await this.ok('POST', '/admin/accounts/import', {
			source: 'template_csv',
			start: 'date',
			startOn: BOOKS_FROM,
			fileName: 'demo-opening-stock.csv',
			text: `Ledger,Group,Debit,Credit\nStock in hand,Stock-in-Hand,${value},\nCapital,Capital Account,,${value}\n`,
			locationId,
			choices: [],
		});
		this.say(`Opening balances as at the day before ${BOOKS_FROM}: stock in hand ₹${value} against capital.`);
	}

	private async setUpMoney(): Promise<void> {
		const banks = rows(await this.ok('GET', '/admin/accounts/banks'));
		const bank =
			banks[0] ??
			(await this.ok<Json>('POST', '/admin/accounts/banks', {
				kind: 'current',
				ifsc: 'HDFC0000001',
				bankName: 'HDFC Bank',
				holder: 'Saha Textile',
				number: '50200012345678',
				shortName: 'HDFC current',
				openingINR: 0,
				openingOn: BOOKS_FROM,
			}));
		this.bankLedgerId = String(bank['ledgerId']);
		const methods = rows(await this.ok('GET', '/admin/payment-methods'));
		for (const id of ['pm_upi', 'pm_card']) {
			const method = methods.find((row) => row['id'] === id);
			if (method && !(method['paysInto'] as unknown[]).length) {
				await this.ok('POST', `/admin/payment-methods/${id}/bank`, {
					bankAccountId: bank['id'],
					from: BOOKS_FROM,
					version: method['version'],
				});
			}
		}
		const routing = await this.ok<{ settings: Json & { revision: number; paysInto: Record<string, unknown[]> } }>(
			'GET',
			'/admin/payments/routing',
		);
		if (!routing.settings['paypalTakesNewPayments'] || !routing.settings.paysInto['paypal']?.length) {
			await this.ok('POST', '/admin/payments/routing', {
				...routing.settings,
				paypalTakesNewPayments: true,
				testMode: { ccavenue: false, razorpay: false, paypal: true },
				paysInto: { ...routing.settings.paysInto, paypal: [{ bankAccountId: bank['id'], from: BOOKS_FROM }] },
			});
		}
		const fx = await this.ok<{ currencies: Array<{ code: string; enabled: boolean }> }>('GET', '/admin/fx');
		for (const [code, inrPerUnit] of [
			['GBP', 107.5],
			['AED', 22.7],
			['SGD', 64.5],
			['CAD', 61],
		] as const) {
			if (!fx.currencies.find((row) => row.code === code)?.enabled) {
				await this.ok('POST', `/admin/fx/currencies/${code}`, { inrPerUnit, enabled: true });
			}
		}
	}

	/** Saha Textile's two rule sets, as the end-to-end business setup makes them: ₹100 a discounted piece in India. */
	private async setUpShipping(): Promise<void> {
		const overview = await this.ok<{ settings: { abroadPolicy?: string; revision: number } | null }>(
			'GET',
			'/admin/shipping/overview',
		);
		if (overview.settings?.abroadPolicy === 'exportOffIndianInvoice') return;
		const make = async (use: 'domestic' | 'international', draft: unknown) => {
			const made = await this.ok<{ ruleSet: { id: string } }>('POST', '/admin/shipping/rule-sets', {
				name: `Saha Textile — ${use === 'domestic' ? 'Domestic' : 'International'}`,
				description: '',
				use,
				copyFromId: null,
			});
			const id = made.ruleSet.id;
			const opened = await this.ok<{ ruleSet: { name: string; use: string; revision: number } }>(
				'GET',
				`/admin/shipping/rule-sets/${id}`,
			);
			const saved = await this.ok<{ ruleSet: { revision: number } }>('POST', `/admin/shipping/rule-sets/${id}`, {
				name: opened.ruleSet.name,
				description: '',
				use: opened.ruleSet.use,
				draft,
				testCarts: [],
				revision: opened.ruleSet.revision,
			});
			await this.ok('POST', `/admin/shipping/rule-sets/${id}/activate`, {
				revision: saved.ruleSet.revision,
				acceptChanges: [],
			});
			return id;
		};
		const domestic = await make('domestic', {
			steps: [
				{
					id: 'step-1',
					scope: 'eachLine',
					combine: 'sum',
					node: {
						kind: 'if',
						id: 'if-1',
						when: {
							kind: 'group',
							id: 'when-1',
							join: 'all',
							items: [{ kind: 'condition', id: 'c-1', field: 'line.discounted', op: 'is', value: true }],
						},
						then: {
							kind: 'result',
							id: 'r-1',
							result: { kind: 'productCharge', charge: 'domestic', per: 'unit' },
						},
						otherwise: { kind: 'result', id: 'r-2', result: { kind: 'free' } },
					},
				},
			],
			adjust: [],
		});
		const international = await make('international', {
			steps: [
				{
					id: 'step-1',
					scope: 'wholeCart',
					combine: 'sum',
					node: {
						kind: 'result',
						id: 'r-1',
						result: {
							kind: 'firstAndFurther',
							first: { from: 'product', charge: 'internationalFirst' },
							further: { from: 'product', charge: 'internationalFurther' },
							count: 'acrossCart',
						},
					},
				},
			],
			adjust: [],
		});
		await this.ok('POST', '/admin/shipping/settings', {
			homeCountry: 'IN',
			domestic: { kind: 'ruleSet', ruleSetId: domestic },
			international: { kind: 'ruleSet', ruleSetId: international },
			mixedRuleSets: 'sum',
			defaultCharges: { domestic: 100, internationalFirst: 2000, internationalFurther: 900 },
			abroadPolicy: 'exportOffIndianInvoice',
			abroadOptions: { askForHomeAddress: true, holdPackingUntilComplete: true },
			revision: overview.settings?.revision ?? 0,
		});
	}

	/** Each category with products gets its HSN code, and its products with it (tax invoices need one). */
	private async setUpCatalogue(): Promise<void> {
		const categories = rows(await this.ok('GET', '/admin/catalog/categories'));
		for (const category of categories) {
			if (!category['productCount'] || category['hsnCode']) continue;
			const name = asJson(category['name']);
			await this.ok('POST', `/admin/catalog/categories/${String(category['id'])}`, {
				name,
				description: category['description'],
				seoTitle: category['seoTitle'],
				seoDescription: category['seoDescription'],
				slug: category['slug'],
				parentId: category['parentId'],
				alsoUnder: category['alsoUnder'],
				hsnCode: hsnForCategory(String(name['en'])),
				updateProductsHsn: true,
				expectedUpdatedAt: category['updatedAt'],
			});
		}
	}

	private async setUpBusinesses(): Promise<void> {
		const existing = rows(await this.ok('GET', '/admin/businesses?pageSize=100'));
		this.businessIds = [];
		for (const business of BUSINESSES) {
			const found = existing.find((row) => row['legalName'] === business.legalName);
			const made =
				found ??
				(await this.ok('POST', '/admin/businesses', {
					legalName: business.legalName,
					businessType: 'partnership',
					kind: 'regular',
					gstin: business.gstin,
					pan: business.gstin.slice(2, 12),
					stateCode: business.stateCode,
					registeredAddress: { line: business.line, city: business.city, pin: business.pin },
					abroad: null,
					contacts: [],
					sellsToUs: false,
					customer: { zoneId: 'zone_retail', creditLimitINR: 500_000, creditDays: 30 },
				}));
			this.businessIds.push(String(asJson(made)['id'] ?? asJson(asJson(made)['business'])['id']));
		}
	}

	/* ------------------------------------------------------------------------------------- orders ---- */

	/** Who can buy and what can be bought, read once from the demo data. */
	async load(): Promise<void> {
		const customers = rows(await this.ok('GET', '/admin/customers?pageSize=200&sort=createdAt'));
		this.customers = customers
			.map((row) => ({
				id: String(row['id']),
				name: String(row['displayName'] ?? 'Demo Customer'),
				phone: (row['phone'] as string | null) ?? null,
			}))
			.sort((a, b) => a.id.localeCompare(b.id));
		const missing = new Error('The demo data has no customers or no products: run the sandbox seed steps first.');
		if (!this.customers.length) throw missing;
		const found: Card[] = [];
		for (let page = 1; ; page += 1) {
			const items = rows(await this.ok('GET', `/admin/orders/cards?pageSize=60&page=${page}&currency=INR`));
			found.push(...(items as unknown as Card[]));
			if (items.length < 60) break;
		}
		this.cards = found
			.filter((card) => !card.hasVariants && card.soldBy === 'piece' && !card.isBundle && (card.stock ?? 0) > 0)
			.map((card) => ({ productId: card.productId, stock: card.stock as number }));
		// The create-order cart says which of them can be ordered at all (live, priced, on sale here).
		const refused = new Set<string>();
		const buyer = { kind: 'person', customerId: (this.customers[0] as { id: string }).id };
		for (let at = 0; at < this.cards.length; at += 40) {
			const priced = await this.ok<{ lines: Array<{ productId: string; problem: string | null }> }>(
				'POST',
				'/admin/orders/cart',
				{
					buyer,
					currency: 'INR',
					lines: this.cards
						.slice(at, at + 40)
						.map((card) => ({ productId: card.productId, quantity: 1, variationId: null, addons: [] })),
				},
			);
			for (const line of priced.lines) if (line.problem) refused.add(line.productId);
		}
		this.cards = this.cards.filter((card) => !refused.has(card.productId));
		if (!this.cards.length) throw missing;
	}

	async run(plans: readonly DemoOrderPlan[]): Promise<DemoRunResult> {
		const steps = plans
			.flatMap((plan) => plan.steps.map((step, index) => ({ plan, step: step.step, at: step.at, index })))
			.sort((a, b) => a.at.localeCompare(b.at) || a.plan.n - b.plan.n || a.index - b.index);
		let done = 0;
		for (const { plan, step, at } of steps) {
			if (this.broken.has(plan.n)) continue;
			this.clock.set(at);
			try {
				await this.api.signIn();
				await this.apply(plan, step, at);
			} catch (error) {
				this.broken.add(plan.n);
				const refused = error instanceof DemoStepRefused ? error : null;
				this.failures.push({
					n: plan.n,
					step,
					status: refused?.status ?? 0,
					message: (error as Error).message.slice(0, 300),
				});
			}
			done += 1;
			if (done % 250 === 0) this.say(`${done} of ${steps.length} steps done.`);
		}
		const placed = plans.filter((plan) => this.ids.has(plan.n) && !this.broken.has(plan.n));
		return { placed: placed.length, outcomes: tally(placed.map((plan) => plan.outcome)), failures: this.failures };
	}

	private detail(n: number): Promise<OrderDetail> {
		return this.ok<OrderDetail>('GET', `/admin/orders/${this.ids.get(n)}`);
	}

	private async move(n: number, to: string, extra: Json = {}): Promise<void> {
		const { order } = await this.detail(n);
		await this.ok('POST', `/admin/orders/${order.id}/status`, { to, revision: order.revision, ...extra });
	}

	private reference(prefix: string, digits: number): string {
		return `${prefix}${String(Math.floor(this.random() * 10 ** digits)).padStart(digits, '0')}`;
	}

	/** A delivery or invoice address; the phone is the demo customer's own made-up Indian mobile. */
	private address(plan: DemoOrderPlan, place: DemoPlace, countryCode: string, name: string, phone: string | null) {
		return {
			fullName: name,
			line1: `${plan.house} ${place.street}`,
			city: place.city,
			state: place.state,
			subdivisionCode: place.subdivisionCode,
			postalCode: place.postalCode,
			countryCode,
			mobile: { countryCallingCode: '91', number: (phone ?? '+919000000000').replace(/^\+91/, '') },
		};
	}

	/** The products for a plan's lines: each fraction picks among those with the pieces still in stock. */
	private linesFor(plan: DemoOrderPlan) {
		const lines: Array<{ productId: string; quantity: number; variationId: null; addons: [] }> = [];
		for (const line of plan.lines) {
			const inStock = this.cards.filter(
				(card) => card.stock >= line.quantity && !lines.some((taken) => taken.productId === card.productId),
			);
			const card = inStock[Math.floor(line.pick * inStock.length)];
			if (!card) continue;
			card.stock -= line.quantity;
			lines.push({ productId: card.productId, quantity: line.quantity, variationId: null, addons: [] });
		}
		if (!lines.length) throw new Error('No product left in stock for this order.');
		return lines;
	}

	private async create(plan: DemoOrderPlan, day: string): Promise<void> {
		const customer = this.customers[Math.floor(plan.buyer * this.customers.length)] as (typeof this.customers)[0];
		const businessId = plan.business === null ? undefined : this.businessIds[plan.business];
		const buyer = businessId ? { kind: 'business', businessId } : { kind: 'person', customerId: customer.id };
		const base = {
			cart: { buyer, currency: plan.currency, lines: this.linesFor(plan) },
			delivery: {
				kind: 'new',
				address: this.address(plan, plan.place, plan.countryCode, customer.name, customer.phone),
				saveAs: null,
			},
			billing: null,
			indianInvoiceAddress:
				plan.indianInvoice && plan.invoiceAtCheckout
					? this.address(plan, plan.indianInvoice, 'IN', customer.name, customer.phone)
					: null,
			couponCodes: [],
			comment: null,
			idempotencyKey: `sandbox-demo-${this.seed}-${plan.n}`,
		};
		const quote = await this.ok<{ totals: { totalINR: number } }>('POST', '/admin/orders/checkout/quote', {
			...base,
			payment: { method: 'keepOpen' },
		});
		const paid = (method: 'upi' | 'card' | 'bankTransfer', reference: string) => ({
			method: 'manual',
			payment: {
				method,
				amountINR: quote.totals.totalINR,
				reference,
				receivedOn: day,
				...(method === 'card' ? { methodId: 'pm_card' } : {}),
			},
		});
		const payment = {
			upi: () => paid('upi', this.reference('UPI ', 12)),
			card: () => paid('card', this.reference('Card ending ', 4)),
			bankTransfer: () => paid('bankTransfer', this.reference('NEFT N', 10)),
			onAccount: () => ({ method: 'onAccount', creditOverrideReason: null }),
			paypal: () => ({ method: 'paymentLink', validDays: 7 }),
		}[plan.payment]();
		const created = await this.ok<OrderDetail>('POST', '/admin/orders', { ...base, payment });
		this.ids.set(plan.n, created.order.id);
	}

	private async apply(plan: DemoOrderPlan, step: DemoStep, at: string): Promise<void> {
		const day = istDay(at);
		const id = this.ids.get(plan.n) as string;
		switch (step) {
			case 'create':
				return this.create(plan, day);
			case 'requestPayment': {
				const { order } = await this.detail(plan.n);
				await this.ok('POST', `/admin/orders/${id}/requests`, {
					amountINR: order.totalINR,
					validDays: 7,
					revision: order.revision,
				});
				return;
			}
			case 'checkPayment': {
				const { requests } = await this.detail(plan.n);
				await this.ok('POST', `/admin/orders/${id}/requests/${(requests.at(-1) as { id: string }).id}/check`);
				return;
			}
			case 'process':
				return this.move(plan.n, 'processing');
			case 'pack': {
				if (plan.indianInvoice && !plan.invoiceAtCheckout) await this.addInvoiceAddress(plan);
				const { order } = await this.detail(plan.n);
				for (const line of order.lines) {
					const fresh = await this.detail(plan.n);
					await this.ok('PUT', `/admin/orders/${id}/pack-ticks`, {
						lineId: line.lineId,
						ticked: true,
						revision: fresh.order.revision,
					});
				}
				return this.move(plan.n, 'packed');
			}
			case 'ship': {
				const couriers = plan.market === 'india' ? COURIERS_INDIA : COURIERS_ABROAD;
				return this.move(plan.n, 'shipped', {
					shipped: {
						courierName: couriers[plan.n % couriers.length],
						trackingNumber: this.reference(plan.market === 'india' ? 'SR' : 'WX', 10),
						shippedOn: day,
					},
				});
			}
			case 'deliver':
				return this.move(plan.n, 'delivered', { delivered: { deliveredOn: day } });
			case 'returnAsked': {
				const view = await this.ok<{ returnable: Array<{ lineId: string; returnable: boolean }> }>(
					'GET',
					`/admin/orders/${id}/returns`,
				);
				const line = view.returnable.find((row) => row.returnable);
				if (!line) throw new Error('Nothing on this order can come back.');
				await this.ok('POST', `/admin/orders/${id}/returns`, {
					lines: [{ lineId: line.lineId, quantity: 1 }],
					reason: (['size_or_fit', 'changed_mind', 'not_as_described', 'damaged_on_arrival'] as const)[
						plan.n % 4
					],
					how: 'pickup',
					refundTo: 'original_payment',
					note: '',
				});
				return;
			}
			case 'returnReceived': {
				const view = await this.ok<{ returns: Array<{ id: string; lines: Array<{ lineId: string }> }> }>(
					'GET',
					`/admin/orders/${id}/returns`,
				);
				const back = view.returns.at(-1) as { id: string; lines: Array<{ lineId: string }> };
				await this.ok('POST', `/admin/returns/${back.id}/step`, { to: 'received' });
				await this.ok('POST', `/admin/returns/${back.id}/check`, {
					lines: back.lines.map((line) => ({ lineId: line.lineId, outcome: 'restock', note: '' })),
				});
				return;
			}
			case 'returnRefunded': {
				const view = await this.ok<{ returns: Array<{ id: string }> }>('GET', `/admin/orders/${id}/returns`);
				const note = await this.ok<{ id: string }>(
					'POST',
					`/admin/returns/${(view.returns.at(-1) as { id: string }).id}/credit-note`,
				);
				const draft = await this.ok<{ version: number }>('GET', `/admin/accounts/credit-notes/${note.id}`);
				await this.ok('POST', `/admin/accounts/credit-notes/${note.id}/issue`, { version: draft.version });
				// What the shop's refund rules say goes back to the customer's wallet (all of a PayPal payment) stays there.
				const split = await this.ok<{ restINR: number }>(
					'GET',
					`/admin/accounts/credit-notes/${note.id}/refund-split`,
				);
				await this.ok(
					'POST',
					`/admin/accounts/credit-notes/${note.id}/refund`,
					split.restINR > 0 ? this.byHand(plan) : { how: 'wallet' },
				);
				return;
			}
			case 'cancel': {
				const { order, payments } = await this.detail(plan.n);
				const reason = (['customerAsked', 'outOfStock', 'customerAsked'] as const)[plan.n % 3];
				if (payments.some((payment) => payment.state === 'received')) {
					await this.ok('POST', `/admin/orders/${id}/cancel-and-refund`, {
						cancel: { reason },
						revision: order.revision,
						refund: {
							how: 'bank_transfer',
							ledgerId: this.bankLedgerId,
							reference: this.reference('REFUND ', 8),
						},
					});
					return;
				}
				return this.move(plan.n, 'cancelled', {
					cancel: { reason: plan.payment === 'paypal' ? 'paymentNotReceived' : reason },
				});
			}
			case 'settleOnAccount': {
				const { order } = await this.detail(plan.n);
				await this.ok('POST', `/admin/businesses/${this.businessIds[plan.business as number]}/receipts`, {
					method: 'bankTransfer',
					amountINR: order.totalINR,
					reference: this.reference('RTGS R', 10),
					receivedOn: day,
					allocations: [{ orderId: order.id, amountINR: order.totalINR }],
				});
				return;
			}
		}
	}

	/** Exports off, invoiced in India: before packing, staff add the buyer's Indian address the GST invoice goes to. */
	private async addInvoiceAddress(plan: DemoOrderPlan): Promise<void> {
		const customer = this.customers[Math.floor(plan.buyer * this.customers.length)] as (typeof this.customers)[0];
		const { order } = await this.detail(plan.n);
		await this.ok('PUT', `/admin/orders/${order.id}/invoice-address`, {
			address: this.address(plan, plan.indianInvoice as DemoPlace, 'IN', customer.name, customer.phone),
			confirmedHow: 'The customer gave their home address in India by email',
			revision: order.revision,
		});
	}

	/** Refunds go back by hand from the shop's bank (UPI for UPI payers, otherwise a bank transfer). */
	private byHand(plan: DemoOrderPlan) {
		return {
			how: 'by_hand',
			method: plan.payment === 'upi' ? 'upi' : 'bank_transfer',
			ledgerId: this.bankLedgerId,
			reference: this.reference('REFUND ', 8),
		};
	}
}
