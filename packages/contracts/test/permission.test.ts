import { describe, expect, it } from 'vitest';

import {
	AdminInviteRequest,
	PERMISSION_CODES,
	PermissionAction,
	PermissionCode,
	PermissionGrant,
	PermissionResource,
	SERVER_ONLY_PERMISSION_CODES,
	describePermissions,
	parsePermission,
} from '../src/index';

describe('permission registry', () => {
	it('is a closed set — an unknown code is rejected, not stored', () => {
		expect(PermissionCode.safeParse('product.index').success).toBe(true);
		expect(PermissionCode.safeParse('prodcut.index').success).toBe(false);
		expect(PermissionCode.safeParse('product.explode').success).toBe(false);
		expect(PermissionCode.safeParse('').success).toBe(false);
	});

	// The count is asserted so that adding a code is a deliberate act with a visible diff rather
	// than something that happens by accident alongside other work. 33 → 34 on 2026-08-11 with
	// `audit.index`; 34 → 35 on 2026-08-12 with `order.update`; 35 → 36 on 2026-08-12 with
	// `cart.index` (`DEC-ACCOUNT-SEPARATION` D4 support-read); 36 → 40 on 2026-08-13 with
	// `customer.{index,create,update,destroy}` (Admin Customer CRM); 40 → 103 on 2026-08-14
	// absorbing kept UI gates + former mock ACL names for AuthStore render parity; 103 → 89 on
	// 2026-08-15, retiring 14 codes nothing in any app referenced — marketplace vocabulary
	// (`vendor_wallet.*`, `commission_history.index`, `withdraw_request.{create,index}`,
	// `wallet.*`) that a single-vendor business cannot use, duplicates of live codes
	// (`role.edit`, `theme.{edit,index}`), and the ambiguous `user.{edit,destroy}`. 91 → 92 on
	// 2026-11-03 with `customer.restore` (`DEC-CUSTOMER-SOFT-DELETE-OPS` recycle bin).
	// 94 → 98 on 2026-11-08 with `search_term.{create,destroy,edit,index}` (admin Search words).
	it('exposes every code with a stable order', () => {
		// 98 → 104 on 2026-11-09 with `event.{cancel,create,destroy,edit,index,publish}` (launch and sale events).
		// 104 → 106 on 2026-11-09 with `mailbox.{manage,use}` (Gmail mailboxes in the admin).
		// 106 → 107 on 2026-11-15 with `language.manage` (Settings › Languages).
		// 107 → 136 on 2026-11-17 with the seven purchases and stock groups the owner accepted in
		// the purchases and stock brief (X01): supplier, purchase_order, purchase, purchase_return,
		// stock, stock_count, stock_report.
		// 136 → 137 on 2026-11-17 with `page_builder.go_live` (Page Builder Q10 A, accepted with the brief).
		// 140 → 156 on 2026-11-20 with the orders brief's permissions table (approved 2026-11-20), as
		// resource.action pairs: business.{approve,assign,create,credit,edit,hold,index,settle},
		// order.{address,open,payment,send} and price_zone.{create,destroy,edit,index} (DEC-B2B-ZONES).
		// 156 → 157 on 2026-11-23 with `company.edit` (accounts brief: Settings › Company, Registrations, Features).
		// 157 → 160 on 2026-11-23 with `edocs.generate`, `edocs.cancel`, `edocs.settings` (accounts brief addendum 2).
		// 160 → 161 on 2026-11-23 with `location.edit` (accounts brief K, L).
		// 161 → 165 on 2026-11-23 with `accounts.index/post/edit/lock` (accounts brief Q, T).
		// 165 → 166 on 2026-11-24 with `accounts_template.edit` (accounts templates AT-D4).
		// 166 → 171 on 2026-11-24 with `cash.{count,index,manage,settings}` and `expense_claim.create` (accounts brief O);
		// 171 → 174 with `transfer.{create,index,manage}` (accounts brief N).
		// 178 → 182 on 2026-11-29 with `insights.{create,export,index,manage}` (Business Insights brief).
		// 182 → 183 on 2026-12-05 with `attendance.export` (AC A: attendance read only and exported, for payroll).
		// 183 → 184 on 2026-12-07 with `gift_card.promo` (gift cards decision 5: Issue promotional gift cards).
		// 184 → 187 on 2026-12-23 with `payroll.{edit,index,post}` (Users and Roles round 2, added by the commission build).
		// 187 → 199 on 2026-12-23 with the other ten codes of Users and Roles round 2 (`order.{check,invoice,ship,cancel,
		// return,adjust}`, `product.{price,publish}`, `expense_bill.create`, `attachment.share`) and the two the owner
		// approved the same day: `payroll.approve` (Approve payroll) and `gst_return.approve` (Approve GST returns).
		expect(PERMISSION_CODES).toHaveLength(199);
		expect([...PERMISSION_CODES]).toEqual([...PERMISSION_CODES].sort((a, b) => a.localeCompare(b)));
	});

	it('has no duplicate codes', () => {
		expect(new Set(PERMISSION_CODES).size).toBe(PERMISSION_CODES.length);
	});

	describe('server-only codes', () => {
		const entries = Object.entries(SERVER_ONLY_PERMISSION_CODES);

		it('names only real codes', () => {
			for (const [code] of entries) {
				expect(PermissionCode.safeParse(code).success).toBe(true);
			}
		});

		/**
		 * The escape hatch has to justify itself, or it becomes a parking space for codes
		 * nobody intends to build a screen for.
		 */
		it('carries a substantive reason for each', () => {
			expect(entries.length).toBeGreaterThan(0);
			for (const [code, reason] of entries) {
				expect(reason, code).toBeTruthy();
				expect(reason!.length, code).toBeGreaterThan(20);
			}
		});
	});

	it('splits every code into declared halves', () => {
		for (const code of PERMISSION_CODES) {
			const { resource, action } = parsePermission(code);
			expect(PermissionResource.safeParse(resource).success).toBe(true);
			expect(PermissionAction.safeParse(action).success).toBe(true);
			expect(`${resource}.${action}`).toBe(code);
		}
	});

	describe('grants', () => {
		it('normalizes duplicates away and sorts, so equal grants are byte-identical', () => {
			const a = PermissionGrant.parse(['admin_user.index', 'product.index', 'admin_user.index']);
			const b = PermissionGrant.parse(['admin_user.index', 'product.index']);

			expect(a).toEqual(['admin_user.index', 'product.index']);
			expect(JSON.stringify(a)).toBe(JSON.stringify(b));
		});

		it('rejects the whole grant when any single code is unknown', () => {
			// Partial acceptance would be the dangerous outcome: the caller believes they
			// granted three permissions and the account silently holds two.
			expect(PermissionGrant.safeParse(['admin_user.index', 'not_a_real.permission']).success).toBe(false);
		});

		it('accepts an empty grant', () => {
			expect(PermissionGrant.parse([])).toEqual([]);
		});
	});

	describe('AdminInviteRequest', () => {
		const base = { email: 'someone@example.test', firstName: 'Meera', roleId: 'role_staff' };

		it('accepts a grant drawn from the registry', () => {
			const parsed = AdminInviteRequest.parse({
				...base,
				extras: ['admin_user.index', 'admin_user.create'],
			});
			expect(parsed.extras).toEqual(['admin_user.create', 'admin_user.index']);
		});

		/**
		 * The failure this registry exists to prevent. Before it, a mistyped code was accepted,
		 * persisted, and authorized nothing — an invite that looked granted and was not.
		 */
		it('refuses an invite carrying a mistyped permission', () => {
			expect(AdminInviteRequest.safeParse({ ...base, extras: ['prodcut.index'] }).success).toBe(false);
		});

		it('still allows an invite with nothing beyond its role, for a person with one name', () => {
			const parsed = AdminInviteRequest.parse(base);
			expect(parsed.extras).toBeUndefined();
			expect(parsed.surname).toBe('');
		});
	});

	describe('describePermissions', () => {
		it('describes every code exactly once, in registry order', () => {
			const described = describePermissions();

			expect(described).toHaveLength(PERMISSION_CODES.length);
			expect(described.map((entry) => entry.code)).toEqual([...PERMISSION_CODES]);
		});

		it('splits each code and flags the server-only ones', () => {
			const described = describePermissions();
			const byCode = new Map(described.map((entry) => [entry.code, entry]));

			expect(byCode.get('product.index')).toMatchObject({
				resource: 'product',
				action: 'index',
				serverOnly: false,
			});
			// Grantable, but no navigation entry reaches it yet — a grant screen shows it apart
			// rather than pretending it does not exist.
			expect(byCode.get('admin_user_role.assign')).toMatchObject({
				resource: 'admin_user_role',
				action: 'assign',
				serverOnly: true,
			});
		});

		it('marks exactly the declared server-only set', () => {
			const flagged = describePermissions()
				.filter((entry) => entry.serverOnly)
				.map((entry) => entry.code)
				.sort();

			expect(flagged).toEqual(Object.keys(SERVER_ONLY_PERMISSION_CODES).sort());
		});
	});
});
