import { afterEach, describe, expect, it, vi } from 'vitest';

const worker = vi.hoisted(() => ({ started: vi.fn(), close: vi.fn(async () => undefined), send: null as unknown }));
vi.mock('@saha-textile/adapters-queue-bullmq', async (original) => ({
	...(await original<Record<string, unknown>>()),
	startGiftCardSendWorker: (_config: unknown, send: (cardId: string) => Promise<void>) => {
		worker.started();
		worker.send = send;
		return { close: worker.close };
	},
}));

import { GiftCardBuyerRefundController, GiftCardBuyerRefundService } from '../src/returns/gift-card-buyer-refund';
import { GIFT_CARD_ART, GIFT_CARD_CODES, GIFT_CARD_SEND_QUEUE } from '../src/gift-cards/gift-card-tokens';
import { GiftCardCodes } from '../src/gift-cards/gift-card-codes';
import { GiftCardSweep, GIFT_CARD_SWEEP_MS } from '../src/gift-cards/gift-card-sweep';
import type { JobDefinition } from '../src/infra/cluster/scheduled-jobs';
import { GiftCardsModule } from '../src/gift-cards/gift-cards.module';
import {
	AdminGiftCardDesignsController,
	AdminGiftCardsController,
} from '../src/gift-cards/gift-cards-admin.controller';
import {
	GiftCardPictureController,
	ShopGiftCardPageController,
	ShopGiftCardsController,
} from '../src/gift-cards/gift-cards.controller';
import { CODE_CONFIG } from './gift-card-store';

/** The gift card routes, the module's own makers, the round's timer and job worker, and Refund to buyer. */

const principal = { userId: 'cus_1', sessionId: 's', audience: 'storefront', role: null, permissions: [] } as never;
const reply = () => {
	const sent: { headers: Record<string, string>; body?: Buffer } = { headers: {} };
	const chain = {
		header: vi.fn((name: string, value: string) => {
			sent.headers[name] = value;
			return chain;
		}),
		send: vi.fn((body: Buffer) => {
			sent.body = body;
			return chain;
		}),
	};
	return { reply: chain as never, sent };
};

