/* ============================================================================
 * NEXT-GEN-UI · Backend request-path atlas
 * ----------------------------------------------------------------------------
 * WHAT: an interactive view of representative backend paths: current code, target design, checks.
 * WHY: engineers need existing behaviour shown apart from intended behaviour.
 * HOW: filterable request cards render path records with their source files.
 * TUNING: keep path status, risk, lens labels and sources aligned with the code.
 * ========================================================================= */

import React, { useMemo, useRef, useState } from 'react';

import styles from './styles.module.css';

type RequestStatus = 'implemented' | 'scaffolded' | 'planned' | 'deferred';
type RequestArea = 'catalogue' | 'commerce' | 'identity' | 'operations' | 'platform';
type Risk = 'observe' | 'high' | 'critical';
type Lens = 'current' | 'target' | 'verify';

type RequestPath = {
	id: string;
	title: string;
	area: RequestArea;
	status: RequestStatus;
	risk: Risk;
	method: string;
	path: string;
	summary: string;
	current: string;
	target: string;
	verify: string;
	layers: Array<{ label: string; detail: string }>;
	sources: string[];
};

const requestPaths: RequestPath[] = [
	{
		id: 'catalogue-list',
		title: 'List public products',
		area: 'catalogue',
		status: 'scaffolded',
		risk: 'critical',
		method: 'GET',
		path: '/catalog/products',
		summary: 'Read a public catalogue page without exposing non-public products.',
		current:
			'The public controller takes no status filter and always asks for the public audience, so lists and direct reads return live products only. The storefront reads `/catalog/placements`, `/catalog/home` and `/catalog/cards`.',
		target: 'Public catalogue reads force live visibility on the server. MongoDB stays the source of truth.',
		verify: 'Send anonymous requests for every non-public status. Check the response fields, try category and facet combinations, and confirm the public handler cannot select an admin-only state.',
		layers: [
			{ label: 'Request', detail: 'Query parameters' },
			{ label: 'Controller', detail: 'ProductsController' },
			{ label: 'Application', detail: 'CatalogService' },
			{ label: 'Port', detail: 'ProductRepository' },
			{ label: 'Adapter', detail: 'MongoProductRepository' },
			{ label: 'Persistence', detail: 'ProductModel' },
		],
		sources: [
			'apps/api/src/catalog/products.controller.ts',
			'apps/api/src/catalog/catalog.service.ts',
			'packages/adapters-db-mongo/src/repositories/product.repository.ts',
			'docs/engineering-live-context/owner-decisions-log.mdx',
		],
	},
	{
		id: 'cart-mutation',
		title: 'Change a cart',
		area: 'commerce',
		status: 'scaffolded',
		risk: 'critical',
		method: 'POST',
		path: '/cart/current/lines',
		summary: 'Change only the cart owned by the signed-in shopper or the opaque guest identity.',
		current:
			'The session, or the httpOnly `st_guest` cookie for a guest, finds the cart; the browser sends no cart id. Adding or changing a line prices it from the live catalogue and refuses a quantity above the stock or a cut below the product’s shortest. Every read prices each line again and marks one that can no longer be bought. `GET /cart/:id` answers not-found to anyone but the cart’s owner or staff holding `cart.index`.',
		target: 'The session or guest cookie resolves the cart, with no owner id from the caller. Every change revalidates the product, configuration, stock and line signature before saving.',
		verify: 'Try cross-cart reads, forged guest tokens, retired variants and excessive quantities. Expect line-level errors and no silent data loss.',
		layers: [
			{ label: 'Identity', detail: 'User or guest cookie' },
			{ label: 'Controller', detail: 'CartController' },
			{ label: 'Application', detail: 'CartLinesService' },
			{ label: 'Port', detail: 'CartRepository' },
			{ label: 'Adapter', detail: 'MongoCartRepository' },
			{ label: 'Persistence', detail: 'CartModel' },
		],
		sources: [
			'apps/api/src/cart',
			'packages/core-domain/src/ports/cart.repository.ts',
			'packages/adapters-db-mongo/src/models/cart.model.ts',
			'docs/engineering-live-context/owner-decisions-log.mdx',
		],
	},
	{
		id: 'browser-auth',
		title: 'Establish a browser session',
		area: 'identity',
		status: 'scaffolded',
		risk: 'critical',
		method: 'POST',
		path: '/auth/storefront/login/password',
		summary: 'Authenticate a browser without exposing reusable session credentials to Angular storage.',
		current:
			'The API sets httpOnly access and refresh cookies for one audience, stores refresh families and a per-session CSRF hash, rotates atomically and revokes a family on reuse. It returns only sanitized user and session data. Both Angular applications use cookie-only gateways with single-flight refresh and cross-tab locks.',
		target: 'Sessions stay in httpOnly cookies, CSRF stays double-submit, and storefront and admin authority stay separate.',
		verify: 'Confirm that tokens never reach browser storage, an unsafe request without CSRF fails, refresh reuse revokes the family, and a storefront session cannot use admin routes.',
		layers: [
			{ label: 'Credentials', detail: 'Validated secret' },
			{ label: 'Controller', detail: 'AuthController' },
			{ label: 'Application', detail: 'AuthService' },
			{ label: 'Port', detail: 'AuthPort + user repo' },
			{ label: 'Adapter', detail: 'Argon2 + JWT / Mongo' },
			{ label: 'Session', detail: 'Cookie + persisted family' },
		],
		sources: [
			'apps/api/src/auth',
			'apps/api/src/infra/argon2-jwt.auth.ts',
			'packages/core-domain/src/ports/auth.port.ts',
			'docs/engineering-live-context/codex-auth-architecture-db-and-request-plan.mdx',
		],
	},
	{
		id: 'order-read',
		title: 'Read one customer order',
		area: 'commerce',
		status: 'scaffolded',
		risk: 'critical',
		method: 'GET',
		path: '/orders/mine/:orderNumber',
		summary: 'Return an order only to the shopper who owns it.',
		current:
			'The route takes a storefront session only. It finds the order by its number and answers not-found unless `order.userId` is the signed-in shopper. Staff read orders on a separate route, `GET /admin/orders/:id`, under the `order.index` permission and the location rules.',
		target: 'A storefront read is scoped to its owner. Admin access uses a separate route and permission, and each actor receives its own response shape.',
		verify: 'Create two customers and confirm neither can read the other customer’s order by changing the number. Repeat with an admin session, a disabled account and a missing record.',
		layers: [
			{ label: 'Identity', detail: 'Storefront session' },
			{ label: 'Guard', detail: 'SessionGuard + ownership' },
			{ label: 'Controller', detail: 'OrdersController' },
			{ label: 'Application', detail: 'OrdersService' },
			{ label: 'Port', detail: 'OrderRepository' },
			{ label: 'Persistence', detail: 'OrderModel' },
		],
		sources: [
			'apps/api/src/orders/orders.controller.ts',
			'apps/api/src/orders/orders.service.ts',
			'packages/adapters-db-mongo/src/repositories/order.repository.ts',
			'docs/engineering-live-context/saha-textile-technical-knowledgebase.mdx',
		],
	},
	{
		id: 'place-order',
		title: 'Place an order',
		area: 'commerce',
		status: 'scaffolded',
		risk: 'critical',
		method: 'POST',
		path: '/storefront/checkout/place',
		summary: 'Convert an owned, revalidated cart into one durable commerce outcome exactly once.',
		current:
			'The service reads the signed-in shopper’s cart and prices it again on the server. An idempotency key finds a repeated request. One transaction takes the order number, chooses where the order goes from, holds its stock for 15 minutes, saves the order and pays any gift card and wallet share. The payment attempt is saved after that transaction, and the reply hands the browser to the gateway.',
		target: 'The payment attempt joins the order’s transaction, and each stage writes an audit record.',
		verify: 'Inject a failure after each write, repeat identical requests, race for stock and replay callbacks. Expect one complete result or a full rollback, never a half-created order.',
		layers: [
			{ label: 'Request', detail: 'Owned cart + key' },
			{ label: 'Controller', detail: 'ShopCheckoutController' },
			{ label: 'Application', detail: 'ShopCheckoutService' },
			{ label: 'Domain', detail: 'Pricing invariants' },
			{ label: 'Ports', detail: 'Repos + providers' },
			{ label: 'Transaction', detail: 'Atomic records' },
		],
		sources: [
			'apps/api/src/shop-checkout/shop-checkout.controller.ts',
			'apps/api/src/shop-checkout/shop-checkout.service.ts',
			'apps/api/src/shop-checkout/shop-payments.service.ts',
			'packages/core-domain/src/pricing',
			'packages/core-domain/src/ports/payment-gateway.port.ts',
			'docs/engineering-live-context/api-db-development-roadmap-with-pending-decision-gates.mdx',
		],
	},
	{
		id: 'admin-order-status',
		title: 'Change order status as an operator',
		area: 'operations',
		status: 'scaffolded',
		risk: 'high',
		method: 'POST',
		path: '/admin/orders/:id/status',
		summary: 'Authorize, validate, record and safely make one step of an order’s status.',
		current:
			'The route requires an admin session, CSRF and the permission of the step asked for: `order.ship` for Shipped, Out for delivery and Delivered, `order.cancel` for Cancelled and `order.update` for the rest. The actor must work at the order’s location. The status machine in the core refuses a step that is not allowed (409 `status_blocked`), and a step asked from a status the order has left is refused. The order is saved over its revision in one transaction with a history entry naming who made the step; a cancel also writes an audit record.',
		target: 'Every step checks the permission, the legal transition and the order’s revision, and writes an immutable audit record.',
		verify: 'Test every illegal transition, a stale revision, a customer session, a role without the step’s permission, missing CSRF and a concurrent update. Confirm the history entry shows who changed what and why.',
		layers: [
			{ label: 'Admin session', detail: 'Audience + CSRF' },
			{ label: 'Authorization', detail: 'Step permission + location' },
			{ label: 'Controller', detail: 'AdminOrdersController' },
			{ label: 'Use case', detail: 'Status machine' },
			{ label: 'Repository', detail: 'Revision-checked save' },
			{ label: 'Record', detail: 'History entry' },
		],
		sources: [
			'apps/api/src/admin-orders/admin-orders.controller.ts',
			'apps/api/src/admin-orders/admin-orders.service.ts',
			'packages/core-domain/src/orders/status-machine.ts',
			'apps/api/src/locations/place.decorator.ts',
		],
	},
	{
		id: 'search',
		title: 'Run storefront search',
		area: 'catalogue',
		status: 'scaffolded',
		risk: 'high',
		method: 'GET',
		path: '/catalog/search',
		summary: 'Serve typo-tolerant search while MongoDB stays the source of truth.',
		current:
			'`SearchPort` is bound to self-hosted Meilisearch. The index holds ids and words; cards and prices come from MongoDB. Product changes reach the index through a change queue. If the index is down this route answers 503 `search_unavailable`, while category listings fall back to MongoDB.',
		target: 'Product changes reach the index through an outbox, and facet configuration decides what is exposed. A full reindex rebuilds from MongoDB.',
		verify: 'Destroy and rebuild the index. Test removal of unpublished products, configured facets, no-result handling and behaviour when the index is down.',
		layers: [
			{ label: 'Request', detail: 'Normalized query' },
			{ label: 'Controller', detail: 'CatalogSearchController' },
			{ label: 'Application', detail: 'CatalogPublicService' },
			{ label: 'Port', detail: 'SearchPort' },
			{ label: 'Adapter', detail: 'MeilisearchSearch' },
			{ label: 'Source', detail: 'MongoDB' },
		],
		sources: [
			'apps/api/src/catalog/catalog-search.controller.ts',
			'packages/core-domain/src/ports/search.port.ts',
			'apps/api/src/search/meilisearch-search.ts',
			'docs/engineering-live-context/owner-decisions-log.mdx',
		],
	},
	{
		id: 'readiness',
		title: 'Check runtime readiness',
		area: 'platform',
		status: 'implemented',
		risk: 'high',
		method: 'GET',
		path: '/health/ready',
		summary: 'Tell a running process apart from one that can serve requests.',
		current:
			'`/health/live` checks nothing external. `/health/ready` checks MongoDB and Redis and answers 503 when either is down. It reports search, and a sign-in PayPal refused, as `degraded` and stays ready, because listings fall back to MongoDB and the shop sells without PayPal. `/health` is an alias of `/health/live`.',
		target: 'Readiness fails for every dependency the API cannot serve without, reports the optional ones, and exposes no secrets.',
		verify: 'Stop each dependency in turn. Confirm that liveness still answers, readiness answers 503 with a sanitized list when MongoDB or Redis is down, and a deployment health check blocks promotion.',
		layers: [
			{ label: 'Probe', detail: 'Live or ready' },
			{ label: 'Controller', detail: 'Health boundary' },
			{ label: 'Checks', detail: 'Dependency probes' },
			{ label: 'Required', detail: 'MongoDB and Redis' },
			{ label: 'Optional', detail: 'Search index' },
			{ label: 'Deploy', detail: 'Promotion gate' },
		],
		sources: [
			'apps/api/src/health/health.controller.ts',
			'apps/api/src/health/readiness-probe.ts',
			'apps/api/src/infra/persistence.module.ts',
			'docs/engineering-live-context/execution-roadmap.mdx',
		],
	},
	{
		id: 'api-reference',
		title: 'Publish the API contract',
		area: 'platform',
		status: 'scaffolded',
		risk: 'observe',
		method: 'GET',
		path: '/api/reference',
		summary: 'Generate one machine-readable contract and present it through one reference.',
		current:
			'The API serves the document at `/openapi.json`. The portal build generates the same document as `/api/openapi.json`, and Scalar renders it at `/api/reference/`. It describes each contract-checked request and each route’s access, grouped by area; an answer is described where the route declares one. Test Request sends to the API sandbox on demo data, or to an API on the reader’s own computer.',
		target: 'CI generates and checks the document, and every operation describes its answer and its error codes.',
		verify: 'Check operation coverage, security metadata, schemas, errors, idempotency and side effects. Confirm that no production secret or production target appears in the reference.',
		layers: [
			{ label: 'Contracts', detail: 'Zod DTO families' },
			{ label: 'Controllers', detail: 'Operation metadata' },
			{ label: 'Generator', detail: 'OpenAPI document' },
			{ label: 'Check', detail: 'Tag check' },
			{ label: 'Portal', detail: 'Scalar reference' },
			{ label: 'Test Request', detail: 'Sandbox or local API' },
		],
		sources: [
			'apps/api/src/openapi.ts',
			'apps/api/src/generate-openapi.ts',
			'apps/developer-portal-scalar',
			'docs/api/openapi-and-scalar.md',
		],
	},
];

