import { PERMISSION_CODES, type AdminRole, type PermissionCode, type SandboxRole } from '@saha-textile/contracts';

/** The Administrator system role's key (seeded by `seed:system-roles`, holds every permission). */
export const ADMINISTRATOR_ROLE_KEY = 'administrator';

/** One demo person the sandbox bar signs in as (sandbox brief S2). */
export interface SandboxPerson {
	email: string;
	name: string;
}

/** A demo staff member: their role, and the coarse tier their account holds. */
export interface SandboxStaff extends SandboxPerson {
	roleKey: string;
	tier: AdminRole;
}

/** What a demo role may do, when the sandbox has to create it (the Administrator role is seeded). */
export interface SandboxRoleDefinition {
	key: string;
	label: string;
	description: string;
	permissions: PermissionCode[];
}

const DOMAIN = 'sandbox.saha-textile.test';

export const SANDBOX_STAFF: Record<'administrator' | 'store-manager' | 'accountant', SandboxStaff> = {
	administrator: {
		email: `administrator@${DOMAIN}`,
		name: 'Demo Administrator',
		roleKey: ADMINISTRATOR_ROLE_KEY,
		tier: 'admin',
	},
	'store-manager': {
		email: `store-manager@${DOMAIN}`,
		name: 'Demo Store manager',
		roleKey: 'store-manager',
		tier: 'admin',
	},
	accountant: { email: `accountant@${DOMAIN}`, name: 'Demo Accountant', roleKey: 'accountant', tier: 'admin' },
};

export const SANDBOX_CUSTOMER: SandboxPerson = { email: `customer@${DOMAIN}`, name: 'Demo Customer' };

/** The roles the bar offers, in its order. */
export const SANDBOX_ROLES: readonly SandboxRole[] = [
	'administrator',
	'store-manager',
	'accountant',
	'customer',
	'signed-out',
];

const has = (code: string, prefixes: readonly string[]) => prefixes.some((prefix) => code.startsWith(prefix));

/** Books, staff access, company settings and the admin's own setup stay with the Administrator. */
const NOT_FOR_STORE_MANAGER = [
	'accounts.',
	// Users and Roles round 2 (approved 22 Dec 2026): payroll, with the commission rules and statements, is the
	// accountant's and the Administrator's.
	'payroll.',
	'accounts_template.',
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
];

/**
 * The books and the figures behind them, read-only elsewhere; attendance read only and exported, for payroll (AC A,
 * owner 5 Dec 2026): never changing days, applying leave or locking the month.
 */
const FOR_ACCOUNTANT = [
	'accounts.',
	'payroll.',
	'attendance.export',
	'accounts_template.',
	'cash.',
	'edocs.',
	'insights.index',
	'insights.export',
	'stock.index',
	'stock.cost',
	'stock_report.',
	'purchase.index',
	'purchase.check',
	'purchase.post',
	'purchase.payment',
	'supplier.index',
	'order.index',
	'refund.index',
	'business.index',
	'business.settle',
	'customer.index',
	'tax.index',
	'dashboard.revenue',
];

/** The two demo roles the sandbox creates when its data has none by these keys. */
export const SANDBOX_ROLE_DEFINITIONS: readonly SandboxRoleDefinition[] = [
	{
		key: 'store-manager',
		label: 'Store manager',
		description: 'Sandbox demo role: runs the shop day to day; no books, no staff access, no company settings.',
		permissions: PERMISSION_CODES.filter((code) => !has(code, NOT_FOR_STORE_MANAGER)),
	},
	{
		key: 'accountant',
		label: 'Accountant',
		description: 'Sandbox demo role: the books, GST and money, with read-only orders, stock and purchases.',
		permissions: PERMISSION_CODES.filter((code) => has(code, FOR_ACCOUNTANT)),
	},
];

/** The next 03:00 in India (UTC+5:30) after `now`: when the demo data is put back (sandbox brief S3). */
export function nextResetAt(now: Date): Date {
	const IST_MS = (5 * 60 + 30) * 60 * 1000;
	const india = new Date(now.getTime() + IST_MS);
	const today = Date.UTC(india.getUTCFullYear(), india.getUTCMonth(), india.getUTCDate(), 3) - IST_MS;
	return new Date(today > now.getTime() ? today : today + 24 * 60 * 60 * 1000);
}