describe('the shop’s gift card routes', () => {
	it('gives the page and a card by its link, in the request’s language', async () => {
		const catalogue = { shopPage: vi.fn(async (locale: string) => ({ locale })) };
		const giftCards = { linkView: vi.fn(async (link: string, locale: string) => ({ link, locale })) };
		const page = new ShopGiftCardPageController(catalogue as never, giftCards as never);
		expect(await page.page()).toEqual({ locale: 'en' });
		const link = `gc_1.${'a'.repeat(32)}`;
		expect(await page.link(link)).toEqual({ link, locale: 'en' });
		expect(await page.link('bad link')).toEqual({ link: '', locale: 'en' });
	});

	it('answers the signed-in shopper only: their cards, adding, the statement and its files', async () => {
		const giftCards = {
			mine: vi.fn(async () => ({ balanceINR: 1 })),
			add: vi.fn(async () => ({ cardId: 'gc_1' })),
			statement: vi.fn(async () => ({ entries: [] })),
		};
		const files = {
			statementFile: vi.fn(async () => ({
				fileName: 'f.pdf',
				contentType: 'application/pdf',
				data: new Uint8Array([1]),
			})),
		};
		const wallet = { balance: vi.fn(async () => 500) };
		const customers = { findById: vi.fn(async (id: string) => (id === 'cus_1' ? { displayName: 'Priya' } : null)) };
		const shop = new ShopGiftCardsController(
			giftCards as never,
			files as never,
			wallet as never,
			customers as never,
		);
		expect(await shop.mine(principal)).toEqual({ balanceINR: 1 });
		expect(giftCards.mine).toHaveBeenCalledWith('cus_1', 'en', 500);
		expect(await shop.add({ code: 'X' }, principal)).toEqual({ cardId: 'gc_1' });
		expect(await shop.statement({ page: 1, pageSize: 25 }, principal)).toEqual({ entries: [] });
		const { reply: out, sent } = reply();
		await shop.statementFile('pdf', { page: 1, pageSize: 25, cardId: 'gc_1' }, out, principal);
		expect(files.statementFile).toHaveBeenCalledWith('cus_1', 'Priya', 'pdf', 'gc_1');
		expect(sent.headers).toMatchObject({
			'Content-Disposition': 'attachment; filename="f.pdf"',
			'Cache-Control': 'private, no-store',
		});
		await shop.statementFile('xlsx', { page: 1, pageSize: 25 }, reply().reply, {
			...(principal as object),
			userId: 'cus_9',
		} as never);
		expect(files.statementFile).toHaveBeenLastCalledWith('cus_9', '', 'xlsx', undefined);
		await expect(shop.mine(undefined)).rejects.toThrow('Authentication required');
	});

	it('serves a sent card’s picture and PDF behind its link, never cached', async () => {
		const pictures = {
			picture: vi.fn(async () => new Uint8Array([7])),
			printable: vi.fn(async () => new Uint8Array([8])),
		};
		const route = new GiftCardPictureController(pictures as never);
		const link = `gc_1.${'b'.repeat(32)}`;
		const png = reply();
		await route.file(`${link}.png`, png.reply);
		expect(pictures.picture).toHaveBeenCalledWith(link);
		expect(png.sent.headers).toMatchObject({
			'Content-Type': 'image/png',
			'Content-Disposition': 'inline; filename="gift-card.png"',
		});
		const pdf = reply();
		await route.file(`${link}.pdf`, pdf.reply);
		expect(pdf.sent.headers['Content-Type']).toBe('application/pdf');
		await route.file('nothing.gif', reply().reply);
		expect(pictures.picture).toHaveBeenLastCalledWith('');
		await route.file('short.png', reply().reply);
		expect(pictures.picture).toHaveBeenLastCalledWith('');
	});
});

