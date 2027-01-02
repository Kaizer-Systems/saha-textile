import { resolve } from 'node:path';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	CategoryModel,
	CustomerModel,
	DATA_MIGRATIONS,
	LocationStockModel,
	MongoAdminOrderRepository,
	MongoCouponRepository,
	MongoCurrencyRepository,
	MongoProductBundleRepository,
	MongoProductRepository,
	MongoProductVariantRepository,
	MongoShippingRuleRepository,
	MongoSiteSettingsRepository,
} from '@saha-textile/adapters-db-mongo';
import {
	AdminOrderCreate,
	type AdminCartLineWrite,
	Coupon,
	Currency,
	FxSettings,
	ManualPaymentWrite,
	MoneyLandingWrite,
	OpenOrderAddLines,
	OpenOrderClose,
	OpenOrderRemoveLine,
	type Order,
	Product,
	ProductBundle,
	ProductVariant,
	ShippingSettings,
} from '@saha-textile/contracts';
import { foreignAmountFromINR, istDay, roundMoney } from '@saha-textile/core-domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { AdminOrderCreateService } from '../src/admin-orders/admin-order-create.service';
import { AdminOrdersService } from '../src/admin-orders/admin-orders.service';
import { OpenOrdersService } from '../src/admin-orders/open-orders.service';
import { MoneyLandingService } from '../src/ledger/money-landing';
import { shopOrderView } from '../src/orders/shop-order-view';
import { bootOn, canRun, key, OWNER_ID, service, shutDown } from './accuracy/boot';
import { oneStore } from './accuracy/one-store';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('ord_problem_', 'ord_request_problem_', 'ord_close_problem_', 'ord_rupees_problem_', 'undo_problem_');

/**
 * An open order keeps the currency it was opened in (owner, 25 Dec 2026: "whatever pound/foreign currency amount was
 * committed to them at that point based on exchange rates calculation remains locked"), on the whole API and a real
 * replica set: every piece added over the weeks, the delivery and the totals are in the order's own currency at the
 * order's own rate and mark-up, whatever the rate of the day, and an order collected piece by piece ends with the same
 * figures as one placed in one go, in pounds and in rupees.
 *
 *   RUN_DB_IT=1 with a MONGODB_URI, then pnpm --filter @saha-textile/api exec vitest run test/open-order-currency-replica-set.test.ts
 */
const DATABASE = 'saha_textile_open_order_currency_test';
const ACTOR = { id: OWNER_ID, name: 'Owner' } as never;
const RIGHTS = { belowCost: true, creditOverride: true, keepOpen: true };
/** ₹114.37 a pound with a 6% mark-up on the day the orders are opened; another rate and mark-up after that. */
const OPENED = { inrPerUnit: 114.37, markup: 6 };
const LATER = { inrPerUnit: 98, markup: 8 };
const pounds = (amountINR: number) => foreignAmountFromINR(amountINR, 1 / OPENED.inrPerUnit, OPENED.markup);
const rupees = (amountINR: number) => amountINR;

const SILK = { productId: 'p_silk', variationId: 'v_p_silk', quantity: 1 };
const COTTON = { productId: 'p_cotton', variationId: 'v_p_cotton', quantity: 2 };
const BLOUSE = { productId: 'p_blouse', variationId: 'v_p_blouse', quantity: 1 };
/** A set at ₹8,501 of three pieces, so its pieces' shares are not whole rupees. */
const SET = { productId: 'p_set', variationId: 'v_p_set', quantity: 3 };

type Line = Pick<AdminCartLineWrite, 'productId' | 'variationId' | 'quantity'>;