const areaLabels: Record<RequestArea | 'all', string> = {
	all: 'All paths',
	catalogue: 'Catalogue',
	commerce: 'Commerce',
	identity: 'Identity',
	operations: 'Operations',
	platform: 'Platform',
};

const statusLabels: Record<RequestStatus, string> = {
	implemented: 'Implemented',
	scaffolded: 'Scaffolded',
	planned: 'Planned',
	deferred: 'Deferred',
};

const riskLabels: Record<Risk | 'all', string> = {
	all: 'All risk levels',
	observe: 'Observe',
	high: 'High',
	critical: 'Critical',
};

const lensLabels: Record<Lens, string> = {
	current: 'Current code',
	target: 'Target design',
	verify: 'How to check it',
};

export function BackendRequestAtlas(): React.ReactNode {
	const [area, setArea] = useState<RequestArea | 'all'>('all');
	const [risk, setRisk] = useState<Risk | 'all'>('all');
	const [selectedId, setSelectedId] = useState(requestPaths[0].id);
	const [lens, setLens] = useState<Lens>('current');
	const lensButtons = useRef<Array<HTMLButtonElement | null>>([]);
	const areaPaths = useMemo(() => requestPaths.filter((request) => area === 'all' || request.area === area), [area]);
	const availableRisks = (['critical', 'high', 'observe'] as Risk[]).filter((candidate) =>
		areaPaths.some((request) => request.risk === candidate),
	);
	const effectiveRisk = risk === 'all' || availableRisks.includes(risk) ? risk : 'all';
	const visiblePaths = areaPaths.filter((request) => effectiveRisk === 'all' || request.risk === effectiveRisk);
	const selectedPath = visiblePaths.find((request) => request.id === selectedId) ?? visiblePaths[0];
	const lenses: Lens[] = ['current', 'target', 'verify'];

	const handleLensKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
		let nextIndex: number | undefined;
		if (event.key === 'ArrowRight') nextIndex = (index + 1) % lenses.length;
		if (event.key === 'ArrowLeft') nextIndex = (index - 1 + lenses.length) % lenses.length;
		if (event.key === 'Home') nextIndex = 0;
		if (event.key === 'End') nextIndex = lenses.length - 1;
		if (nextIndex === undefined) return;
		event.preventDefault();
		setLens(lenses[nextIndex]);
		lensButtons.current[nextIndex]?.focus();
	};

	return (
		<section
			className={styles.atlas}
			aria-label="Backend request-path atlas"
		>
			<div className={styles.filters}>
				<div>
					<span className={styles.filterLabel}>Capability area</span>
					<div
						className={styles.filterGroup}
						aria-label="Filter request paths by capability area"
					>
						{(['all', 'catalogue', 'commerce', 'identity', 'operations', 'platform'] as const).map(
							(candidate) => (
								<button
									key={candidate}
									type="button"
									aria-pressed={area === candidate}
									className={area === candidate ? styles.activeFilter : styles.filter}
									onClick={() => setArea(candidate)}
								>
									{areaLabels[candidate]}
								</button>
							),
						)}
					</div>
				</div>
				<div>
					<span className={styles.filterLabel}>Risk</span>
					<div
						className={styles.filterGroup}
						aria-label="Filter request paths by current risk"
					>
						{(['all', ...availableRisks] as Array<Risk | 'all'>).map((candidate) => (
							<button
								key={candidate}
								type="button"
								aria-pressed={effectiveRisk === candidate}
								className={effectiveRisk === candidate ? styles.activeFilter : styles.filter}
								onClick={() => setRisk(candidate)}
							>
								{riskLabels[candidate]}
							</button>
						))}
					</div>
				</div>
			</div>

			<div className={styles.workspace}>
				<nav
					className={styles.pathList}
					aria-label="Choose a backend request path"
				>
					{visiblePaths.map((request) => (
						<button
							key={request.id}
							type="button"
							className={selectedPath.id === request.id ? styles.activePath : styles.path}
							aria-current={selectedPath.id === request.id ? 'true' : undefined}
							onClick={() => setSelectedId(request.id)}
						>
							<span className={styles.route}>
								<small>{request.method}</small>
								<code>{request.path}</code>
							</span>
							<strong>{request.title}</strong>
							<span className={styles.pathMeta}>
								<small className={styles[request.status]}>{statusLabels[request.status]}</small>
								<small className={styles[request.risk]}>{riskLabels[request.risk]} risk</small>
							</span>
						</button>
					))}
				</nav>

				<article className={styles.detail}>
					<header>
						<div>
							<span className={styles.eyebrow}>{areaLabels[selectedPath.area]} request path</span>
							<h2>{selectedPath.title}</h2>
						</div>
						<div className={styles.badges}>
							<span className={styles[selectedPath.status]}>{statusLabels[selectedPath.status]}</span>
							<span className={styles[selectedPath.risk]}>{riskLabels[selectedPath.risk]} risk</span>
						</div>
					</header>
					<p className={styles.summary}>{selectedPath.summary}</p>

					<ol
						className={styles.pipeline}
						aria-label="Request boundary pipeline"
					>
						{selectedPath.layers.map((layer, index) => (
							<li key={`${layer.label}-${layer.detail}`}>
								<span>{String(index + 1).padStart(2, '0')}</span>
								<strong>{layer.label}</strong>
								<small>{layer.detail}</small>
							</li>
						))}
					</ol>

					<div
						className={styles.lensTabs}
						role="tablist"
						aria-label="Request path view"
					>
						{lenses.map((candidate, index) => (
							<button
								key={candidate}
								ref={(element) => {
									lensButtons.current[index] = element;
								}}
								type="button"
								role="tab"
								id={`backend-lens-${candidate}`}
								aria-controls="backend-lens-panel"
								aria-selected={lens === candidate}
								tabIndex={lens === candidate ? 0 : -1}
								className={lens === candidate ? styles.activeLens : styles.lens}
								onClick={() => setLens(candidate)}
								onKeyDown={(event) => handleLensKeyDown(event, index)}
							>
								{lensLabels[candidate]}
							</button>
						))}
					</div>
					<div
						className={styles.lensPanel}
						role="tabpanel"
						id="backend-lens-panel"
						aria-labelledby={`backend-lens-${lens}`}
					>
						<span className={styles.eyebrow}>{lensLabels[lens]}</span>
						<p>{selectedPath[lens]}</p>
					</div>

					<details className={styles.evidence}>
						<summary>Sources</summary>
						<ul>
							{selectedPath.sources.map((source) => (
								<li key={source}>
									<code>{source}</code>
								</li>
							))}
						</ul>
					</details>
				</article>
			</div>
		</section>
	);
}
