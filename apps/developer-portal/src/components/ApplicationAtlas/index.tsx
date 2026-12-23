/* ============================================================================
 * NEXT-GEN-UI · Frontend application atlas
 * What: filterable Storefront/Admin capability and state-ownership reference.
 * Why: a finished-looking screen can still lack real data and writes.
 * How: cards list each capability, its data source and its source files.
 * Tuning knobs: capability copy, status filters, caution text, and search labels.
 * ========================================================================= */

import React, { useMemo, useRef, useState } from 'react';

import styles from './styles.module.css';

type Application = 'storefront' | 'admin';
type LifecycleStatus = 'implemented' | 'scaffolded' | 'planned' | 'deferred' | 'deprecated';

type AtlasItem = {
	name: string;
	summary: string;
	status: LifecycleStatus;
	runtime: string;
	data: string;
	sources: string[];
	caution?: string;
};

const statusOrder: LifecycleStatus[] = ['implemented', 'scaffolded', 'planned', 'deferred', 'deprecated'];

const atlases: Record<Application, AtlasItem[]> = {
	storefront: [
		{
			name: 'Routing and server rendering',
			summary: 'File-based customer routes render through AnalogJS and the Nitro node-server preset.',
			status: 'implemented',
			runtime: 'Angular 22, AnalogJS and Nitro',
			data: 'Route components fetch their own query data.',
			sources: ['apps/storefront/src/app/pages', 'apps/storefront/vite.config.ts'],
		},
		{
			name: 'Catalogue listing',
			summary: 'Category pages, the home page, the menu, cards, search and old addresses read the catalogue API.',
			status: 'scaffolded',
			runtime: 'Collection pages and shop feature components',
			data: 'GET /catalog/* for catalogue responses, including the menu. The attribute filter list reads a JSON file.',
			sources: [
				'apps/storefront/src/app/data-access/services/product.service.ts',
				'apps/storefront/src/app/data-access/queries/product.queries.ts',
			],
			caution:
				'Check the service behind a screen: the Offers page’s coupons and the shop settings read JSON files.',
		},
		{
			name: 'Product detail',
			summary:
				'The slug route with the gallery, options, related and trending products, reviews, FAQ, questions and stock alerts.',
			status: 'scaffolded',
			runtime: 'Dynamic /<locale>/product/[slug] route',
			data: 'Product, gallery, relations, trending, reviews, FAQ and questions use the API, as do review submission, editing and photo upload.',
			sources: [
				'apps/storefront/src/app/pages/product/[slug].page.ts',
				'apps/storefront/src/app/features/shop/product-detail',
			],
		},
		{
			name: 'Cart',
			summary:
				'The cart is held by the API and priced there from the live catalogue; classic NgRx mirrors it in the browser.',
			status: 'implemented',
			runtime: 'Classic NgRx store and effects over the cart API',
			data: 'GET and writes under /cart/current. The browser sends choices, never prices.',
			sources: [
				'apps/storefront/src/app/core/state/cart',
				'apps/storefront/src/app/features/shop/cart',
				'apps/storefront/src/app/data-access/services/cart.service.ts',
			],
		},
		{
			name: 'Checkout and payment handoff',
			summary:
				'The checkout page shows the totals the API quotes, places the order and hands the shopper to the payment gateway. The return page reads the payment’s outcome.',
			status: 'scaffolded',
			runtime: 'Checkout page, checkout gateway and payment return page',
			data: 'POST /storefront/checkout/quote and /storefront/checkout/place, then the attempt routes under /storefront/checkout/attempts. The browser sends choices and an idempotency key, never prices.',
			sources: [
				'apps/storefront/src/app/pages/checkout/index.page.ts',
				'apps/storefront/src/app/features/shop/checkout',
				'apps/storefront/src/app/core/checkout/checkout.gateway.ts',
			],
			caution:
				'The API prices the cart again when the order is placed and refuses a total that differs from the one shown.',
		},
		{
			name: 'Authentication and account',
			summary: 'Signup, sign-in, social sign-in, recovery and the account screens are routed.',
			status: 'scaffolded',
			runtime: 'Cookie auth gateway, SignalStore and account pages',
			data: 'Sign-in, profile, addresses, sign-in methods, sessions, contact changes, orders, the wallet and gift cards use the API. The points, refund, notification and bank details screens read JSON files.',
			sources: [
				'apps/storefront/src/app/core/state/auth.store.ts',
				'apps/storefront/src/app/pages/auth',
				'apps/storefront/src/app/pages/account',
			],
		},
		{
			name: 'Languages',
			summary:
				'Every page is served under /en/ or /bn/, and the switcher links to the same page in the other language.',
			status: 'scaffolded',
			runtime: 'Transloco HTTP loader and locale routing',
			data: 'English and Bengali dictionaries. Catalogue labels come from the API.',
			sources: ['apps/storefront/src/app/app.config.ts', 'apps/storefront/src/app/core/i18n'],
			caution: 'A key goes into both dictionaries: `pnpm check:i18n-parity` fails when they differ.',
		},
		{
			name: 'Installable app',
			summary:
				'The shop installs as an app, with Get the App links and a how-to popup. It has no offline catalogue or offline cart.',
			status: 'scaffolded',
			runtime: 'Web app manifest and a service worker without fetch handling',
			data: 'A manifest per language built from the Brand Kit; the service worker has no fetch handler, so it caches nothing.',
			sources: [
				'apps/storefront/src/service-worker/sw.ts',
				'apps/storefront/src/app/core/pwa',
				'docs/engineering-live-context/owner-decisions-log.mdx',
			],
		},
		{
			name: 'Search, wishlist and compare',
			summary: 'The menu-bar search with suggestions, the Search page, saved hearts and the compare page.',
			status: 'scaffolded',
			runtime: 'Header search widget, wishlist store and compare page',
			data: 'GET /catalog/search and /catalog/search/trending; /storefront/wishlist for signed-in shoppers, the st_wishlist session cookie for guests.',
			sources: [
				'apps/storefront/src/app/layout/header/widgets/search',
				'apps/storefront/src/app/core/state/wishlist',
				'apps/storefront/src/app/data-access/services/wishlist.service.ts',
			],
		},
		{
			name: 'Blog, events and Contact Us',
			summary:
				'The blog, launch and sale countdowns with the event popup, and Contact Us with store cards and a message form.',
			status: 'scaffolded',
			runtime: 'Blog pages, event components and the Contact Us page',
			data: 'GET /catalog/blog/*, /catalog/events and /catalog/store-locations; POST /storefront/contact-messages.',
			sources: [
				'apps/storefront/src/app/data-access/services/blog.service.ts',
				'apps/storefront/src/app/core/events',
				'apps/storefront/src/app/data-access/services/store-location.service.ts',
				'apps/storefront/src/app/data-access/services/contact-message.service.ts',
			],
		},
	],
	admin: [
		{
			name: 'Application shell and lazy routing',
			summary:
				'The authenticated content shell, full-page shell, permission-filtered sidebar, quick add button, fallbacks and about fifty lazy feature families.',
			status: 'implemented',
			runtime: 'Angular Router and standalone lazy components',
			data: 'Route configuration and menu state are client-owned. Menu badges for product approvals and refunds read a JSON file; the Stock and Inbox badges read the API.',
			sources: [
				'apps/admin/src/app/app.routes.ts',
				'apps/admin/src/app/routes',
				'apps/admin/src/app/layout',
				'apps/admin/src/app/shared/data/menu.ts',
			],
			caution:
				'The permission guard checks every page under the content shell against the permission its route names; a page opened without it shows No access. The API enforces access on every request.',
		},
		{
			name: 'Dashboard and reporting widgets',
			summary:
				'Revenue, orders, customers, top products, stock, reviews, stores and blog widgets, each shown by its own permission.',
			status: 'implemented',
			runtime: 'Dashboard feature and ApexCharts',
			data: "API routes under /admin/dashboard, plus the stores and blog APIs. The chart's commission line reads a JSON file.",
			sources: [
				'apps/admin/src/app/features/dashboard',
				'apps/admin/src/app/data-access/queries/dashboard.queries.ts',
			],
		},
		{
			name: 'Business Insights',
			summary:
				'Overview, deep-dive, boards and reports tabs, a chart builder, saved boards and notes, with every chart filtered by one bar.',
			status: 'implemented',
			runtime: 'Insights feature, Apache ECharts and TanStack Query',
			data: 'API routes under /admin/insights. The dates, compare choice, filters and exclusions live in InsightsState and in the page address.',
			sources: [
				'apps/admin/src/app/features/insights',
				'apps/admin/src/app/core/insights',
				'apps/admin/src/app/shared/ui/ins-chart',
			],
		},
		{
			name: 'Worklist',
			summary:
				'One list of everything waiting on the signed-in person: approvals, reviews, documents and releases.',
			status: 'implemented',
			runtime: 'Worklist page and its gateway',
			data: 'API routes under /admin/worklist.',
			sources: ['apps/admin/src/app/features/worklist', 'apps/admin/src/app/core/worklist'],
		},
		{
			name: 'Catalogue administration',
			summary:
				'Product, bundle, category, attribute, tag, add-on template, redirect and question screens, with bulk actions and drafts.',
			status: 'implemented',
			runtime: 'Lazy feature routes and reactive forms',
			data: 'Products (with Go Live, bulk actions, drafts, bundles and Save and next), categories, attributes with swatch pictures, redirects and add-on templates use the API. Product tags read a JSON file.',
			sources: [
				'apps/admin/src/app/features/product',
				'apps/admin/src/app/features/category',
				'apps/admin/src/app/features/attribute',
				'apps/admin/src/app/data-access/queries',
			],
		},
		{
			name: 'Media and banners',
			summary:
				'The media library file manager, image profiles, home banners, review moderation and the YouTube field.',
			status: 'implemented',
			runtime: 'Media gateway, direct uploads and the media worker',
			data: 'API routes under /admin/media, plus direct uploads to Spaces.',
			sources: [
				'apps/admin/src/app/core/media-library',
				'apps/admin/src/app/features/media',
				'apps/admin/src/app/features/home-banners',
			],
		},
		{
			name: 'Customers, businesses and zones',
			summary:
				'Customer list, create, edit, soft delete, recycle bin and restore, business accounts and price zones.',
			status: 'implemented',
			runtime: 'Customer gateway and reactive forms',
			data: 'API routes under /admin/customers, businesses and price zones. The customer ledger screen reads a JSON file.',
			sources: [
				'apps/admin/src/app/core/admin-customers',
				'apps/admin/src/app/core/business',
				'apps/admin/src/app/core/zones',
				'apps/admin/src/app/features/customer',
			],
		},
		{
			name: 'Order operations',
			summary:
				'Order list and page, counter sale, create order, packing, payments and refunds, shipping documents and the order routing settings.',
			status: 'implemented',
			runtime: 'Order feature family and orders gateway',
			data: 'API routes under /admin/orders. Order statuses and the checkout demo cart read JSON files.',
			sources: [
				'apps/admin/src/app/features/order',
				'apps/admin/src/app/core/orders',
				'apps/admin/src/app/features/order-status',
				'apps/admin/src/app/features/refund',
			],
			caution: 'The Refunds list reads a JSON file.',
		},
		{
			name: 'Shipping, taxes and coupons',
			summary:
				'Shipping rule sets and builder, where rules apply, couriers, orders sent abroad, tax rates, currencies and exchange rates, and coupons.',
			status: 'implemented',
			runtime: 'Lazy feature routes and gateways',
			data: 'Shipping, currencies and coupons use the API. The tax list reads a JSON file.',
			sources: [
				'apps/admin/src/app/features/shipping',
				'apps/admin/src/app/core/shipping',
				'apps/admin/src/app/features/currency',
				'apps/admin/src/app/features/coupon',
				'apps/admin/src/app/features/tax',
			],
		},
		{
			name: 'Purchasing and stock',
			summary:
				'Suppliers, purchase orders, purchase entries, purchase returns, expense bills, opening stock, held stock, approvals, counts, reports and transfers between locations.',
			status: 'implemented',
			runtime: 'Purchasing and stock feature families and gateways',
			data: 'API routes under /admin/suppliers, /admin/purchase-orders, /admin/purchases, /admin/purchase-returns, /admin/stock and /admin/transfers. Stock moves only through documents.',
			sources: [
				'apps/admin/src/app/features/purchasing',
				'apps/admin/src/app/features/stock',
				'apps/admin/src/app/features/transfers',
				'apps/admin/src/app/core/purchasing',
				'apps/admin/src/app/core/transfers',
			],
		},
		{
			name: 'Accounts and e-documents',
			summary:
				'Day book, vouchers, ledgers, banks, settlements, GST returns and GSTR-2B, TDS, assets, periods, import and export, e-invoices and e-way bills.',
			status: 'implemented',
			runtime: 'Accounts feature family and gateways',
			data: 'API routes under /admin/accounts and the e-document routes.',
			sources: [
				'apps/admin/src/app/features/accounts',
				'apps/admin/src/app/core/accounts',
				'apps/admin/src/app/core/edocs',
			],
		},
		{
			name: 'Cash and counter',
			summary:
				'Daily cash sheets, petty expenses, expense claims, differences, counter exchange and counter summary.',
			status: 'implemented',
			runtime: 'Cash feature family and gateways',
			data: 'API routes under /admin/cash and the counter routes.',
			sources: [
				'apps/admin/src/app/features/cash',
				'apps/admin/src/app/core/cash',
				'apps/admin/src/app/core/counter',
			],
		},
		{
			name: 'Payroll',
			summary:
				'Employees, salary structures, attendance and leave, payroll runs and payslips, increments, advances and statutory returns.',
			status: 'implemented',
			runtime: 'Payroll feature family and accounts gateways',
			data: 'API routes under /admin/payroll and /admin/attendance.',
			sources: ['apps/admin/src/app/features/payroll', 'apps/admin/src/app/core/accounts'],
		},
		{
			name: 'Operators, roles and sign-in',
			summary: 'Password and PIN sign-in, recovery, invites, idle lock, roles, operators and Account Security.',
			status: 'implemented',
			runtime: 'Cookie auth gateway, guarded shells and routed forms',
			data: 'API routes under /auth/admin, /admin/users, /admin/roles and /admin/permissions.',
			sources: [
				'apps/admin/src/app/core/state/auth.store.ts',
				'apps/admin/src/app/core/admin-users',
				'apps/admin/src/app/core/admin-roles',
				'apps/admin/src/app/features/auth',
				'apps/admin/src/app/features/user',
				'apps/admin/src/app/features/role',
			],
		},
		{
			name: 'Content and engagement',
			summary:
				'Blog, launch and sale events, legal pages, Page Builder, FAQ, questions, reviews, points and notifications.',
			status: 'implemented',
			runtime: 'Lazy feature families',
			data: 'Blog, events, legal pages, Page Builder, FAQ, questions and notification settings use the API. Theme options and the points history read JSON files.',
			sources: [
				'apps/admin/src/app/features/blog',
				'apps/admin/src/app/features/event',
				'apps/admin/src/app/features/page',
				'apps/admin/src/app/features/page-builder',
				'apps/admin/src/app/features/faq',
				'apps/admin/src/app/features/questions-answers',
				'apps/admin/src/app/features/notification',
			],
		},
		{
			name: 'Settings, locations, documents and mail',
			summary:
				'Brand Kit, Stores, Languages, Locations, Company, Payment methods, Document formats, Mailboxes with the inbox, search words and Storefront settings.',
			status: 'implemented',
			runtime: 'Settings tabs, gateways and the mailbox gateway',
			data: 'API routes under /admin/settings, /admin/locations, /admin/languages, /admin/document-formats, /admin/mailboxes, /admin/inbox, /admin/search-terms and /admin/storefront-settings. General settings read a JSON file.',
			sources: [
				'apps/admin/src/app/features/setting',
				'apps/admin/src/app/core/locations',
				'apps/admin/src/app/core/stores',
				'apps/admin/src/app/core/mailboxes',
				'apps/admin/src/app/features/search-term',
				'apps/admin/src/app/features/storefront-setting',
			],
		},
		{
			name: 'JSON-backed screens',
			summary: 'Screens that read static files from public/assets/data.',
			status: 'scaffolded',
			runtime: 'Services under data-access/services',
			data: 'Refunds, taxes, order statuses, theme options, the points history, product tags, countries and states, the customer ledger and general settings read JSON files.',
			sources: ['apps/admin/src/app/data-access/services', 'apps/admin/public/assets/data'],
			caution: 'Actions on these screens that have no endpoint do nothing on the server.',
		},
	],
};

