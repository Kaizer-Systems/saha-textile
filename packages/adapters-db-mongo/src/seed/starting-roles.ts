import { PERMISSION_CODES, PERMISSIONS_NOT_IN_USE, type AdminRole, type PermissionCode } from '@saha-textile/contracts';

/**
 * The starting roles (Users and Roles brief, approved 22 Dec 2026, with the changes of the review of 23 Dec 2026:
 * Accountant and Auditor apart, Godown and Purchases apart, the Accountant without the month lock and without the two
 * approvals). They are ordinary roles the owner may rename, change or delete: migration 0043 inserts each by its key
 * only when no role has that key, and nothing ever refreshes one. The two system roles (Administrator and Staff) are
 * `system-roles.ts`.
 *
 * Every list holds only permissions in use. A code written here that leaves the registry fails to compile.
 */
export interface StartingRole {
	key: string;
	label: string;
	description: string;
	baseRole: AdminRole;
	permissions: readonly PermissionCode[];
}

const inUse = (code: PermissionCode): boolean => !PERMISSIONS_NOT_IN_USE.includes(code);

/** `accounts.` matches every code of that resource; a whole code matches itself. */
const matches = (code: string, patterns: readonly string[]): boolean =>
	patterns.some((pattern) => (pattern.endsWith('.') ? code.startsWith(pattern) : code === pattern));

/**
 * What stays with the owner or the accounts people: the books and payroll, staff access, company settings, the admin's
 * own setup, and the steps earlier decisions keep with the owner (who changes what shoppers see, credit over the
 * limit, set-offs, promotional cards, voiding a posted purchase, deleting a customer, who sets where people work).
 */
const NOT_FOR_STORE_MANAGER: readonly string[] = [
	'accounts.',
	'accounts_template.',
	'gst_return.',
	'payroll.',
	'admin_user.',
	'admin_user_role.',
	'role.',
	'permission.',
	'audit.',
	'company.',
	'setting.edit',
	'edocs.settings',
	'cash.settings',
	'language.',
	'insights.manage',
	'mailbox.manage',
	'shop_details.',
	'stock.cost',
	'page_builder.go_live',
	'event.publish',
	'business.approve',
	'business.settle',
	'gift_card.promo',
	'purchase.void',
	'customer.destroy',
	'location.edit',
];

/** The books and money, everything else to read. No month lock and no approvals: those are given as extras. */
const FOR_ACCOUNTANT: readonly string[] = [
	'accounts.',
	'accounts_template.',
	'payroll.',
	'expense_bill.',
	'attendance.export',
	'attendance.use',
	'expense_claim.create',
	'cash.',
	'edocs.generate',
	'edocs.cancel',
	'insights.index',
	'insights.export',
	'stock.index',
	'stock.cost',
	'stock_report.',
	'purchase.index',
	'purchase.post',
	'purchase.payment',
	'supplier.index',
	'order.index',
	'order.payment',
	'business.index',
	'business.settle',
	'customer.index',
	'dashboard.revenue',
];
const NOT_FOR_ACCOUNTANT: readonly PermissionCode[] = ['accounts.lock', 'payroll.approve'];

