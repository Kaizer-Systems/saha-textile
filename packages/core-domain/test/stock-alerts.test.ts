import { describe, expect, it, vi } from 'vitest';

import { deliverStockAlerts, type StockAlertDeps } from '../src/catalog/stock-alerts';

const alert = (id: string) => ({
	id,
	customerId: 'cus_1',
	productId: 'prd_1',
	variantId: 'var_1',
	createdAt: `2026-11-06T00:00:0${id.slice(-1)}.000Z`,
	lastError: null,
});

/** A public photo with an email picture (JPEG, kept for good) and a card picture. */
const photo = (id: string, files: Array<{ role: string; key: string; width?: number; versionId?: string }>) => ({
	id,
	visibility: 'public',
	width: 1200,
	height: 1600,
	text: { alt: {} },
	versions: [{ id: 'v2', state: 'ready' }],
	derivatives: files.map((file) => ({
		role: file.role,
		storageKey: file.key,
		width: file.width ?? 300,
		height: 400,
		format: file.role === 'email_thumb' ? 'image/jpeg' : 'image/webp',
		roleVersion: 1,
		versionId: file.versionId ?? null,
	})),
});
const MAIN = photo('med_main', [
	{ role: 'email_thumb', key: 'email/med_main/silk-300w-11111111.jpg' },
	{ role: 'card', key: 'media/med_main/silk-card-400w.webp' },
]);
const product = (patch: Record<string, unknown> = {}) => ({
	slug: 'silk',
	title: { en: 'Silk', bn: 'সিল্ক' },
	madeToOrder: false,
	media: { gallery: ['med_main'], versions: {} },
	...patch,
});

function deps(overrides: {
	pending?: unknown[][];
	product?: unknown;
	variant?: unknown;
	customer?: unknown;
	assets?: unknown[];
	send?: (message: { idempotencyKey?: string }) => Promise<unknown>;
	markSent?: () => Promise<void>;
	/** Why back-in-stock emails cannot go now (null: they can). */
	stoppedNow?: () => Promise<string | null>;
	/** The outbox's earlier answer under a key. */
	earlier?: (key: string) => Promise<unknown>;
}) {
	const pages = overrides.pending ?? [[alert('a1')]];
	const listPending = vi.fn(async () => pages.shift() ?? []);
	const markSent = vi.fn(overrides.markSent ?? (async () => undefined));
	const markFailed = vi.fn(async () => undefined);
	const send = vi.fn(overrides.send ?? (async () => ({ status: 'sent' })));
	const stoppedNow = vi.fn(overrides.stoppedNow ?? (async () => null));
	const findByIdempotencyKey = vi.fn(overrides.earlier ?? (async () => null));
	const findManyByIds = vi.fn(async (ids: readonly string[]) =>
		(overrides.assets ?? [MAIN]).filter((asset) => ids.includes((asset as { id: string }).id)),
	);
	const has = (key: string) => key in overrides;
	const value: unknown = {
		alerts: { listPending, markSent, markFailed, save: vi.fn() },
		products: {
			findById: async () => (has('product') ? overrides.product : product()),
		},
		variants: {
			findById: async () => (has('variant') ? overrides.variant : { sku: 'S-1', stock: { quantity: 2 } }),
		},
		customers: {
			findById: async () =>
				has('customer')
					? overrides.customer
					: { email: 'a@example.com', status: 'active', preferredLocale: 'bn' },
		},
		media: { findManyByIds },
		storage: { getUrl: (key: string) => `https://cdn.example/${key}` },
		productUrl: (slug: string, locale: string | null) => `https://shop.example/${locale ?? 'en'}/product/${slug}`,
		notifications: { send, isChannelEnabled: vi.fn(), stoppedNow },
		outbox: { findByIdempotencyKey },
		now: () => new Date('2026-11-06T12:00:00.000Z'),
	};
	return {
		deps: value as StockAlertDeps,
		listPending,
		markSent,
		markFailed,
		send,
		findManyByIds,
		stoppedNow,
		findByIdempotencyKey,
	};
}