describe('the admin’s gift card routes', () => {
	it('lists, reads, resends, blocks and issues promotional cards, with the settings', async () => {
		const giftCards = {
			list: vi.fn(async () => 'list'),
			detail: vi.fn(async () => 'detail'),
			resend: vi.fn(async () => 'resent'),
			block: vi.fn(async () => 'blocked'),
			issuePromotional: vi.fn(async () => 'issued'),
		};
		const catalogue = { settings: vi.fn(async () => 'settings'), saveSettings: vi.fn(async () => 'saved') };
		const admin = new AdminGiftCardsController(giftCards as never, catalogue as never);
		const staff = { userId: 'adm_1' } as never;
		expect(await admin.list({ filter: 'all', search: '', page: 1, pageSize: 25 })).toBe('list');
		expect(await admin.settings()).toBe('settings');
		expect(await admin.saveSettings({} as never, staff)).toBe('saved');
		expect(catalogue.saveSettings).toHaveBeenCalledWith({}, 'adm_1');
		expect(await admin.saveSettings({} as never)).toBe('saved');
		expect(catalogue.saveSettings).toHaveBeenLastCalledWith({}, null);
		expect(await admin.promotional({} as never, staff)).toBe('issued');
		expect(giftCards.issuePromotional).toHaveBeenCalledWith({}, { id: 'adm_1', name: null });
		expect(await admin.detail('gc_1')).toBe('detail');
		expect(await admin.resend('gc_1', staff)).toBe('resent');
		expect(await admin.block('gc_1', { reason: 'Lost' }, undefined)).toBe('blocked');
		expect(giftCards.block).toHaveBeenCalledWith('gc_1', 'Lost', { id: null, name: null });
	});

	it('keeps the occasions and designs, and a design’s art in two steps', async () => {
		const catalogue = {
			listOccasions: vi.fn(async () => ['o']),
			listDesigns: vi.fn(async () => ['d']),
			addOccasion: vi.fn(async () => 'o+'),
			reorderOccasions: vi.fn(async () => undefined),
			updateOccasion: vi.fn(async () => 'o~'),
			addDesign: vi.fn(async () => 'd+'),
			reorderDesigns: vi.fn(async () => undefined),
			updateDesign: vi.fn(async () => 'd~'),
		};
		const pictures = { artUpload: vi.fn(async () => 'upload'), artSave: vi.fn(async () => 'art') };
		const admin = new AdminGiftCardDesignsController(
			catalogue as never,
			pictures as never,
			{
				soldByOccasion: vi.fn(async () => ({ o: 3 })),
			} as never,
		);
		expect(await admin.list()).toEqual({ occasions: ['o'], designs: ['d'], sold: { o: 3 } });
		// Each save says who made it, for the edit log.
		const staff = { userId: 'adm_1' } as never;
		expect(await admin.addOccasion({} as never, staff)).toBe('o+');
		expect(catalogue.addOccasion).toHaveBeenCalledWith({}, 'adm_1');
		const order = { ids: ['a', 'b'], expectedIds: ['b', 'a'] };
		await admin.orderOccasions(order, staff);
		expect(catalogue.reorderOccasions).toHaveBeenCalledWith(order, 'adm_1');
		expect(await admin.saveOccasion('o1', {} as never, staff)).toBe('o~');
		expect(catalogue.updateOccasion).toHaveBeenCalledWith('o1', {}, 'adm_1');
		expect(await admin.addDesign({} as never, staff)).toBe('d+');
		expect(catalogue.addDesign).toHaveBeenCalledWith({}, 'adm_1');
		await admin.orderDesigns(order);
		expect(catalogue.reorderDesigns).toHaveBeenCalledWith(order, null);
		expect(await admin.saveDesign('d1', {} as never, staff)).toBe('d~');
		expect(catalogue.updateDesign).toHaveBeenCalledWith('d1', {}, 'adm_1');
		expect(await admin.artUpload('d1', { contentType: 'image/png' })).toBe('upload');
		expect(await admin.artSave('d1', { key: 'k' }, { userId: 'adm_1' } as never)).toBe('art');
		expect(await admin.artSave('d1', { key: 'k' })).toBe('art');
		expect(pictures.artSave).toHaveBeenLastCalledWith('d1', 'k', null);
	});
});

describe('the module’s own makers', () => {
	it('makes the codes from the token key, sharp for the pictures and the delayed jobs from Redis', () => {
		const providers = Reflect.getMetadata('providers', GiftCardsModule) as Array<{
			provide?: unknown;
			useFactory?: (...args: unknown[]) => unknown;
		}>;
		const maker = (token: unknown) =>
			providers.find((p) => p.provide === token)?.useFactory as (...args: unknown[]) => unknown;
		expect(maker(GIFT_CARD_CODES)(CODE_CONFIG)).toBeInstanceOf(GiftCardCodes);
		expect(maker(GIFT_CARD_ART)()).toHaveProperty('compose');
		expect(maker(GIFT_CARD_SEND_QUEUE)({ redis: { host: '127.0.0.1', port: 6379, db: 0 } })).toHaveProperty(
			'schedule',
		);
	});
});