const labels: Record<LifecycleStatus | 'all', string> = {
	all: 'All',
	implemented: 'Implemented',
	scaffolded: 'Scaffolded',
	planned: 'Planned',
	deferred: 'Deferred',
	deprecated: 'Deprecated',
};

export function ApplicationAtlas({ application }: { application: Application }): React.ReactNode {
	const [status, setStatus] = useState<LifecycleStatus | 'all'>('all');
	const [query, setQuery] = useState('');
	const items = atlases[application];
	const availableStatuses = statusOrder.filter((candidate) => items.some((item) => item.status === candidate));

	const visibleItems = useMemo(() => {
		const normalizedQuery = query.trim().toLocaleLowerCase('en');
		return items.filter((item) => {
			const matchesStatus = status === 'all' || item.status === status;
			const searchable = `${item.name} ${item.summary} ${item.runtime} ${item.data}`.toLocaleLowerCase('en');
			return matchesStatus && (!normalizedQuery || searchable.includes(normalizedQuery));
		});
	}, [items, query, status]);

	return (
		<section
			className={styles.atlas}
			aria-label={`${application} implementation atlas`}
		>
			<div className={styles.summaryGrid}>
				<div>
					<span className={styles.eyebrow}>Application atlas</span>
					<strong>{items.length} capability areas</strong>
				</div>
				{availableStatuses.map((candidate) => (
					<div key={candidate}>
						<span className={styles.eyebrow}>{labels[candidate]}</span>
						<strong>{items.filter((item) => item.status === candidate).length}</strong>
					</div>
				))}
			</div>

			<div className={styles.controls}>
				<div
					className={styles.filterGroup}
					aria-label="Filter by implementation status"
				>
					{(['all', ...availableStatuses] as const).map((candidate) => (
						<button
							key={candidate}
							type="button"
							className={status === candidate ? styles.activeFilter : styles.filter}
							aria-pressed={status === candidate}
							onClick={() => setStatus(candidate)}
						>
							{labels[candidate]}
						</button>
					))}
				</div>
				<label className={styles.searchLabel}>
					<span>Search the atlas</span>
					<input
						type="search"
						value={query}
						onChange={(event) => setQuery(event.currentTarget.value)}
						placeholder="Try routing, cart, forms…"
					/>
				</label>
			</div>

			<p
				className={styles.resultCount}
				aria-live="polite"
			>
				Showing {visibleItems.length} of {items.length} capability areas
			</p>

			<div className={styles.cards}>
				{visibleItems.map((item) => (
					<article
						className={styles.card}
						key={item.name}
					>
						<div className={styles.cardHeader}>
							<h3>{item.name}</h3>
							<span className={styles[item.status]}>{labels[item.status]}</span>
						</div>
						<p>{item.summary}</p>
						<dl>
							<div>
								<dt>Runtime</dt>
								<dd>{item.runtime}</dd>
							</div>
							<div>
								<dt>Data source</dt>
								<dd>{item.data}</dd>
							</div>
						</dl>
						{item.caution ? <div className={styles.caution}>{item.caution}</div> : null}
						<details>
							<summary>Source files</summary>
							<ul>
								{item.sources.map((source) => (
									<li key={source}>
										<code>{source}</code>
									</li>
								))}
							</ul>
						</details>
					</article>
				))}
			</div>
		</section>
	);
}