export const STARTING_ROLES: readonly StartingRole[] = [
	{
		key: 'store-manager',
		label: 'Store manager',
		description:
			'Runs a shop day to day: orders, stock, purchases, customers and the shop front, at their locations.',
		baseRole: 'admin',
		permissions: PERMISSION_CODES.filter((code) => inUse(code) && !matches(code, NOT_FOR_STORE_MANAGER)),
	},
	{
		key: 'accountant',
		label: 'Accountant',
		description:
			'The books, GST, cash, payroll and money reports; orders, stock and purchases to read. Closing months and approving payroll or GST returns are given separately.',
		baseRole: 'admin',
		permissions: PERMISSION_CODES.filter(
			(code) => inUse(code) && matches(code, FOR_ACCOUNTANT) && !NOT_FOR_ACCOUNTANT.includes(code),
		),
	},
	{
		key: 'auditor',
		label: 'Auditor',
		description:
			'Reads the books, payroll, cash, stock, purchases, orders and the audit trail, and changes nothing. For an outside CA; set their locations to "looks at every location".',
		baseRole: 'staff',
		permissions: [
			'accounts.index',
			'attendance.export',
			'audit.index',
			'business.index',
			'cash.index',
			'customer.index',
			'dashboard.orders',
			'dashboard.revenue',
			'insights.index',
			'order.index',
			'payroll.index',
			'purchase_order.index',
			'purchase_return.index',
			'purchase.index',
			'setting.index',
			'stock_report.index',
			'stock.cost',
			'stock.index',
			'supplier.index',
			'transfer.index',
		],
	},
	{
		key: 'counter-staff',
		label: 'Counter staff',
		description: 'Sells at the counter and takes orders: customers, payments and their own cash sheet.',
		baseRole: 'staff',
		permissions: [
			'attendance.use',
			'cash.count',
			'cash.index',
			'customer.create',
			'customer.index',
			'customer.update',
			'dashboard.orders',
			'expense_claim.create',
			'order.address',
			'order.check',
			'order.create',
			'order.edit',
			'order.index',
			'order.open',
			'order.payment',
			'order.return',
			'order.send',
			'order.update',
			'product.index',
			'stock.index',
			'transfer.create',
			'transfer.index',
		],
	},
	{
		key: 'godown-packing',
		label: 'Godown and packing',
		description:
			'The godown: checks pieces for orders, makes parcels and e-way bills, checks goods in, counts stock and moves it between locations. No costs. The tax invoice stays with the manager.',
		baseRole: 'staff',
		permissions: [
			'attendance.use',
			'edocs.generate',
			'order.check',
			'order.index',
			'order.ship',
			'product.index',
			'purchase.check',
			'purchase.index',
			'stock_count.count',
			'stock_count.create',
			'stock_count.post',
			'stock_report.index',
			'stock.adjust',
			'stock.hold',
			'stock.index',
			'transfer.create',
			'transfer.index',
			'transfer.manage',
		],
	},
	{
		key: 'purchases',
		label: 'Purchases',
		description:
			'Suppliers, purchase orders, purchase entry drafts and returns to suppliers. No costs, no posting, no payments.',
		baseRole: 'staff',
		permissions: [
			'attendance.use',
			'product.index',
			'purchase_order.cancel',
			'purchase_order.create',
			'purchase_order.index',
			'purchase_order.send',
			'purchase_return.create',
			'purchase_return.index',
			'purchase_return.send',
			'purchase.create',
			'purchase.index',
			'stock_report.index',
			'stock.index',
			'supplier.create',
			'supplier.edit',
			'supplier.index',
		],
	},
	{
		key: 'content-marketing',
		label: 'Content and marketing',
		description:
			'Products, photos, blog and launches; builds shop pages for the owner to put live. Cannot change prices, put products live or change coupons.',
		baseRole: 'staff',
		permissions: [
			'attachment.create',
			'attachment.edit',
			'attachment.index',
			'attendance.use',
			'attribute.edit',
			'attribute.index',
			'blog.create',
			'blog.edit',
			'blog.index',
			'category.create',
			'category.edit',
			'category.index',
			'coupon.index',
			'dashboard.reviews',
			'dashboard.top_products',
			'event.create',
			'event.edit',
			'event.index',
			'faq.edit',
			'faq.index',
			'insights.index',
			'page.edit',
			'page.index',
			'product.create',
			'product.edit',
			'product.index',
			'question_and_answer.edit',
			'question_and_answer.index',
			'review.edit',
			'review.index',
			'search_term.create',
			'search_term.edit',
			'search_term.index',
			'tag.create',
			'tag.edit',
			'tag.index',
			'theme_option.edit',
			'theme_option.index',
		],
	},
	{
		key: 'customer-support',
		label: 'Customer support',
		description:
			'Answers shoppers: orders and notes on them, payment links, customers, reviews, questions and the Inbox. Starts returns; no payments or refunds.',
		baseRole: 'staff',
		permissions: [
			'attendance.use',
			'business.index',
			'cart.index',
			'customer.index',
			'customer.update',
			'mailbox.use',
			'order.address',
			'order.edit',
			'order.index',
			'order.return',
			'order.send',
			'product.index',
			'question_and_answer.edit',
			'question_and_answer.index',
			'review.edit',
			'review.index',
		],
	},
];