describe('delivering stock alerts', () => {
	it('sends once a variant can be bought and takes the request off the waiting list', async () => {
		const run = deps({});

		await expect(deliverStockAlerts(run.deps)).resolves.toEqual({ sent: 1, held: 0, waiting: 0 });
		expect(run.stoppedNow).toHaveBeenCalledWith({
			channel: 'email',
			category: 'transactional',
			templateKey: 'back_in_stock',
		});
		expect(run.send).toHaveBeenCalledWith(
			expect.objectContaining({
				channel: 'email',
				category: 'transactional',
				templateKey: 'back_in_stock',
				destination: 'a@example.com',
				idempotencyKey: 'stock:a1',
				// What the registered template reads: the name, the email picture, and the page in the customer's language.
				variables: {
					product_name: 'Silk',
					image: 'https://cdn.example/email/med_main/silk-300w-11111111.jpg',
					product_url: 'https://shop.example/bn/product/silk',
				},
			}),
		);
		expect(run.markSent).toHaveBeenCalledWith(alert('a1'), '2026-11-06T12:00:00.000Z');
	});

	it('shows the variant’s own photo in its chosen version, else the main photo, else no picture', async () => {
		const own = photo('med_own', [
			{ role: 'email_thumb', key: 'email/med_own/old-300w.jpg' },
			{ role: 'email_thumb', key: 'email/med_own/new-300w.jpg', versionId: 'v2' },
		]);
		const variant = (media: unknown) => ({ sku: 'S-1', stock: { quantity: 2 }, media });
		const sent = async (overrides: Parameters<typeof deps>[0]) => {
			const run = deps(overrides);
			await deliverStockAlerts(run.deps);
			const [message] = run.send.mock.calls[0] as unknown as [{ variables: Record<string, string> }];
			return { image: message.variables['image'], run };
		};
		expect(
			(
				await sent({
					assets: [own, MAIN],
					variant: variant({ primaryAssetId: 'med_own', primaryVersionId: 'v2' }),
				})
			).image,
		).toBe('https://cdn.example/email/med_own/new-300w.jpg');
		// The variant's photo is not there (deleted) or has nothing ready: the product's main photo, in its stored version.
		const versioned = photo('med_main', [
			{ role: 'card', key: 'media/med_main/old-card.webp' },
			{ role: 'card', key: 'media/med_main/new-card.webp', versionId: 'v2' },
		]);
		expect(
			(
				await sent({
					assets: [photo('med_own', []), versioned],
					variant: variant({ primaryAssetId: 'med_own', primaryVersionId: null }),
					product: product({ media: { gallery: ['med_main'], versions: { med_main: 'v2' } } }),
				})
			).image,
		).toBe('https://cdn.example/media/med_main/new-card.webp');
		expect((await sent({ assets: [], variant: variant({ primaryAssetId: 'med_own' }) })).image).toBe('');
		// No photo at all: nothing is asked of the library, and the email goes without a picture.
		const bare = await sent({ product: product({ media: { gallery: [], versions: {} } }) });
		expect(bare.image).toBe('');
		expect(bare.run.findManyByIds).not.toHaveBeenCalled();
	});

	it('opens the page in English for a customer with no language saved', async () => {
		const run = deps({ customer: { email: 'a@example.com', status: 'active' } });
		await deliverStockAlerts(run.deps);
		expect(run.send).toHaveBeenCalledWith(
			expect.objectContaining({
				variables: expect.objectContaining({ product_url: 'https://shop.example/en/product/silk' }),
			}),
		);
	});

	it.each([
		['the variant is sold out', { variant: { sku: 'S-1', stock: { quantity: 0 } } }],
		// Brief "Locations, refunds and money from abroad" §2, decision 4: pieces only at a store that doesn't ship online.
		[
			'its pieces are only at a store that does not ship online',
			{ variant: { sku: 'S-1', stock: { quantity: 2, offWebsite: 2 } } },
		],
		['the variant is gone', { variant: null }],
		['the product is not live', { product: null }],
		['the customer is gone', { customer: null }],
		['the customer was deleted', { customer: { email: 'a@example.com', status: 'deleted' } }],
	])('waits while %s', async (_reason, overrides) => {
		const run = deps(overrides);

		await expect(deliverStockAlerts(run.deps)).resolves.toEqual({ sent: 0, held: 0, waiting: 1 });
		expect(run.send).not.toHaveBeenCalled();
		expect(run.markFailed).not.toHaveBeenCalled();
	});

	it('sends for a made-to-order product even with no stock', async () => {
		const run = deps({
			variant: { sku: 'S-1', stock: { quantity: 0 } },
			product: product({ madeToOrder: true }),
		});

		await expect(deliverStockAlerts(run.deps)).resolves.toMatchObject({ sent: 1 });
	});

	it('records why when the customer has no address', async () => {
		const run = deps({ customer: { email: null, status: 'active' } });

		await expect(deliverStockAlerts(run.deps)).resolves.toMatchObject({ held: 1 });
		expect(run.markFailed).toHaveBeenCalledWith('a1', 'no email address');
	});

	it('keeps the row when the provider suppresses the send', async () => {
		const run = deps({ send: async () => ({ status: 'suppressed_channel_disabled' }) });

		await expect(deliverStockAlerts(run.deps)).resolves.toMatchObject({ sent: 0, held: 1 });
		expect(run.markFailed).toHaveBeenCalledWith('a1', 'suppressed_channel_disabled');
		expect(run.markSent).not.toHaveBeenCalled();
	});

	it('holds a request refused for its own reasons and goes on with the rest', async () => {
		const run = deps({
			pending: [[alert('a1'), alert('a2')]],
			send: async (message) => ({
				status: message.idempotencyKey === 'stock:a1' ? 'suppressed_no_consent' : 'sent',
			}),
		});

		await expect(deliverStockAlerts(run.deps)).resolves.toEqual({ sent: 1, held: 1, waiting: 0 });
		expect(run.markFailed).toHaveBeenCalledWith('a1', 'suppressed_no_consent');
	});

	it('keeps the row when the send throws', async () => {
		const run = deps({
			send: async () => {
				throw new Error('down');
			},
		});

		await expect(deliverStockAlerts(run.deps)).resolves.toMatchObject({ held: 1 });
		expect(run.markFailed).toHaveBeenCalledWith('a1', 'could not send');
		expect(run.markSent).not.toHaveBeenCalled();
	});

	/** The outbox as the job sees it: the first send under a key goes, any later one gets that send's answer. */
	const outbox = () => {
		const answers = new Map<string, string>();
		const delivered: string[] = [];
		const send = async (message: { idempotencyKey?: string }) => {
			const key = message.idempotencyKey as string;
			const earlier = answers.get(key);
			if (earlier) return { status: earlier };
			answers.set(key, 'sent');
			delivered.push(key);
			return { status: 'sent' };
		};
		return { send, delivered };
	};

	it('sends once when the request could not be removed after its email went', async () => {
		const box = outbox();
		let removals = 0;
		const run = deps({
			pending: [[alert('a1')], [alert('a1')]],
			send: box.send,
			markSent: async () => {
				removals += 1;
				if (removals === 1) throw new Error('database away');
			},
		});

		// The run stops with the request still waiting; the next one removes it, and the outbox kept it to one email.
		await expect(deliverStockAlerts(run.deps)).rejects.toThrow('database away');
		await expect(deliverStockAlerts(run.deps)).resolves.toEqual({ sent: 1, held: 0, waiting: 0 });
		expect(box.delivered).toEqual(['stock:a1']);
		expect(run.markSent).toHaveBeenCalledTimes(2);
		expect(run.markFailed).not.toHaveBeenCalled();
	});

	it('sends once when two copies of the job take the same request at the same time', async () => {
		const box = outbox();
		const first = deps({ send: box.send });
		const second = deps({ send: box.send });

		await Promise.all([deliverStockAlerts(first.deps), deliverStockAlerts(second.deps)]);
		expect(box.delivered).toEqual(['stock:a1']);
		// Both remove it; the second removal finds nothing left to do.
		expect(first.markSent).toHaveBeenCalledTimes(1);
		expect(second.markSent).toHaveBeenCalledTimes(1);
	});

	it('sends again for a later request for the same item, which has its own id', async () => {
		const box = outbox();
		const run = deps({ pending: [[alert('a1')], [alert('a2')]], send: box.send });

		await deliverStockAlerts(run.deps);
		await deliverStockAlerts(run.deps);
		expect(box.delivered).toEqual(['stock:a1', 'stock:a2']);
	});

	it('walks past a full batch, so sold-out rows cannot block the rest', async () => {
		const full = Array.from({ length: 100 }, (_, index) => alert(`a${index % 10}`));
		const run = deps({ pending: [full, [alert('b1')]] });

		await expect(deliverStockAlerts(run.deps)).resolves.toMatchObject({ sent: 101 });
		expect(run.listPending).toHaveBeenCalledTimes(2);
		expect(run.listPending.mock.calls[1]).toEqual([100, { createdAt: full[99]?.createdAt, id: full[99]?.id }]);
	});

	it('stops cleanly when nothing is pending', async () => {
		const run = deps({ pending: [[]] });

		await expect(deliverStockAlerts(run.deps)).resolves.toEqual({ sent: 0, held: 0, waiting: 0 });
	});
});

