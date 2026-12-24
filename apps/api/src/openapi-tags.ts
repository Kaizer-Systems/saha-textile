/**
 * The API's tag vocabulary — one declaration, used by every controller and by the document
 * builder that describes them.
 *
 * Tags were free-form strings scattered across eleven controllers, which is fine until one is
 * spelled `catalogue`, or a new controller invents `authentication` alongside `auth`. A
 * generated client turns tags into namespaces, so a typo there is a renamed namespace for
 * every consumer. `scripts/check-openapi.mjs` rejects any tag outside this object.
 *
 * Each tag names one AREA of the business (portal brief A4, 2 Dec 2026): until then most admin
 * controllers said `orders` or `stock` whatever they served, so Insights, payroll and the books
 * sat under Orders in the reference. The values are frozen vocabulary, not labels: renaming one
 * is a breaking change for generated clients and goes with a document version bump (0.2.0 was
 * the area split).
 */
export const API_TAGS = {
	// Shop
	auth: 'auth',
	storefrontAccount: 'storefront-account',
	cart: 'cart',
	checkout: 'checkout',
	wishlist: 'wishlist',
	reviews: 'reviews',
	blog: 'blog',
	events: 'events',
	stores: 'stores',
	privacy: 'privacy',
	// Orders and payments
	orders: 'orders',
	payments: 'payments',
	shipping: 'shipping',
	customers: 'customers',
	promotions: 'promotions',
	currency: 'currency',
	// Catalogue
	catalog: 'catalog',
	media: 'media',
	stock: 'stock',
	purchases: 'purchases',
	// Accounts
	accounts: 'accounts',
	gst: 'gst',
	payroll: 'payroll',
	// Insights
	insights: 'insights',
	// Settings
	settings: 'settings',
	staff: 'staff',
	languages: 'languages',
	mailboxes: 'mailboxes',
	// Health and operations
	health: 'health',
	operations: 'operations',
} as const;

export type ApiTag = (typeof API_TAGS)[keyof typeof API_TAGS];

/** One tag as the document declares it: its name, the title a reader sees, and what it holds. */
export interface ApiTagDescription {
	name: ApiTag;
	/** `x-displayName`: the heading the reference shows instead of the raw name. */
	displayName: string;
	description: string;
}

/**
 * Declared order, title and description for each tag. Ordering is part of the contract too: a
 * document that lists its tags in whatever order the controllers happened to register makes
 * every regeneration a noisy diff, which is how real changes get missed in review. The order is
 * the order of {@link API_TAG_GROUPS}.
 */
