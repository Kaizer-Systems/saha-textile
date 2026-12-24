import type { MessageOutboxStatus, Product, ProductVariant, StockAlert } from '@saha-textile/contracts';

import { websiteFreeToSell } from '../locations/stock-location';
import { emailPictureUrl } from '../media/email-pictures';

import type { ProductVariantRepository, StockAlertRepository } from '../ports/catalog-extended.repository';
import type { ProductRepository } from '../ports/catalog.repository';
import type { CustomerRepository } from '../ports/customer.repository';
import type { MessageOutboxRepository } from '../ports/governance.repository';
import type { MediaAssetRepository } from '../ports/media.repository';
import type {
	NotificationKind,
	NotificationPort,
	NotificationSendCheck,
	NotificationStop,
} from '../ports/notification.port';
import type { StoragePort } from '../ports/storage.port';

const BATCH = 100;
/**
 * The provider took the message: being sent, sent, or reported delivered or undelivered afterwards. Anything else,
 * suppressed included, is not a send.
 */
const ACCEPTED = new Set(['queued', 'sent', 'delivered', 'undelivered']);
/** Answers given without reaching the provider. The outbox keeps them for good under their key. */
const REFUSED: ReadonlySet<MessageOutboxStatus> = new Set<MessageOutboxStatus>([
	'suppressed_channel_disabled',
	'suppressed_no_consent',
	'suppressed_plan_limit',
	'suppressed_use_disabled',
	'suppressed_country_not_offered',
]);
/**
 * Refusals that hold for every request, not just one: a switch off, or the plan used up. A send that meets one ends the
 * run, so emails going off mid-run record one refusal, not one for each request left.
 */
const STOPS_THE_RUN: ReadonlySet<MessageOutboxStatus> = new Set<MessageOutboxStatus>([
	'suppressed_channel_disabled',
	'suppressed_use_disabled',
	'suppressed_plan_limit',
]);
type StopsTheRun = Extract<NotificationStop, MessageOutboxStatus>;
const stopsTheRun = (status: MessageOutboxStatus): status is StopsTheRun => STOPS_THE_RUN.has(status);
/** Every back-in-stock message: a transactional email from the back_in_stock template. */
const BACK_IN_STOCK_EMAIL = {
	channel: 'email',
	category: 'transactional',
	templateKey: 'back_in_stock',
} as const satisfies NotificationKind;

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
	/** Sends the email, and says first whether back-in-stock emails may go at all right now. */
	notifications: NotificationPort & NotificationSendCheck;
	/** Earlier answers under a request's keys, to find the key its email goes under (`sendKey`). */
	outbox: Pick<MessageOutboxRepository, 'findByIdempotencyKey'>;
	now: () => Date;
}

export interface StockAlertRun {
	sent: number;
	held: number;
	waiting: number;
	/**
	 * Why the run stopped: back-in-stock emails could not go at its start (nothing was tried or recorded), or went off
	 * during it (the request that met the refusal is held, the rest are not tried). Absent when the run went through.
	 */
	skipped?: NotificationStop;
}

/**
 * Tells signed-in customers when a variant they asked about can be bought.
 *
 * Only waiting requests are listed (owner, 23 Dec 2026). A request leaves the list only once the provider took its
 * email; a failed or suppressed send records why and keeps waiting. Walks every waiting request, so requests for
 * sold-out variants cannot block the rest.
 *
 * Off means not tried (owner, 23 Dec 2026: "the 15-minute check first looks at whether back-in-stock emails are allowed
 * right now, and if not, skips the run without trying"). While they are switched off or the plan is used up, the run
 * lists nothing, sends nothing and records nothing; the waiting requests go on the first run after emails are back on.
 *
 * Never twice: each request has its own id and its email carries the key `stock:<id>` (`sendKey`), which the
 * notification outbox claims before sending. A second copy of this job running at the same moment (lease or none), or
 * the next run after a send whose removal failed, gets the outbox's earlier answer under that key instead of a second
 * email, and then removes the request. A later tap is a new request with a new id and key, so it is sent again.
 */
export async function deliverStockAlerts(deps: StockAlertDeps): Promise<StockAlertRun> {
	const run: StockAlertRun = { sent: 0, held: 0, waiting: 0 };
	const off = await deps.notifications.stoppedNow(BACK_IN_STOCK_EMAIL);
	if (off) return { ...run, skipped: off };
	let cursor: { createdAt: string; id: string } | undefined;
	for (;;) {
		const batch = await deps.alerts.listPending(BATCH, cursor);
		for (const alert of batch) {
			const stopped = await deliverOne(deps, alert, run);
			if (stopped) return { ...run, skipped: stopped };
		}
		const last = batch.at(-1);
		if (!last || batch.length < BATCH) return run;
		cursor = { createdAt: last.createdAt, id: last.id };
	}
}

/** Sends one request's email when it can go. Returns the refusal that ends the run, if the send met one. */
async function deliverOne(deps: StockAlertDeps, alert: StockAlert, run: StockAlertRun): Promise<StopsTheRun | null> {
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
		return null;
	}
	if (!customer.email) {
		await hold(deps, alert, 'no email address', run);
		return null;
	}
	let status: MessageOutboxStatus;
	try {
		const result = await deps.notifications.send({
			...BACK_IN_STOCK_EMAIL,
			destination: customer.email,
			userId: alert.customerId,
			idempotencyKey: await sendKey(deps, alert),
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
		return null;
	}
	if (!ACCEPTED.has(status)) {
		await hold(deps, alert, status, run);
		return stopsTheRun(status) ? status : null;
	}
	// The email went, so the request leaves the waiting list. If that write fails the run stops here and the request
	// stays; the next run's send under the same key gets this send's answer from the outbox, so it removes the request
	// without a second email.
	await deps.alerts.markSent(alert, deps.now().toISOString());
	run.sent += 1;
	return null;
}

/**
 * The key a request's email goes under: `stock:<id>`, or its next key, `stock:<id>:2`, `stock:<id>:3` and so on, when
 * the outbox refused every earlier one.
 *
 * The outbox answers a key with its first final answer for good, so a send refused (suppressed) while emails were off
 * would answer every later run the same way and the request would never go, even after emails were back on; a new tap
 * cannot replace it either, as one request waits per customer and item. A refused send reached no provider, so moving
 * on to the next key can never make a second email. A key that was sent, is being sent or failed is kept: the outbox
 * answers a sent one with that answer (the request is then removed, no second email) and tries a failed one again. Two
 * copies of the job walk the same keys to the same one, so the outbox's claim on it still lets one send through.
 * Requests refused before 23 Dec 2026 under `stock:<id>` go under `stock:<id>:2`.
 */
async function sendKey(deps: StockAlertDeps, alert: StockAlert): Promise<string> {
	const first = `stock:${alert.id}`;
	for (let attempt = 1; ; attempt += 1) {
		const key = attempt === 1 ? first : `${first}:${attempt}`;
		const earlier = await deps.outbox.findByIdempotencyKey(key);
		if (!earlier || !REFUSED.has(earlier.status)) return key;
	}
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