/**
 * The outbox as the job sees it: the first send under a key decides that key's answer for good, as `claimSend` does
 * (a failed one is tried again). `open` says whether back-in-stock emails may go; `limit` is the period's plan.
 */
function switchableOutbox(start: { open: boolean; limit?: number; earlier?: Record<string, string> }) {
	const state = { open: start.open, used: 0, limit: start.limit ?? Number.POSITIVE_INFINITY };
	const answers = new Map<string, string>(Object.entries(start.earlier ?? {}));
	const delivered: string[] = [];
	const stoppedNow = async () =>
		!state.open ? 'suppressed_use_disabled' : state.used >= state.limit ? 'suppressed_plan_limit' : null;
	const send = async (message: { idempotencyKey?: string }) => {
		const key = message.idempotencyKey as string;
		const earlier = answers.get(key);
		if (earlier && earlier !== 'failed') return { status: earlier };
		const status = !state.open
			? 'suppressed_use_disabled'
			: state.used >= state.limit
				? 'suppressed_plan_limit'
				: 'sent';
		answers.set(key, status);
		if (status === 'sent') {
			state.used += 1;
			delivered.push(key);
		}
		return { status };
	};
	const earlier = async (key: string) => {
		const status = answers.get(key);
		return status ? { status } : null;
	};
	return { state, answers, delivered, stoppedNow, send, earlier };
}

