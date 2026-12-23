import { Routes } from '@angular/router';

import { SIGNED_IN, asks } from '@core/guards/permission.guard';

/**
 * The back office's sections. Each says which permission opens it (the menu's See code for that page), and
 * `PermissionGuard` on the shell refuses a page whose route asks for nothing. A section's `data` is the default for
 * its pages; a page that needs another permission (a create or edit form, a page of another module) says so in the
 * section's own route file.
 */
export const content: Routes = [
	{
		path: 'dashboard',
		// Every signed-in person: each tile asks its own permission, and No access sends people back here.
		data: asks(SIGNED_IN),
		loadChildren: () => import('@features/dashboard/dashboard.routes'),
	},
	{
		// Business Insights (owner, 2026-11-29): charts and reports for the owner and super admin.
		path: 'insights',
		data: asks('insights.index'),
		loadChildren: () => import('@features/insights/insights.routes'),
	},
	{
		path: 'account',
		// A person's own profile, password, PIN and sessions.
		data: asks(SIGNED_IN),
		loadChildren: () => import('@features/account/account.routes'),
	},
	{
		path: 'role',
		data: asks('role.index'),
		loadChildren: () => import('@features/role/role.routes'),
	},
	{
		// `admin-user`, not `user`: this app administers both populations, and `/customer`
		// sits directly below. A bare `/user` here would be the one word that means either.
		path: 'admin-user',
		data: asks('admin_user.index'),
		loadChildren: () => import('@features/user/user.routes'),
	},
	{
		path: 'customer',
		data: asks('customer.index'),
		loadChildren: () => import('@features/customer/customer.routes'),
	},
	{
		path: 'attribute',
		data: asks('attribute.index'),
		loadChildren: () => import('@features/attribute/attribute.routes'),
	},
	{
		path: 'measurement',
		// The same pages as `addon-template`, and the same read on the server: See products (the menu asked for See
		// attributes, so the page opened for someone the server refused, and was hidden from someone it allowed).
		data: asks('product.index'),
		loadChildren: () => import('@features/addon-template/addon-template.routes'),
	},
	{
		path: 'addon-template',
		data: asks('product.index'),
		loadChildren: () => import('@features/addon-template/addon-template.routes'),
	},
	{
		path: 'tag',
		data: asks('tag.index'),
		loadChildren: () => import('@features/tag/tag.routes'),
	},
	{
		path: 'redirect',
		data: asks('product.index'),
		loadChildren: () => import('@features/redirect/redirect.routes'),
	},
	{
		path: 'search-term',
		data: asks('search_term.index'),
		loadChildren: () => import('@features/search-term/search-term.routes'),
	},
	{
		path: 'storefront-setting',
		data: asks('theme_option.index'),
		loadChildren: () => import('@features/storefront-setting/storefront-setting.routes'),
	},
	{
		path: 'blog',
		data: asks('blog.index'),
		loadChildren: () => import('@features/blog/blog.routes'),
	},
	{
		path: 'page',
		data: asks('page.index'),
		loadChildren: () => import('@features/page/page.routes'),
	},
	{
		path: 'tax',
		// One of the three older demo pages (with Points and Refund): its own code, which is not in use.
		data: asks('tax.index'),
		loadChildren: () => import('@features/tax/tax.routes'),
	},
	{
		path: 'category',
		data: asks('category.index'),
		loadChildren: () => import('@features/category/category.routes'),
	},
	{
		path: 'shipping',
		data: asks('shipping.index'),
		loadChildren: () => import('@features/shipping/shipping.routes'),
	},
	{
		path: 'media',
		data: asks('attachment.index'),
		loadChildren: () => import('@features/media/media.routes'),
	},
	{
		path: 'event',
		data: asks('event.index'),
		loadChildren: () => import('@features/event/event.routes'),
	},
	{
		path: 'coupon',
		data: asks('coupon.index'),
		loadChildren: () => import('@features/coupon/coupon.routes'),
	},
	{
		path: 'product',
		data: asks('product.index'),
		loadChildren: () => import('@features/product/product.routes'),
	},
	{
		path: 'currency',
		data: asks('currency.index'),
		loadChildren: () => import('@features/currency/currency.routes'),
	},
	// Customers › Gift cards (gift cards brief, approved 7 Dec 2026).
	{
		path: 'gift-cards',
		data: asks('customer.index'),
		loadChildren: () => import('@features/gift-cards/gift-cards.routes'),
	},
	{
		path: 'customer-ledger',
		data: asks('customer.index'),
		loadChildren: () => import('@features/customer-ledger/customer-ledger.routes'),
	},
	{
		path: 'point',
		data: asks('point.index'),
		loadChildren: () => import('@features/point/point.routes'),
	},
	{
		path: 'setting',
		// The default; the pages with a permission of their own say so in `setting.routes.ts`.
		data: asks('setting.index'),
		loadChildren: () => import('@features/setting/setting.routes'),
	},
	{
		// Accounts › E-invoices, E-way bills (accounts brief addendum 2, EI12–EI13).
		path: 'accounts',
		data: asks('accounts.index'),
		loadChildren: () => import('@features/accounts/edocs.routes'),
	},
	{
		// Cash: sheets, petty expenses, expense claims (accounts brief O).
		path: 'cash',
		data: asks('cash.index'),
		loadChildren: () => import('@features/cash/cash.routes'),
	},
	{
		// Stock transfers between locations and stock by location (accounts brief N).
		path: 'transfers',
		data: asks('transfer.index'),
		loadChildren: () => import('@features/transfers/transfers.routes'),
	},
	{
		// Brief 26 WL1: everything waiting on the signed-in person.
		path: 'worklist',
		// Every signed-in person: each row shows only to those who may act on it.
		data: asks(SIGNED_IN),
		loadComponent: () => import('@features/worklist/worklist-page').then((m) => m.WorklistPage),
	},
	{
		// Payroll: employees, attendance and leave, payroll runs (accounts brief S).
		path: 'payroll',
		// The default (employees, structures, runs, advances, statutory); the attendance pages, increments and
		// commission say their own. See payroll: what the server asks for payroll's reads (23 Dec 2026).
		data: asks('payroll.index'),
		loadChildren: () => import('@features/payroll/payroll.routes'),
	},
	{
		path: 'order-status',
		// No menu entry and no permission of its own: the older order statuses list, under See orders.
		data: asks('order.index'),
		loadChildren: () => import('@features/order-status/order-status.routes'),
	},
	{
		path: 'order',
		data: asks('order.index'),
		loadChildren: () => import('@features/order/order.routes'),
	},
	{
		path: 'theme-option',
		data: asks('theme_option.index'),
		loadChildren: () => import('@features/theme-option/theme-option.routes'),
	},
	{
		path: 'page-builder',
		data: asks('theme_option.index'),
		loadChildren: () => import('@features/page-builder/page-builder.routes'),
	},
	{
		path: 'home-banners',
		data: asks('theme_option.index'),
		loadChildren: () => import('@features/home-banners/home-banners.routes'),
	},
	{
		path: 'review',
		data: asks('review.index'),
		loadChildren: () => import('@features/review/review.routes'),
	},
	{
		path: 'faq',
		data: asks('faq.index'),
		loadChildren: () => import('@features/faq/faq.routes'),
	},
	{
		path: 'inbox',
		data: asks('mailbox.use'),
		loadChildren: () => import('@features/inbox/inbox.routes'),
	},
	{
		path: 'notification',
		// A person's own notifications (the bell's See all).
		data: asks(SIGNED_IN),
		loadChildren: () => import('@features/notification/notification.routes'),
	},
	{
		path: 'refund',
		data: asks('refund.index'),
		loadChildren: () => import('@features/refund/refund.routes'),
	},
	{
		path: 'purchase-entries',
		data: asks('purchase.index'),
		loadChildren: () => import('@features/purchasing/purchase-entry/entry.routes'),
	},
	{
		path: 'expense-bills',
		// Either one reads the bills on the server; a person who only enters bills holds the second.
		data: asks(['accounts.index', 'expense_bill.create']),
		loadChildren: () => import('@features/purchasing/expense-bill/expense-bill.routes'),
	},
	{
		path: 'stock-counts',
		data: asks('stock_count.count'),
		loadChildren: () => import('@features/stock/count.routes'),
	},
	{
		path: 'opening-stock',
		data: asks('stock.opening'),
		loadChildren: () => import('@features/stock/opening.routes'),
	},
	{
		path: 'stock',
		data: asks('stock.index'),
		loadChildren: () => import('@features/stock/stock.routes'),
	},
	{
		path: 'purchase-returns',
		data: asks('purchase_return.index'),
		loadChildren: () => import('@features/purchasing/purchase-return/return.routes'),
	},
	{
		path: 'purchase-orders',
		data: asks('purchase_order.index'),
		loadChildren: () => import('@features/purchasing/purchase-order/order.routes'),
	},
	{
		path: 'suppliers',
		data: asks('supplier.index'),
		loadChildren: () => import('@features/purchasing/supplier/supplier.routes'),
	},
	{
		path: 'businesses',
		data: asks('business.index'),
		loadChildren: () => import('@features/business/business.routes'),
	},
	{
		path: 'zones',
		data: asks('price_zone.index'),
		loadChildren: () => import('@features/zone/zone.routes'),
	},
	{
		path: 'qna',
		data: asks('question_and_answer.index'),
		loadChildren: () => import('@features/questions-answers/questions-answers.routes'),
	},
];
