import { ConflictException } from '@nestjs/common';
import { Order } from '@saha-textile/contracts';
import { StaleRevisionError } from '@saha-textile/core-domain';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { PaymentRequestSweep, REQUEST_SWEEP_MS } from '../src/admin-orders/payment-request-sweep';
import { shopOrderSummary, shopOrderView } from '../src/orders/shop-order-view';
import { auditOrdersChange, refuseStale } from '../src/orders-setup/orders-audit';
import { clusterHarness } from './cluster-harness';

afterEach(() => {
	vi.unstubAllEnvs();
	vi.useRealTimers();
});

const row = (over: Record<string, unknown> = {}) => ({
	productId: 'p1',
	title: { en: 'Red Saree' },
	sku: 'SAR-1',
	quantity: 1,
	unitPriceINR: 1000,
	unitPricePaid: 1000,
	lineTotalINR: 1000,
	lineTotalPaid: 1000,
	...over,
});
/** Orders saved before every line needed an English title: the line keeps the title it was saved with. */
const savedTitles = (parsed: Order, lines: unknown[]): Order => {
	parsed.lines.forEach((line, index) => {
		Object.assign(line, { title: (lines[index] as { title: unknown }).title });
	});
	return parsed;
};
const order = (lines: unknown[], over: Record<string, unknown> = {}) =>
	savedTitles(
		Order.parse({
			id: 'ord_1',
			orderNumber: 'ST-1',
			currency: 'INR',
			lines: lines.map((line) => ({ ...(line as object), title: { en: 'x' } })),
			subtotalINR: 0,
			subtotalPaid: 0,
			totalINR: 1000,
			totalPaid: 1000,
			statusTimeline: [{ status: 'placed', at: '2026-11-20T00:00:00.000Z' }],
			...over,
		}),
		lines,
	);

describe('an order as its shopper sees it: the remaining cases', () => {
	it('names a line by its SKU when it has no id or name, and lists no details when it has none', () => {
		const view = shopOrderView(
			order([
				row({ title: { bn: 'লাল শাড়ি' } }),
				row({
					lineId: 'l2',
					title: {},
					addons: [
						{ code: 'fall', value: 'yes' },
						{ code: 'pico', label: 'Pico', value: 'no' },
					],
				}),
			]),
		);
		expect(view.lines.map((line) => [line.lineId, line.title, line.details])).toEqual([
			['SAR-1', 'লাল শাড়ি', []],
			['l2', 'SAR-1', ['fall: yes', 'Pico: no']],
		]);
	});

	it('shows a free item’s MRP in rupees only when it has one, and no set block for a set without its facts', () => {
		const rupees = shopOrderView(
			order([
				row({ lineId: 'f1', role: 'free', pricing: { regularUnitINR: 1000, mrpUnitINR: 500 } }),
				row({ lineId: 'f2', role: 'free' }),
				row({ lineId: 's1', role: 'bundle' }),
			]),
		);
		expect(rupees.lines.map((line) => line.mrp)).toEqual([500, null, null]);
		expect(rupees.lines[2]?.set).toBeNull();
		const pounds = shopOrderView(
			order([row({ lineId: 'f1', role: 'free', pricing: { regularUnitINR: 1000, mrpUnitINR: 500 } })], {
				currency: 'GBP',
			}),
		);
		expect(pounds.lines[0]?.mrp).toBeNull();
	});

	it('sums an order with no date, delivery or shipping, and names its first line by its SKU when it has no English name', () => {
		const view = shopOrderView(order([row({ title: { bn: 'শাড়ি' } })]));
		expect(view).toMatchObject({ placedAt: null, delivery: null, shipping: 0, firstTitle: 'SAR-1' });
		expect(shopOrderSummary(order([]))).toMatchObject({ firstTitle: '', firstImageUrl: null, thumbs: [] });
	});

	it('shows the business an order was bought as, with the number its bill prints (OD7 B5)', () => {
		const bought = (buyer: Record<string, unknown>) =>
			shopOrderView(order([row({})], { buyer: { kind: 'person', name: 'Kavya Sharma', ...buyer } } as never))
				.business;
		expect(bought({ businessName: 'Rang Mahal Textiles', gstin: '29AAKFR1234M1ZU' })).toEqual({
			name: 'Rang Mahal Textiles',
			gstin: '29AAKFR1234M1ZU',
			taxId: null,
		});
		expect(bought({ businessName: 'Thames Silks', taxId: 'GB123456789' })).toEqual({
			name: 'Thames Silks',
			gstin: null,
			taxId: 'GB123456789',
		});
		expect(bought({})).toBeNull();
	});

	it('gives a delivery with no phone when it has no mobile', () => {
		const delivery = {
			fullName: 'Rina Das',
			line1: '3 Road',
			city: 'Kolkata',
			country: 'IN',
			postalCode: '700029',
		};
		const view = shopOrderView(order([row()], { addresses: { billing: delivery, delivery } }));
		expect(view.delivery).toEqual({ name: 'Rina Das', address: '3 Road, Kolkata, 700029', phone: null });
	});

	it('shows one picture per line, a set’s first piece’s when it has none, at most four and no repeats', () => {
		const lines = [
			row({ lineId: 's1', role: 'bundle' }),
			row({ lineId: 's1p', parentLineId: 's1', role: 'piece', imageUrl: 'piece.jpg' }),
			row({ lineId: 'a', imageUrl: 'a.jpg' }),
			row({ lineId: 'a2', imageUrl: 'a.jpg' }),
			row({ lineId: 'blank' }),
			row({ lineId: 'b', imageUrl: 'b.jpg' }),
			row({ lineId: 'c', imageUrl: 'c.jpg' }),
			row({ lineId: 'd', imageUrl: 'd.jpg' }),
		];
		expect(shopOrderSummary(order(lines)).thumbs).toEqual(['piece.jpg', 'a.jpg', 'b.jpg', 'c.jpg']);
	});
});