describe('the gift card round', () => {
	afterEach(() => vi.useRealTimers());

	it('registers its round under the gift-card-round lease, and consumes the send queue only in the long-running API', async () => {
		const giftCards = {
			sweep: vi.fn(async () => ({ issued: 1, sent: 2, lapsed: 0, reminded: 3 })),
			sendScheduled: vi.fn(async () => true),
		};
		const jobs = { register: vi.fn() };
		const redis = { redis: { host: 'h', port: 1, db: 0 } } as never;
		const sweep = new GiftCardSweep(giftCards as never, redis, jobs as never, { timers: true });
		sweep.onModuleInit();
		const job = jobs.register.mock.calls[0]?.[0] as JobDefinition;
		expect(job).toMatchObject({ name: 'gift-card-round', every: GIFT_CARD_SWEEP_MS, leaseMs: GIFT_CARD_SWEEP_MS });
		await expect(job.run({} as never)).resolves.toBe('issued 1, sent 2, lapsed 0, reminded 3');
		giftCards.sweep.mockRejectedValueOnce(new Error('db down'));
		await expect(job.run({} as never)).rejects.toThrow('db down');
		// A script, a test or a tool: background work off, so the queue is never opened.
		new GiftCardSweep(giftCards as never, redis, jobs as never, { timers: false }).onApplicationBootstrap();
		new GiftCardSweep(giftCards as never, redis).onApplicationBootstrap();
		expect(worker.started).not.toHaveBeenCalled();
		sweep.onApplicationBootstrap();
		expect(worker.started).toHaveBeenCalledTimes(1);
		await (worker.send as (cardId: string) => Promise<void>)('gc_1');
		expect(giftCards.sendScheduled).toHaveBeenCalledWith('gc_1');
		await sweep.onApplicationShutdown();
		expect(worker.close).toHaveBeenCalled();
		const bare = new GiftCardSweep(giftCards as never, {} as never);
		bare.onModuleInit();
		await bare.onApplicationShutdown();
	});
});

describe('Refund to buyer', () => {
	it('checks the way back first, then refunds the card, pays it back and settles the order', async () => {
		const calls: string[] = [];
		const giftCards = {
			card: vi.fn(async (id: string) => ({
				id,
				orderId: id === 'gc_promo' ? null : 'ord_1',
				amountINR: 5_000,
				last4: '7Q4R',
			})),
			undoSale: vi.fn(async () => {
				calls.push('undo');
				return { id: 'gc_1', status: 'refunded' };
			}),
		};
		const vouchers = {
			giftCardRefundPlan: vi.fn(async (orderId: string) => {
				if (!orderId) throw new Error('order_not_found');
				calls.push('plan');
				return { order: { id: orderId }, parts: [] };
			}),
			giftCardIntents: vi.fn(async () => {
				calls.push('refund');
				return [{ id: 'rf_1' }];
			}),
			sendGiftCardRefund: vi.fn(async (made: readonly { id: string }[]) => {
				calls.push('send');
				return made;
			}),
		};
		const orders = {
			get: vi.fn(async (id: string) => ({ id, revision: 3 })),
			settle: vi.fn(async () => {
				calls.push('settle');
			}),
		};
		const service = new GiftCardBuyerRefundService(
			giftCards as never,
			vouchers as never,
			orders as never,
			{ withTransaction: (fn: (c: unknown) => unknown) => fn({}) } as never,
		);
		const now = new Date('2026-12-08T05:00:00.000Z');
		const done = await service.refund('gc_1', { id: 'adm_1', name: null }, now);
		expect(done).toEqual({ card: { id: 'gc_1', status: 'refunded' }, vouchers: [{ id: 'rf_1' }] });
		expect(calls).toEqual(['plan', 'undo', 'refund', 'settle', 'send']);
		expect(orders.settle).toHaveBeenCalledWith(
			{ id: 'ord_1', revision: 3 },
			3,
			{ id: 'adm_1', name: null },
			now.toISOString(),
			{},
			{
				kind: 'payment',
				detail: { giftCardRefunded: '7Q4R', amountINR: 5_000 },
			},
		);
		await expect(service.refund('gc_promo', { id: null, name: null })).rejects.toThrow('order_not_found');
		const route = new GiftCardBuyerRefundController(service);
		await route.refund('gc_1', { userId: 'adm_2' } as never);
		expect(giftCards.undoSale).toHaveBeenLastCalledWith('gc_1', { id: 'adm_2', name: null }, {}, expect.any(Date));
		await route.refund('gc_1');
		expect(giftCards.undoSale).toHaveBeenLastCalledWith('gc_1', { id: null, name: null }, {}, expect.any(Date));
	});
});
