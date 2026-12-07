import { Routes } from '@angular/router';

export const content: Routes = [
	{
		path: 'dashboard',
		loadChildren: () => import('@features/dashboard/dashboard.routes'),
	},
	{
		// Business Insights (owner, 2026-11-29): charts and reports for the owner and super admin.
		path: 'insights',
		loadChildren: () => import('@features/insights/insights.routes'),
	},
	{
		path: 'account',
		loadChildren: () => import('@features/account/account.routes'),
	},
	{
		path: 'role',
		loadChildren: () => import('@features/role/role.routes'),
	},
	{
		// `admin-user`, not `user`: this app administers both populations, and `/customer`
		// sits directly below. A bare `/user` here would be the one word that means either.
		path: 'admin-user',
		loadChildren: () => import('@features/user/user.routes'),
	},
	{
		path: 'customer',
		loadChildren: () => import('@features/customer/customer.routes'),
	},
	{
		path: 'attribute',
		loadChildren: () => import('@features/attribute/attribute.routes'),
	},
	{
		path: 'measurement',
		loadChildren: () => import('@features/addon-template/addon-template.routes'),
	},
	{
		path: 'addon-template',
		loadChildren: () => import('@features/addon-template/addon-template.routes'),
	},
	{
		path: 'tag',
		loadChildren: () => import('@features/tag/tag.routes'),
	},
	{
		path: 'redirect',
		loadChildren: () => import('@features/redirect/redirect.routes'),
	},
	{
		path: 'search-term',
		loadChildren: () => import('@features/search-term/search-term.routes'),
	},
	{
		path: 'storefront-setting',
		loadChildren: () => import('@features/storefront-setting/storefront-setting.routes'),
	},
	{
		path: 'blog',
		loadChildren: () => import('@features/blog/blog.routes'),
	},
	{
		path: 'page',
		loadChildren: () => import('@features/page/page.routes'),
	},
	{
		path: 'tax',
		loadChildren: () => import('@features/tax/tax.routes'),
	},
	{
		path: 'category',
		loadChildren: () => import('@features/category/category.routes'),
	},
	{
		path: 'shipping',
		loadChildren: () => import('@features/shipping/shipping.routes'),
	},
	{
		path: 'media',
		loadChildren: () => import('@features/media/media.routes'),
	},
	{
		path: 'event',
		loadChildren: () => import('@features/event/event.routes'),
	},
	{
		path: 'coupon',
		loadChildren: () => import('@features/coupon/coupon.routes'),
	},
	{
		path: 'product',
		loadChildren: () => import('@features/product/product.routes'),
	},
	{
		path: 'currency',
		loadChildren: () => import('@features/currency/currency.routes'),
	},
	// Customers › Gift cards (gift cards brief, approved 7 Dec 2026).
	{
		path: 'gift-cards',
		loadChildren: () => import('@features/gift-cards/gift-cards.routes'),
	},
	{
		path: 'customer-ledger',
		loadChildren: () => import('@features/customer-ledger/customer-ledger.routes'),
	},
	{
		path: 'point',
		loadChildren: () => import('@features/point/point.routes'),
	},
	{
		path: 'setting',
		loadChildren: () => import('@features/setting/setting.routes'),
	},
	{
		// Accounts › E-invoices, E-way bills (accounts brief addendum 2, EI12–EI13).
		path: 'accounts',
		loadChildren: () => import('@features/accounts/edocs.routes'),
	},
	{
		// Cash: sheets, petty expenses, expense claims (accounts brief O).
		path: 'cash',
		loadChildren: () => import('@features/cash/cash.routes'),
	},
	{
		// Stock transfers between locations and stock by location (accounts brief N).
		path: 'transfers',
		loadChildren: () => import('@features/transfers/transfers.routes'),
	},
	{
		// Brief 26 WL1: everything waiting on the signed-in person.
		path: 'worklist',
		loadComponent: () => import('@features/worklist/worklist-page').then((m) => m.WorklistPage),
	},
	{
		// Payroll: employees, attendance and leave, payroll runs (accounts brief S).
		path: 'payroll',
		loadChildren: () => import('@features/payroll/payroll.routes'),
	},
	{
		path: 'order-status',
		loadChildren: () => import('@features/order-status/order-status.routes'),
	},
	{
		path: 'order',
		loadChildren: () => import('@features/order/order.routes'),
	},
	{
		path: 'theme-option',
		loadChildren: () => import('@features/theme-option/theme-option.routes'),
	},
	{
		path: 'page-builder',
		loadChildren: () => import('@features/page-builder/page-builder.routes'),
	},
	{
		path: 'home-banners',
		loadChildren: () => import('@features/home-banners/home-banners.routes'),
	},
	{
		path: 'review',
		loadChildren: () => import('@features/review/review.routes'),
	},
	{
		path: 'faq',
		loadChildren: () => import('@features/faq/faq.routes'),
	},
	{
		path: 'inbox',
		loadChildren: () => import('@features/inbox/inbox.routes'),
	},
	{
		path: 'notification',
		loadChildren: () => import('@features/notification/notification.routes'),
	},
	{
		path: 'refund',
		loadChildren: () => import('@features/refund/refund.routes'),
	},
	{
		path: 'purchase-entries',
		loadChildren: () => import('@features/purchasing/purchase-entry/entry.routes'),
	},
	{
		path: 'expense-bills',
		loadChildren: () => import('@features/purchasing/expense-bill/expense-bill.routes'),
	},
	{
		path: 'stock-counts',
		loadChildren: () => import('@features/stock/count.routes'),
	},
	{
		path: 'opening-stock',
		loadChildren: () => import('@features/stock/opening.routes'),
	},
	{
		path: 'stock',
		loadChildren: () => import('@features/stock/stock.routes'),
	},
	{
		path: 'purchase-returns',
		loadChildren: () => import('@features/purchasing/purchase-return/return.routes'),
	},
	{
		path: 'purchase-orders',
		loadChildren: () => import('@features/purchasing/purchase-order/order.routes'),
	},
	{
		path: 'suppliers',
		loadChildren: () => import('@features/purchasing/supplier/supplier.routes'),
	},
	{
		path: 'businesses',
		loadChildren: () => import('@features/business/business.routes'),
	},
	{
		path: 'zones',
		loadChildren: () => import('@features/zone/zone.routes'),
	},
	{
		path: 'qna',
		loadChildren: () => import('@features/questions-answers/questions-answers.routes'),
	},
];