type Decision = {
	label: string;
	tool: string;
	why: string;
	examples: string;
	avoid: string;
};

const decisions: Decision[] = [
	{
		label: 'Server-owned data',
		tool: 'TanStack Angular Query',
		why: 'The server owns freshness, caching, retries, and invalidation.',
		examples: 'Product lists, order detail, countries, dashboard statistics.',
		avoid: 'Do not copy remote collections into a long-lived UI store without a specific offline or mutation requirement.',
	},
	{
		label: 'Local feature or shell state',
		tool: 'NgRx SignalStore or a local signal',
		why: 'The browser owns compact state that is read reactively by a feature or shell.',
		examples: 'Session, active menu state, loader state, UI settings.',
		avoid: 'Do not introduce effects and reducers for a value that never leaves one component.',
	},
	{
		label: 'Heavily mutated client workflow',
		tool: 'Classic NgRx store + effects',
		why: 'The workflow benefits from explicit events, selectors, optimistic transitions, and persistence boundaries.',
		examples: 'Storefront cart, wishlist, and compare state.',
		avoid: 'Do not use it as the default for read-only server collections.',
	},
];

export function FrontendDecisionLab(): React.ReactNode {
	const [active, setActive] = useState(0);
	const decisionButtons = useRef<Array<HTMLButtonElement | null>>([]);
	const decision = decisions[active];
	const selectDecision = (index: number) => {
		setActive(index);
		decisionButtons.current[index]?.focus();
	};
	const handleDecisionKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
		let nextIndex: number | undefined;
		if (event.key === 'ArrowRight') nextIndex = (index + 1) % decisions.length;
		if (event.key === 'ArrowLeft') nextIndex = (index - 1 + decisions.length) % decisions.length;
		if (event.key === 'Home') nextIndex = 0;
		if (event.key === 'End') nextIndex = decisions.length - 1;
		if (nextIndex === undefined) return;
		event.preventDefault();
		selectDecision(nextIndex);
	};

	return (
		<section
			className={styles.decisionLab}
			aria-label="Frontend state ownership decision guide"
		>
			<div
				className={styles.decisionTabs}
				role="tablist"
				aria-label="Choose a state shape"
			>
				{decisions.map((candidate, index) => (
					<button
						key={candidate.label}
						ref={(element) => {
							decisionButtons.current[index] = element;
						}}
						type="button"
						role="tab"
						id={`state-decision-tab-${index}`}
						aria-controls="state-decision-panel"
						aria-selected={active === index}
						tabIndex={active === index ? 0 : -1}
						className={active === index ? styles.activeDecision : styles.decision}
						onClick={() => setActive(index)}
						onKeyDown={(event) => handleDecisionKeyDown(event, index)}
					>
						{candidate.label}
					</button>
				))}
			</div>
			<div
				className={styles.decisionPanel}
				role="tabpanel"
				id="state-decision-panel"
				aria-labelledby={`state-decision-tab-${active}`}
			>
				<span className={styles.eyebrow}>Recommended owner</span>
				<h3>{decision.tool}</h3>
				<p>{decision.why}</p>
				<div className={styles.decisionGrid}>
					<div>
						<strong>Examples</strong>
						<p>{decision.examples}</p>
					</div>
					<div>
						<strong>Avoid</strong>
						<p>{decision.avoid}</p>
					</div>
				</div>
			</div>
		</section>
	);
}