describe.skipIf(!canRun())('an open order keeps its own currency', { timeout: 60_000 }, () => {
	let app: NestFastifyApplication;
	const orders = new MongoAdminOrderRepository();
	const order = async (id: string) => (await orders.findById(id)) as Order;
	const openOrders = () => service(app, OpenOrdersService);

	beforeAll(async () => {
		// The browser tests' small country files, which hold the county used here: without them the API reads the bucket's.
		process.env.GEO_DATA_DIR = resolve(__dirname, '../../../e2e/fixtures/geo');
		app = await bootOn(DATABASE);
		for (const step of ['0008', '0013']) await DATA_MIGRATIONS.find((row) => row.id.startsWith(step))?.up();
		const { storeId, bankId } = await oneStore(app, '2026-04-01');
		await service(app, MoneyLandingService).save(
			MoneyLandingWrite.parse({ receivedByBank: bankId, expectedUpdatedAt: null }),
			OWNER_ID,
		);
		await CategoryModel.collection.insertOne({
			_id: 'cat_s' as never,
			name: { en: 'Sarees' },
			slug: 'sarees',
			parentId: null,
			path: ['cat_s'],
			ancestors: [],
			depth: 0,
			displayOrder: 0,
			hsnCode: '520852',
		});
		const make = async (id: string, type: 'simple' | 'bundle', priceINR: number) => {
			await new MongoProductRepository().save(
				Product.parse({
					id,
					type,
					sku: `SKU-${id}`,
					title: { en: id },
					slug: id.replaceAll('_', '-'),
					basePriceINR: priceINR,
					categoryIds: ['cat_s'],
					status: 'live',
					hsnCode: '520852',
				}),
			);
			await new MongoProductVariantRepository().save(
				ProductVariant.parse({
					id: `v_${id}`,
					productId: id,
					sku: `SKU-${id}`,
					status: 'live',
					optionSelections: [{ attributeCode: 'base', termCode: 'base' }],
					optionSelectionHash: 'base',
					isBaseVariant: true,
					priceINR,
					stock: { tracked: true, quantity: 500, held: 0 },
				}),
			);
			await LocationStockModel.create({
				_id: `v_${id}:${storeId}`,
				variantId: `v_${id}`,
				productId: id,
				locationId: storeId,
				onHand: 500,
				held: 0,
				reserved: 0,
				updatedAt: '2026-12-01T00:00:00.000Z',
			} as never);
		};
		await make('p_silk', 'simple', 12_500);
		await make('p_cotton', 'simple', 7_333);
		await make('p_blouse', 'simple', 1_777);
		await make('p_shawl', 'simple', 2_049);
		await make('p_set', 'bundle', 9_999);
		const level = (code: string, productId: string) => ({ code, label: { en: code }, items: [{ productId }] });
		await new MongoProductBundleRepository().save(
			ProductBundle.parse({
				id: 'bnd_set',
				productId: 'p_set',
				levels: [level('saree', 'p_cotton'), level('blouse', 'p_blouse'), level('shawl', 'p_shawl')],
				pricing: { methodId: 'bpm_fixed_price', params: { setPrice: 8_501 } },
				status: 'live',
			}),
		);
		// The shop's own pre-made rule: every piece adds its delivery charge, ₹117 each.
		await new MongoShippingRuleRepository().saveSettings(
			ShippingSettings.parse({
				domestic: { kind: 'ruleSet', ruleSetId: 'premade-add-per-unit' },
				international: { kind: 'ruleSet', ruleSetId: 'premade-add-per-unit' },
				defaultCharges: { domestic: 117, internationalFirst: 2_000, internationalFurther: 900 },
				revision: 1,
			}),
			0,
		);
		await new MongoCouponRepository().save(
			Coupon.parse({
				id: 'cpn_silk',
				code: 'SILK500',
				title: 'Silk',
				kind: 'amountOff',
				value: 500,
				usesPerCustomer: null,
			}),
			null,
		);
		await CustomerModel.create({
			_id: 'cus_1',
			email: 'amelia@example.test',
			displayName: 'Amelia Shaw',
			status: 'active',
		} as never);
	}, 240_000);
	afterAll(() => shutDown(app));

	/** The shop's rate and mark-up for pounds, as they are today. */
	const today = async ({ inrPerUnit, markup }: { inrPerUnit: number; markup: number }) => {
		await new MongoCurrencyRepository().upsert(
			Currency.parse({ code: 'GBP', symbol: '£', enabled: true, rateFromINR: 1 / inrPerUnit }),
		);
		await new MongoSiteSettingsRepository().set('fx', FxSettings.parse({ paypalMarkupPercent: markup }));
	};
	const address = {
		fullName: 'Amelia Shaw',
		line1: '10 Sample Street',
		city: 'Kolkata',
		state: 'West Bengal',
		subdivisionCode: 'WB',
		postalCode: '700016',
		countryCode: 'IN',
		mobile: { countryCallingCode: '91', number: '9830012345' },
	};
	const abroad = {
		fullName: 'Amelia Shaw',
		line1: '1 High Street',
		city: 'London',
		// In CI's small set of country files as well as in the full one.
		state: 'London',
		subdivisionCode: 'LND',
		postalCode: 'SW1A 1AA',
		countryCode: 'GB',
		mobile: { countryCallingCode: '44', number: '7400123456' },
	};
	const place = async (currency: string, lines: Line[], payment: object, couponCodes: string[] = []) => {
		await today(OPENED);
		const made = await service(app, AdminOrderCreateService).create(
			AdminOrderCreate.parse({
				cart: { buyer: { kind: 'person', customerId: 'cus_1' }, currency, lines },
				delivery: { kind: 'new', address },
				billing: { kind: 'new', address: abroad },
				couponCodes,
				payment,
				idempotencyKey: key(),
			}),
			ACTOR,
			RIGHTS,
		);
		await today(LATER);
		return made.id;
	};
	const opened = (currency: string, couponCodes: string[] = []) =>
		place(currency, [SILK], { method: 'keepOpen' }, couponCodes);
	const add = async (id: string, lines: Line[], revision?: number) =>
		openOrders().addLines(
			id,
			OpenOrderAddLines.parse({ lines, revision: revision ?? (await order(id)).revision }),
			ACTOR,
			RIGHTS,
		);
	const remove = async (id: string, sku: string, revision?: number) => {
		const now = await order(id);
		const line = now.lines.find((row) => row.sku === sku && !row.parentLineId);
		return openOrders().removeLine(
			id,
			OpenOrderRemoveLine.parse({ lineId: line?.lineId, reason: null, revision: revision ?? now.revision }),
			ACTOR,
		);
	};
	const close = async (id: string, revision?: number) =>
		openOrders().close(
			id,
			OpenOrderClose.parse({ then: 'recordLater', revision: revision ?? (await order(id)).revision }),
			ACTOR,
		);
	const transfer = (amountINR: number) => ({
		method: 'bankTransfer' as const,
		amountINR,
		reference: `UTR${key()}`,
		// The day the order is made too: money never comes in before the order it is for.
		receivedOn: istDay(new Date()),
	});

	/** Every figure of an order, in rupees and in its own currency, with nothing that only names or dates it. */
	const figures = (o: Order) => ({
		currency: o.currency,
		status: o.status,
		paymentStatus: o.paymentStatus,
		lines: o.lines.map((row) => ({
			sku: row.sku,
			role: row.role,
			quantity: row.quantity,
			unit: [row.unitPriceINR, row.unitPricePaid],
			total: [row.lineTotalINR, row.lineTotalPaid],
			couponINR: row.couponINR,
		})),
		subtotal: [o.subtotalINR, o.subtotalPaid],
		shipping: [o.shipping?.chargeINR, o.shipping?.value, o.shipping?.currency],
		total: [o.totalINR, o.totalPaid],
		balance: o.balance,
	});
	/** What every order must say of itself, whatever happened to it: each figure at its own rate, and lines that add up. */
	const expectOwnRate = (o: Order, convert: (amountINR: number) => number) => {
		for (const row of o.lines) {
			expect(row.unitPricePaid, row.sku).toBe(convert(row.unitPriceINR));
			// A set's largest piece may carry the cent its pieces' own rounding leaves over.
			expect(Math.abs(row.lineTotalPaid - convert(row.lineTotalINR)), row.sku).toBeLessThan(0.021);
			if (row.role === 'product') expect(row.lineTotalPaid, row.sku).toBe(convert(row.lineTotalINR));
		}
		for (const set of o.lines.filter((row) => row.role === 'bundle')) {
			const pieces = o.lines.filter((row) => row.parentLineId === set.lineId);
			const sum = (of: (row: Order['lines'][number]) => number) =>
				roundMoney(pieces.reduce((total, row) => total + of(row), 0));
			expect(sum((row) => row.lineTotalPaid)).toBe(convert(sum((row) => row.lineTotalINR)));
		}
		expect(o.subtotalPaid).toBe(roundMoney(o.lines.reduce((sum, row) => sum + row.lineTotalPaid, 0)));
		expect(o.subtotalINR).toBe(o.balance?.goodsINR);
		expect(o.totalINR).toBe(o.balance?.totalINR);
		expect(o.totalPaid).toBe(convert(o.totalINR));
	};

	it.each([
		['GBP', pounds],
		['INR', rupees],
	] as const)(
		'add, set, remove, pay, close: each step in %s at the rate it was opened at',
		async (currency, convert) => {
			const id = await opened(currency);
			const steps: Array<[string, () => Promise<unknown>, { goodsINR: number; totalINR: number }]> = [
				['opened', async () => undefined, { goodsINR: 12_500, totalINR: 12_617 }],
				['two cotton sarees', () => add(id, [COTTON]), { goodsINR: 27_166, totalINR: 27_283 }],
				['three sets', () => add(id, [SET]), { goodsINR: 52_669, totalINR: 52_786 }],
				['a blouse', () => add(id, [BLOUSE]), { goodsINR: 54_446, totalINR: 54_563 }],
				['the blouse taken off', () => remove(id, 'SKU-p_blouse'), { goodsINR: 52_669, totalINR: 52_786 }],
				[
					'part paid',
					async () =>
						service(app, AdminOrdersService).recordPayment(
							id,
							ManualPaymentWrite.parse({ ...transfer(20_000), revision: (await order(id)).revision }),
							ACTOR,
						),
					{ goodsINR: 52_669, totalINR: 52_786 },
				],
				// One silk, two cotton and nine pieces of the sets, ₹117 each: a set's own line is no piece of the parcel.
				['closed', () => close(id), { goodsINR: 52_669, totalINR: 54_073 }],
			];
			for (const [name, step, want] of steps) {
				await step();
				const now = await order(id);
				expect({ goodsINR: now.balance?.goodsINR, totalINR: now.balance?.totalINR }, name).toEqual(want);
				expectOwnRate(now, convert);
			}
			const closed = await order(id);
			expect(closed.shipping).toMatchObject({ value: convert(1_404), currency, chargeINR: 1_404 });
			expect(closed.balance).toMatchObject({ paidINR: 20_000, dueINR: 34_073 });
			// The shop's page adds up too, and shows no coupon where none was used.
			const view = shopOrderView(closed);
			expect(view).toMatchObject({
				goods: closed.subtotalPaid,
				shipping: convert(1_404),
				coupon: 0,
				total: convert(54_073),
			});
		},
	);

	it.each(['GBP', 'INR'])('collected over weeks or ordered at once, in %s: the same figures', async (currency) => {
		const id = await opened(currency);
		await add(id, [COTTON]);
		await add(id, [BLOUSE]);
		await add(id, [SET]);
		await remove(id, 'SKU-p_blouse');
		await close(id);
		const due = (await order(id)).balance?.dueINR as number;
		await service(app, AdminOrdersService).recordPayment(
			id,
			ManualPaymentWrite.parse({ ...transfer(due), revision: (await order(id)).revision }),
			ACTOR,
		);
		const atOnce = await place(currency, [SILK, COTTON, SET], { method: 'manual', payment: transfer(due) });
		expect(figures(await order(id))).toEqual(figures(await order(atOnce)));
	});

	it.each([
		['GBP', pounds],
		['INR', rupees],
	] as const)(
		'a coupon taken when it was opened in %s stays as it was, and so do the same figures',
		async (currency, convert) => {
			const id = await opened(currency, ['SILK500']);
			expect((await order(id)).balance).toMatchObject({ couponINR: 500, totalINR: 12_117 });
			await add(id, [COTTON]);
			await close(id);
			const now = await order(id);
			// ₹27,166 of goods less ₹500, and ₹351 for three pieces. The subtotal is before the coupon, the total after it.
			expect(now.balance).toMatchObject({ goodsINR: 27_166, couponINR: 500, shippingINR: 351, totalINR: 27_017 });
			expectOwnRate(now, convert);
			expect(now.lines.map((row) => row.couponINR)).toEqual([500, 0]);
		},
	);

	it('a set comes off with its pieces, and an order left empty still reads its payments in its own currency', async () => {
		const id = await opened('GBP');
		await add(id, [SET]);
		await remove(id, 'SKU-p_set');
		const [left] = (await order(id)).lines;
		expect((await order(id)).lines).toHaveLength(1);
		expect(left?.sku).toBe('SKU-p_silk');
		await remove(id, 'SKU-p_silk');
		const empty = await order(id);
		expect(empty).toMatchObject({
			lines: [],
			subtotalINR: 0,
			subtotalPaid: 0,
			totalINR: 117,
			totalPaid: pounds(117),
		});
		const nothing = { ...empty, totalINR: 0, totalPaid: 0 };
		expect(
			shopOrderView({
				...nothing,
				balance: { ...(empty.balance as NonNullable<Order['balance']>), paidINR: 5_000 },
			}).paid,
		).toBe(pounds(5_000));
	});

	it('two copies add the same piece at once: one does, and the totals count it once', async () => {
		const id = await opened('GBP');
		const { revision } = await order(id);
		const presses = await raceAtOnce(2, () => add(id, [COTTON], revision));
		expect(presses.filter((press) => press.ok)).toHaveLength(1);
		const now = await order(id);
		expect(now.lines.map((row) => row.sku)).toEqual(['SKU-p_silk', 'SKU-p_cotton']);
		expect(now.balance?.goodsINR).toBe(27_166);
		expectOwnRate(now, pounds);
	});

	it('two copies take off, then close, at once: each is done once', async () => {
		const id = await opened('GBP');
		await add(id, [COTTON, BLOUSE]);
		const before = await order(id);
		// One takes the blouse off while the other takes the cotton sarees off, both from the page as it was.
		const taken = await raceAtOnce(2, (index: number) =>
			remove(id, index ? 'SKU-p_cotton' : 'SKU-p_blouse', before.revision),
		);
		expect(taken.filter((press) => press.ok)).toHaveLength(1);
		const left = await order(id);
		expect(left.lines).toHaveLength(2);
		expectOwnRate(left, pounds);
		const closes = await raceAtOnce(2, () => close(id, left.revision));
		expect(closes.filter((press) => press.ok)).toHaveLength(1);
		const closed = await order(id);
		expect(closed.history.filter((entry) => entry.kind === 'closed')).toHaveLength(1);
		expectOwnRate(closed, pounds);
	});
});