export const API_TAG_DESCRIPTIONS: ReadonlyArray<ApiTagDescription> = [
	{
		name: API_TAGS.auth,
		displayName: 'Sign-in',
		description:
			'Session lifecycle for both audiences: sign-in, CSRF tokens, refresh, recovery and sign-out. Sessions are httpOnly cookies set by the API; no token is ever returned in a response body.',
	},
	{
		name: API_TAGS.storefrontAccount,
		displayName: 'Customer account',
		description:
			"A customer's own account data. Every route is scoped to the session principal — these carry no customer id, so one shopper cannot address another's account.",
	},
	{
		name: API_TAGS.cart,
		displayName: 'Cart',
		description: 'Cart lifecycle. Ownership is proven by session or hashed guest token.',
	},
	{
		name: API_TAGS.checkout,
		displayName: 'Checkout',
		description: "The shop's checkout and pay page, and the country, State and PIN data every address form reads.",
	},
	{
		name: API_TAGS.wishlist,
		displayName: 'Wishlist',
		description:
			"A signed-in customer's saved products. The customer comes from the session; a guest's list stays in a session cookie and merges in on sign-in.",
	},
	{
		name: API_TAGS.reviews,
		displayName: 'Reviews',
		description: 'Verified-buyer reviews with photos, and their moderation. Photos stay private until approved.',
	},
	{
		name: API_TAGS.blog,
		displayName: 'Blog and pages',
		description:
			"Blog posts, categories and tags, and the shop's own pages. The shop reads live posts in one language; the admin writes every language and goes live only when all are complete.",
	},
	{
		name: API_TAGS.events,
		displayName: 'Events',
		description:
			'Launch and sale events. The shop reads published events with the server clock for its countdowns; the admin prepares, reviews, publishes and cancels them. Sale prices are laid over shop reads while a sale runs.',
	},
	{
		name: API_TAGS.stores,
		displayName: 'Stores',
		description:
			"The shop's physical stores. Contact Us reads active stores in one language; the super admin writes every language under Settings › Stores.",
	},
	{ name: API_TAGS.privacy, displayName: 'Privacy', description: 'Consent, data export and erasure requests.' },
	{
		name: API_TAGS.orders,
		displayName: 'Orders',
		description:
			'Orders from the shop and the admin: placing, reading, editing, dispatch, documents, returns, delivery bills and counter sales. Shop routes are scoped to the caller.',
	},
	{
		name: API_TAGS.payments,
		displayName: 'Payments',
		description:
			'Payment returns from the gateways, payment methods, refunds and payment disputes. Card data never reaches this API.',
	},
	{
		name: API_TAGS.shipping,
		displayName: 'Shipping',
		description:
			'Shipping rule sets built in the admin rule builder, their versions and saved test carts, Try it on real products, where rule sets apply (site-wide per zone, category and product exceptions), the zones and the zone settings. Admin only; every write names its revision and is audited.',
	},
	{
		name: API_TAGS.customers,
		displayName: 'Customers',
		description: 'Customers and businesses in the admin: their details, address books and wallets.',
	},
	{
		name: API_TAGS.promotions,
		displayName: 'Promotions and coupons',
		description: 'Active promotions, coupon validation, and coupons in the admin.',
	},
	{
		name: API_TAGS.currency,
		displayName: 'Currency and rates',
		description:
			'Supported currencies and conversion, the daily exchange rates, and which gateway takes which currency.',
	},
	{
		name: API_TAGS.catalog,
		displayName: 'Catalogue',
		description:
			'Products, categories, bundles, questions and search, for the shop and the admin. The shop sees only live products.',
	},
	{
		name: API_TAGS.media,
		displayName: 'Media and Page Builder',
		description:
			'Media library, presigned uploads, size roles, banners, the YouTube rail and the Page Builder. Clients receive resolved image URLs and never compose one.',
	},
	{
		name: API_TAGS.stock,
		displayName: 'Stock',
		description:
			'Stock on hand, held and free to sell; history, cost layers (FIFO), adjustments with approval, holds, counts, opening stock, locations, transfers, reorder list and reports. Cost and value fields are left out for anyone without stock.cost.',
	},
	{
		name: API_TAGS.purchases,
		displayName: 'Purchases',
		description:
			'Suppliers, purchase orders, purchase entries (supplier bills taken into stock), payments and purchase returns with debit notes. Admin only; every write is audited as a sentence.',
	},
	{
		name: API_TAGS.accounts,
		displayName: 'Accounts',
		description:
			'The books: ledgers and vouchers, banks and cash, invoices, bills and credit notes, fixed assets, TDS, reports, templates, imports and the year close.',
	},
	{
		name: API_TAGS.gst,
		displayName: 'GST and e-documents',
		description: 'GST returns, 2B matching, the annual return, set-off, and e-invoices and e-way bills.',
	},
	{
		name: API_TAGS.payroll,
		displayName: 'Payroll',
		description: "Employees' pay, attendance, leave, payslips, salary revisions, increments and Form 16.",
	},
	{
		name: API_TAGS.insights,
		displayName: 'Insights',
		description: 'Business Insights (figures, charts, boards and notes) and the admin home dashboard.',
	},
	{
		name: API_TAGS.settings,
		displayName: 'Settings',
		description:
			'Company details, order settings, inventory and shop details, order routing, document formats, shop settings and communications.',
	},
	{
		name: API_TAGS.staff,
		displayName: 'Staff and access',
		description:
			'Staff accounts, roles and permissions, the audit trail, notifications, the worklist and file exports.',
	},
	{
		name: API_TAGS.languages,
		displayName: 'Languages',
		description:
			'The active languages, English first: the one list the admin and the shop both read, and the admin that adds them.',
	},
	{
		name: API_TAGS.mailboxes,
		displayName: 'Inbox and mailboxes',
		description:
			'Gmail mailboxes in the admin and the Contact Us form. The super admin connects mailboxes and decides who may read or send; the Inbox reads mail live from Gmail; Contact Us messages are stored, then placed in the chosen mailbox.',
	},
	{
		name: API_TAGS.health,
		displayName: 'Health',
		description: 'Liveness and readiness probes. No authentication, no side effects.',
	},
	{
		name: API_TAGS.operations,
		displayName: 'Operations',
		description:
			"The Release Console's operations address, which takes its own key instead of a session and answers 404 when that key is not set: counts it reads, and the background-jobs-paused notice it sets during a Redis move; the address the message provider posts delivery reports to, behind a key of its own in the same way; and, on the API sandbox only, the sandbox's own routes.",
	},
];

/**
 * The areas the reference groups its tags under (`x-tagGroups`), in the order a reader looks for
 * them (portal brief A4): the shop first, health and operations last.
 */
export const API_TAG_GROUPS: ReadonlyArray<{ name: string; tags: readonly ApiTag[] }> = [
	{
		name: 'Shop',
		tags: [
			API_TAGS.auth,
			API_TAGS.storefrontAccount,
			API_TAGS.cart,
			API_TAGS.checkout,
			API_TAGS.wishlist,
			API_TAGS.reviews,
			API_TAGS.blog,
			API_TAGS.events,
			API_TAGS.stores,
			API_TAGS.privacy,
		],
	},
	{
		name: 'Orders and payments',
		tags: [
			API_TAGS.orders,
			API_TAGS.payments,
			API_TAGS.shipping,
			API_TAGS.customers,
			API_TAGS.promotions,
			API_TAGS.currency,
		],
	},
	{ name: 'Catalogue', tags: [API_TAGS.catalog, API_TAGS.media, API_TAGS.stock, API_TAGS.purchases] },
	{ name: 'Accounts', tags: [API_TAGS.accounts, API_TAGS.gst, API_TAGS.payroll] },
	{ name: 'Insights', tags: [API_TAGS.insights] },
	{ name: 'Settings', tags: [API_TAGS.settings, API_TAGS.staff, API_TAGS.languages, API_TAGS.mailboxes] },
	{ name: 'Health and operations', tags: [API_TAGS.health, API_TAGS.operations] },
];
