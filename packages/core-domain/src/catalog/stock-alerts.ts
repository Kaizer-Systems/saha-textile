import type { Product, ProductVariant, StockAlert } from '@saha-textile/contracts';

import { websiteFreeToSell } from '../locations/stock-location';
import { emailPictureUrl } from '../media/email-pictures';

import type { ProductVariantRepository, StockAlertRepository } from '../ports/catalog-extended.repository';
import type { ProductRepository } from '../ports/catalog.repository';
import type { CustomerRepository } from '../ports/customer.repository';
import type { MediaAssetRepository } from '../ports/media.repository';
import type { NotificationPort } from '../ports/notification.port';
import type { StoragePort } from '../ports/storage.port';

const BATCH = 100;
/** The provider took the message. Anything else, suppressed included, is not a send. */
const ACCEPTED = new Set(['queued', 'sent', 'delivered']);

export interface StockAlertDeps {
	alerts: StockAlertRepository;
	products: Pick<ProductRepository, 'findById'>;
	variants: Pick<ProductVariantRepository, 'findById'>;
	customers: Pick<CustomerRepository, 'findById'>;
	/** The product's photos and where their files are served, for the email's picture. */
	media: Pick<MediaAssetRepository, 'findManyByIds'>;
	storage: Pick<StoragePort, 'getUrl'>;
	/**
	 * The whole address of a product's page in the customer's language (null: none saved), which the email's button
	 * opens. The API builds it from this deployment's own shop address, so an email sent from staging opens staging.
	 */
	productUrl: (slug: string, locale: string | null) => string;
	notifications: NotificationPort;
	now: () => Date;
}

export interface StockAlertRun {
	sent: number;
	held: number;
	waiting: number;
}

/**
 * Tells signed-in customers when a variant they asked about can be bought.
 *
 * Only waiting requests are listed (owner, 23 Dec 2026). A request leaves the list only once the provider took its
 * email; a failed or suppressed send records why and keeps waiting. Walks every waiting request, so requests for
 * sold-out variants cannot block the rest.
 *
 * Never twice: each request has its own id and its email carries the key `stock:<id>`, which the notification outbox
 * claims before sending. A second copy of this job running at the same moment (lease or none), or the next run after a
 * send whose removal failed, gets the outbox's earlier answer under that key instead of a second email, and then
 * removes the request. A later tap is a new request with a new id and key, so it is sent again.
 */
export async function deliverStockAlerts(deps: StockAlertDeps): Promise<StockAlertRun> {
	const run: StockAlertRun = { sent: 0, held: 0, waiting: 0 };
	let cursor: { createdAt: string; id: string } | undefined;
	for (;;) {
		const batch = await deps.alerts.listPending(BATCH, cursor);
		for (const alert of batch) await deliverOne(deps, alert, run);
		const last = batch.at(-1);
		if (!last || batch.length < BATCH) return run;
		cursor = { createdAt: last.createdAt, id: last.id };
	}
}

async function deliverOne(deps: StockAlertDeps, alert: StockAlert, run: StockAlertRun): Promise<void> {
	const [product, variant, customer] = await Promise.all([
		deps.products.findById(alert.productId, 'public'),
		deps.variants.findById(alert.variantId, 'public'),
		deps.customers.findById(alert.customerId),
	]);
	// Held pieces, pieces kept for orders and stock at locations that don't ship online are not for sale on the website:
	// the message waits for free-to-sell stock there (brief "Locations, refunds and money from abroad" §2, decision 4).
	// A customer who is gone or was deleted is never emailed; their request stays waiting, as it always has.
	const free = variant ? websiteFreeToSell(variant.stock) : 0;
	const canBuy = !!variant && (free > 0 || !!product?.madeToOrder);
	if (!product || !canBuy || !customer || customer.status === 'deleted') {
		run.waiting += 1;
		return;
	}
	if (!customer.email) {
		await hold(deps, alert, 'no email address', run);
		return;
	}
	let status: string;
	try {
		const result = await deps.notifications.send({
			channel: 'email',
			category: 'transactional',
			templateKey: 'back_in_stock',
			destination: customer.email,
			userId: alert.customerId,
			idempotencyKey: `stock:${alert.id}`,
			// What back_in_stock reads. Copied values, kept as issued on purpose: the product's name (in English, as the
			// email's own words are), its picture and its page's address as they are at the send; a later rename or a new
			// photo never changes an email already sent, and the picture is an email picture, kept for good.
			variables: {
				product_name: product.title.en,
				image: await pictureOf(deps, product, variant),
				product_url: deps.productUrl(product.slug, customer.preferredLocale ?? null),
			},
		});
		status = result.status;
	} catch {
		await hold(deps, alert, 'could not send', run);
		return;
	}
	if (!ACCEPTED.has(status)) {
		await hold(deps, alert, status, run);
		return;
	}
	// The email went, so the request leaves the waiting list. If that write fails the run stops here and the request
	// stays; the next run's send under the same key gets this send's answer from the outbox, so it removes the request
	// without a second email.
	await deps.alerts.markSent(alert, deps.now().toISOString());
	run.sent += 1;
}

/** The variant's own photo when it has one ready, else the product's main photo, as emails show it; else nothing. */
async function pictureOf(deps: StockAlertDeps, product: Product, variant: ProductVariant): Promise<string> {
	const own = variant.media?.primaryAssetId ?? null;
	const ids = [...new Set([own, product.media.gallery[0]].filter((id): id is string => !!id))];
	const assets = ids.length ? await deps.media.findManyByIds(ids) : [];
	for (const id of ids) {
		const asset = assets.find((row) => row.id === id);
		const versionId = id === own ? (variant.media?.primaryVersionId ?? null) : (product.media.versions[id] ?? null);
		const url = asset ? emailPictureUrl(asset, (key) => deps.storage.getUrl(key), versionId) : '';
		if (url) return url;
	}
	return '';
}

async function hold(deps: StockAlertDeps, alert: StockAlert, error: string, run: StockAlertRun): Promise<void> {
	await deps.alerts.markFailed(alert.id, error);
	run.held += 1;
}