describe('why the shop cancelled an order itself (owner, 2026-11-27)', () => {
	const AT = '2026-11-21T10:30:00.000Z';
	const status = (detail: Record<string, string | number | boolean>) => ({
		at: AT,
		by: null,
		kind: 'status',
		from: 'awaiting_payment',
		to: 'cancelled',
		detail,
	});
	const lines = [
		row({ lineId: 'l1', title: { en: 'Red Saree' } }),
		row({ lineId: 'l2', title: { en: 'Blue Saree' } }),
	];
	const cancelled = (history: unknown[]) => shopOrderView(order(lines, { status: 'cancelled', history }));

	it('says nothing for an order that isn’t cancelled, or that a person cancelled', () => {
		expect(shopOrderView(order(lines))).toMatchObject({ cancelReason: null, soldTitles: [] });
		expect(cancelled([status({ reason: 'customerAsked' })])).toMatchObject({ cancelReason: null, soldTitles: [] });
		expect(cancelled([])).toMatchObject({ cancelReason: null, soldTitles: [] });
	});

	it('says it was not paid', () => {
		expect(cancelled([status({ reason: 'notPaid', auto: true, hours: 24 })])).toMatchObject({
			cancelReason: 'notPaid',
			soldTitles: [],
		});
		// Replaced by the shopper's newer order: it names that order, and never says they failed to pay, also after a
		// payment lands on it and is given back.
		const replaced = status({ reason: 'notPaid', replacedBy: 'ST/26-27/0002' });
		const byNewer = { cancelReason: null, replacedByOrder: 'ST/26-27/0002', soldTitles: [] };
		expect(cancelled([replaced])).toMatchObject(byNewer);
		const givenBack = { at: AT, by: null, kind: 'payment', detail: { refund: 'R1', outcome: 'accepted' } };
		expect(cancelled([replaced, givenBack])).toMatchObject(byNewer);
	});

	it('names the lines that sold before the payment came in, on the cancel or on a refund after a not-paid cancel', () => {
		expect(cancelled([status({ reason: 'soldOutBeforePayment', soldOutLines: 'l2' })])).toMatchObject({
			cancelReason: 'soldOutBeforePayment',
			soldTitles: ['Blue Saree'],
		});
		const late = cancelled([
			status({ reason: 'notPaid', auto: true, hours: 24 }),
			{ at: AT, by: null, kind: 'payment', detail: { refund: 'R1', outcome: 'accepted', soldOutLines: 'l1,l2' } },
		]);
		expect(late).toMatchObject({ cancelReason: 'soldOutBeforePayment', soldTitles: ['Red Saree', 'Blue Saree'] });
		// A line saved without an id is named by its SKU.
		expect(
			shopOrderView(
				order([row()], {
					status: 'cancelled',
					history: [status({ reason: 'soldOutBeforePayment', soldOutLines: 'SAR-1' })],
				}),
			).soldTitles,
		).toEqual(['Red Saree']);
		// An older cancel that kept no lines: the reason, with no names.
		expect(cancelled([status({ reason: 'soldOutBeforePayment' })])).toMatchObject({
			cancelReason: 'soldOutBeforePayment',
			soldTitles: [],
		});
	});
});