describe('back-in-stock emails switched off or out of plan (owner, 23 Dec 2026)', () => {
	it('skips the whole run while they are off: nothing listed, sent or recorded, and the request still waits', async () => {
		const box = switchableOutbox({ open: false });
		const run = deps({ stoppedNow: box.stoppedNow, send: box.send, earlier: box.earlier });

		await expect(deliverStockAlerts(run.deps)).resolves.toEqual({
			sent: 0,
			held: 0,
			waiting: 0,
			skipped: 'suppressed_use_disabled',
		});
		expect(run.listPending).not.toHaveBeenCalled();
		expect(run.send).not.toHaveBeenCalled();
		expect(run.findByIdempotencyKey).not.toHaveBeenCalled();
		expect(run.markFailed).not.toHaveBeenCalled();
		expect(run.markSent).not.toHaveBeenCalled();
		expect(box.answers.size).toBe(0);
	});

	it('sends once on the first run after they are switched back on', async () => {
		const box = switchableOutbox({ open: false });
		const run = deps({
			pending: [[alert('a1')], [alert('a1')]],
			stoppedNow: box.stoppedNow,
			send: box.send,
			earlier: box.earlier,
		});

		await expect(deliverStockAlerts(run.deps)).resolves.toMatchObject({ skipped: 'suppressed_use_disabled' });
		await expect(deliverStockAlerts(run.deps)).resolves.toMatchObject({ skipped: 'suppressed_use_disabled' });
		box.state.open = true;
		await expect(deliverStockAlerts(run.deps)).resolves.toEqual({ sent: 1, held: 0, waiting: 0 });
		expect(box.delivered).toEqual(['stock:a1']);
		expect(run.markSent).toHaveBeenCalledTimes(1);
	});

	it('sends once a request refused before this change, under its next key', async () => {
		// Refused while emails were off, before runs were skipped: the outbox answers `stock:a1` with that refusal for good.
		const box = switchableOutbox({ open: true, earlier: { 'stock:a1': 'suppressed_channel_disabled' } });
		let removals = 0;
		const run = deps({
			pending: [[alert('a1')], [alert('a1')]],
			stoppedNow: box.stoppedNow,
			send: box.send,
			earlier: box.earlier,
			markSent: async () => {
				removals += 1;
				if (removals === 1) throw new Error('database away');
			},
		});

		// The removal fails once; the next run walks to the same key, gets the outbox's answer, and only removes it.
		await expect(deliverStockAlerts(run.deps)).rejects.toThrow('database away');
		await expect(deliverStockAlerts(run.deps)).resolves.toEqual({ sent: 1, held: 0, waiting: 0 });
		expect(box.delivered).toEqual(['stock:a1:2']);
		expect(box.answers.get('stock:a1')).toBe('suppressed_channel_disabled');
	});

	it('walks past every refused key, and keeps a failed key for the outbox to try again', async () => {
		const refusedTwice = switchableOutbox({
			open: true,
			earlier: { 'stock:a1': 'suppressed_plan_limit', 'stock:a1:2': 'suppressed_use_disabled' },
		});
		const run = deps({
			stoppedNow: refusedTwice.stoppedNow,
			send: refusedTwice.send,
			earlier: refusedTwice.earlier,
		});
		await deliverStockAlerts(run.deps);
		expect(refusedTwice.delivered).toEqual(['stock:a1:3']);

		const failed = switchableOutbox({ open: true, earlier: { 'stock:a1': 'failed' } });
		const again = deps({ stoppedNow: failed.stoppedNow, send: failed.send, earlier: failed.earlier });
		await deliverStockAlerts(again.deps);
		expect(failed.delivered).toEqual(['stock:a1']);
	});

	it('skips the run while the plan’s limit is reached, and sends once it has room again', async () => {
		const box = switchableOutbox({ open: true, limit: 0 });
		const run = deps({
			pending: [[alert('a1')]],
			stoppedNow: box.stoppedNow,
			send: box.send,
			earlier: box.earlier,
		});

		await expect(deliverStockAlerts(run.deps)).resolves.toEqual({
			sent: 0,
			held: 0,
			waiting: 0,
			skipped: 'suppressed_plan_limit',
		});
		expect(run.send).not.toHaveBeenCalled();
		box.state.limit = 1;
		await expect(deliverStockAlerts(run.deps)).resolves.toEqual({ sent: 1, held: 0, waiting: 0 });
		expect(box.delivered).toEqual(['stock:a1']);
	});

	it('stops the run when the limit is reached mid-run: one refusal recorded, the rest untried, all sent once later', async () => {
		const box = switchableOutbox({ open: true, limit: 1 });
		const run = deps({
			pending: [
				[alert('a1'), alert('a2'), alert('a3')],
				[alert('a2'), alert('a3')],
			],
			stoppedNow: box.stoppedNow,
			send: box.send,
			earlier: box.earlier,
		});

		await expect(deliverStockAlerts(run.deps)).resolves.toEqual({
			sent: 1,
			held: 1,
			waiting: 0,
			skipped: 'suppressed_plan_limit',
		});
		expect(run.markFailed).toHaveBeenCalledWith('a2', 'suppressed_plan_limit');
		expect([...box.answers.keys()]).toEqual(['stock:a1', 'stock:a2']);
		// The next period: the refused request goes under its next key, the untried one under its first.
		box.state.limit = 3;
		await expect(deliverStockAlerts(run.deps)).resolves.toEqual({ sent: 2, held: 0, waiting: 0 });
		expect(box.delivered).toEqual(['stock:a1', 'stock:a2:2', 'stock:a3']);
	});
});
