import { Routes } from '@angular/router';

import { asks } from '@core/guards/permission.guard';

import { CreateProduct } from './create-product/create-product';
import { EditProduct } from './edit-product/edit-product';
import { Product } from './product';
import { ProductDrafts } from './product-drafts/product-drafts';
import { productLeaveGuard } from './product-leave.guard';

export default [
	{
		path: '',
		component: Product,
	},
	{
		path: 'create',
		data: asks('product.create'),
		component: CreateProduct,
		canDeactivate: [productLeaveGuard],
	},
	{
		path: 'edit/:id',
		data: asks('product.edit'),
		component: EditProduct,
		canDeactivate: [productLeaveGuard],
	},
	{
		path: 'drafts',
		component: ProductDrafts,
	},
	// Products › Gift card: occasions and their designs (gift cards brief, approved 7 Dec 2026), with real tabs (gift card
	// face brief, 11 Dec 2026): each tab its own address, the section built once (Settings › Gift cards' form,
	// Customers › Gift cards' list) shown inside the page. Each tab asks the permission of the section it shows (the same
	// three as `GIFT_CARD_TABS`); a tab is a page inside a page, so it does not take the section's default.
	{
		path: 'gift-card',
		loadComponent: () => import('./gift-card/gift-card-tabs').then((m) => m.GiftCardTabs),
		children: [
			{ path: '', pathMatch: 'full', redirectTo: 'occasions' },
			{
				path: 'occasions',
				data: asks('product.index'),
				loadComponent: () => import('./gift-card/gift-card-product').then((m) => m.GiftCardProduct),
			},
			{
				path: 'amounts',
				data: { inTab: true, ...asks('setting.index') },
				loadComponent: () =>
					import('@features/setting/gift-cards/gift-card-settings').then((m) => m.GiftCardSettingsPage),
			},
			{
				path: 'sold',
				data: { inTab: true, ...asks('customer.index') },
				loadComponent: () => import('@features/gift-cards/gift-cards-list').then((m) => m.GiftCardsList),
			},
		],
	},
	// The bundle builder (bundle builder brief, approved 2026-11-22).
	{
		path: 'bundles',
		loadComponent: () => import('./bundles/bundle-list').then((m) => m.BundleList),
	},
	{
		path: 'bundle/:id',
		// The builder is a bundle's edit page (All Products' Edit lands here): its own read of the shop preview and
		// its Save ask the server for Edit products, as `edit/:id` does.
		data: asks('product.edit'),
		loadComponent: () => import('./bundles/bundle-builder').then((m) => m.BundleBuilder),
	},
	{
		path: 'bundle-price-methods',
		loadComponent: () => import('./bundles/price-method-list').then((m) => m.PriceMethodList),
	},
	{
		path: 'bundle-price-methods/:id',
		loadComponent: () => import('./bundles/price-method-builder').then((m) => m.PriceMethodBuilder),
	},
] as Routes;