describe('expired payment requests: the remaining cases', () => {
	it('is the timed job payment-request-round: one copy a minute, a run row only when it marked a link (N-03)', async () => {
		const due = { number: 'PR-1', orderId: 'ord_1', gateway: 'ccavenue' };
		const requests = { listExpired: vi.fn(async () => [due] as never), listToAskAgain: async () => [] };
		const links = { closeAtEnd: async () => 'expired', expire: async () => true, askAgain: async () => undefined };
		const a = clusterHarness('copy-a');
		const shared = clusterHarness('copy-b', Date.now, a.shared).jobs;
		const copies = [a.jobs, shared].map((jobs) => new PaymentRequestSweep(requests, links as never, jobs));
		copies.forEach((copy) => copy.onModuleInit());
		expect(a.jobs.registered()).toEqual(['payment-request-round']);
		const polls = await Promise.all([a.jobs.poll('payment-request-round'), shared.poll('payment-request-round')]);
		expect(polls.sort()).toEqual(['not-taken', 'ran']);
		expect(requests.listExpired).toHaveBeenCalledTimes(1);
		expect(a.runs.rows).toEqual([
			expect.objectContaining({ job: 'payment-request-round', detail: '1 marked expired' }),
		]);
		const lease = a.leases.rows.get('payment-request-round');
		expect(lease?.nextRunAt?.getTime()).toBe((lease?.acquiredAt?.getTime() ?? 0) + REQUEST_SWEEP_MS);
		// A quiet minute leaves no row.
		requests.listExpired.mockResolvedValueOnce([] as never);
		a.due('payment-request-round');
		expect(await a.jobs.poll('payment-request-round')).toBe('ran');
		expect(a.runs.rows).toHaveLength(1);
	});

	it('stops between requests when the round is told to stop', async () => {
		const due = [{ number: 'PR-1', orderId: 'ord_1' }] as never;
		const requests = { listExpired: async () => due, listToAskAgain: async () => due };
		const links = { closeAtEnd: vi.fn(), expire: vi.fn(), askAgain: vi.fn() };
		const stop = new AbortController();
		stop.abort();
		expect(await new PaymentRequestSweep(requests, links, {} as never).sweep(new Date(), stop.signal)).toBe(0);
		expect(links.closeAtEnd).not.toHaveBeenCalled();
		expect(links.askAgain).not.toHaveBeenCalled();
	});

	it('carries on past a request it cannot mark or ask about, and past a list it cannot read, whatever is thrown', async () => {
		const due = [
			{ number: 'PR-1', orderId: 'ord_1' },
			{ number: 'PR-2', orderId: 'ord_2' },
			{ number: 'PR-3', orderId: 'ord_3' },
		] as never;
		const requests = { listExpired: vi.fn(async () => due), listToAskAgain: async () => due };
		const fails = () =>
			vi.fn().mockRejectedValueOnce(new Error('order gone')).mockRejectedValueOnce('not an error');
		const links = { closeAtEnd: async () => 'expired', expire: fails(), askAgain: fails() };
		const sweep = new PaymentRequestSweep(requests, links as never, {} as never);
		links.expire.mockResolvedValueOnce(true);
		expect(await sweep.sweep()).toBe(1);
		expect(links.askAgain).toHaveBeenCalledTimes(3);
		requests.listExpired.mockRejectedValueOnce(new Error('database down'));
		expect(await sweep.sweep()).toBe(0);
		requests.listExpired.mockRejectedValueOnce('not an error');
		expect(await sweep.sweep()).toBe(0);
	});
});

describe('orders audit helpers', () => {
	it('writes nothing without an audit store, and an entry with one', async () => {
		await expect(auditOrdersChange(null, 'adm_1', 'order.x', 'order', 'ord_1', {})).resolves.toBeUndefined();
		const audit = { append: vi.fn(async () => undefined) };
		await auditOrdersChange(audit as never, 'adm_1', 'order.x', 'order', 'ord_1', { a: 1 });
		expect(audit.append).toHaveBeenCalledWith(expect.objectContaining({ action: 'order.x', metadata: { a: 1 } }));
	});

	it('turns a stale save into a refusal naming who and when, when known, and lets other failures through', async () => {
		const stale = (by: string | null, at: string | null) =>
			refuseStale(async () => Promise.reject(new StaleRevisionError('order', 'ord_1', by, at)), 'Changed');
		await expect(stale('Rina', '2026-11-20T00:00:00.000Z')).rejects.toMatchObject({
			response: {
				issues: [
					{ code: 'stale_revision', params: { changedBy: 'Rina', changedAt: '2026-11-20T00:00:00.000Z' } },
				],
			},
		});
		await expect(stale(null, null)).rejects.toBeInstanceOf(ConflictException);
		await expect(refuseStale(async () => Promise.reject(new Error('database down')), 'Changed')).rejects.toThrow(
			'database down',
		);
		expect(await refuseStale(async () => 7, 'Changed')).toBe(7);
	});
});
