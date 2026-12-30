import { Routes } from '@angular/router';

import { asks } from '@core/guards/permission.guard';

import { Setting } from './setting';

/**
 * Settings. A page asks for See Settings pages (the section's default in `routes/content.routes.ts`) unless it says
 * otherwise here: the pages with a permission of their own in the menu, and the add and edit forms.
 */
export default [
	{
		path: '',
		component: Setting,
	},
	{
		path: 'brand',
		loadComponent: () => import('./brand-kit/brand-kit').then((m) => m.BrandKit),
	},
	{
		path: 'stores',
		loadComponent: () => import('./stores/stores').then((m) => m.StoresSettings),
	},
	{
		path: 'stores/create',
		data: asks('setting.edit'),
		loadComponent: () =>
			import('./stores/form-store-location/form-store-location').then((m) => m.FormStoreLocation),
	},
	{
		path: 'stores/edit/:id',
		data: asks('setting.edit'),
		loadComponent: () =>
			import('./stores/form-store-location/form-store-location').then((m) => m.FormStoreLocation),
	},
	{
		path: 'mailboxes',
		data: asks('mailbox.manage'),
		loadComponent: () => import('./mailboxes/mailboxes').then((m) => m.MailboxesSettings),
	},
	{
		path: 'languages',
		data: asks('language.manage'),
		loadComponent: () => import('./languages/languages').then((m) => m.LanguagesSettings),
	},
	{
		path: 'countries-not-offered',
		loadComponent: () => import('./countries-not-offered/countries-not-offered').then((m) => m.CountriesNotOffered),
	},
	{
		path: 'image-profiles',
		// The list is read with See files (`GET /admin/media/profiles`), not See Settings pages.
		data: asks('attachment.index'),
		loadComponent: () => import('./image-profiles/image-profiles').then((m) => m.ImageProfilesSettings),
	},
	{
		path: 'image-profiles/create',
		data: asks('setting.edit'),
		loadComponent: () =>
			import('./image-profiles/image-profile-form/image-profile-form').then((m) => m.ImageProfileForm),
	},
	{
		path: 'image-profiles/edit/:key',
		data: asks('setting.edit'),
		loadComponent: () =>
			import('./image-profiles/image-profile-form/image-profile-form').then((m) => m.ImageProfileForm),
	},
	{
		path: 'communications',
		loadComponent: () => import('./communications/communications').then((m) => m.CommunicationsSettings),
	},
	{
		path: 'gift-cards',
		loadComponent: () => import('./gift-cards/gift-card-settings').then((m) => m.GiftCardSettingsPage),
	},
	{
		path: 'purchases',
		loadComponent: () => import('./purchases/purchase-settings').then((m) => m.PurchaseSettings),
	},
	{
		path: 'date-rules',
		loadComponent: () => import('./date-rules/date-rules-settings').then((m) => m.DateRulesSettingsPage),
	},
	{
		path: 'shop-details',
		loadComponent: () => import('./shop-details/shop-details').then((m) => m.ShopDetailsSettings),
	},
	{
		// Accounts brief J1 and addendum CT1–CT6 (owner-approved 2026-11-23).
		path: 'company',
		loadComponent: () => import('./company/company-profile').then((m) => m.CompanyProfileSettings),
	},
	{
		// Postings and Convert brief AC2 (owner-approved 2026-11-24).
		path: 'company/convert',
		data: asks('accounts_template.edit'),
		loadComponent: () => import('./company/convert-page').then((m) => m.ConvertPage),
	},
	{
		// Accounts brief J2, G1, G2 (owner-approved 2026-11-23).
		path: 'gst-registrations',
		loadComponent: () => import('./company/gst-registrations').then((m) => m.GstRegistrationsSettings),
	},
	{
		// Numbering review, 23 Dec 2026 (N6): every number series, its opening numbers and the go-live answer. Read with
		// See Settings pages; the Administrator role changes it (the page and the server both ask).
		path: 'document-numbering',
		loadComponent: () => import('./document-numbering/document-numbering').then((m) => m.DocumentNumberingSettings),
	},
	{
		// Date rules, version 2 (approved 2026-12-26): one paper invoice book's leaves, for whoever reads the settings or
		// the accounts, or sells at the counter.
		path: 'document-numbering/paper-book/:id',
		data: asks(['setting.index', 'accounts.index', 'cash.count']),
		loadComponent: () => import('./document-numbering/paper-book-leaves').then((m) => m.PaperBookLeaves),
	},
	{
		// Cash boxes, notes and coins, and rules (accounts brief O1, owner-approved 2026-11-23).
		path: 'cash-boxes',
		data: asks('cash.settings'),
		loadComponent: () => import('./cash-boxes/cash-boxes').then((m) => m.CashBoxesSettings),
	},
	{
		// Brief 26 revision 9 (F1–F2, approved 2026-11-30): payment methods and their machines, QR codes and couriers.
		path: 'payment-methods',
		loadComponent: () => import('./payment-methods/payment-methods-page').then((m) => m.PaymentMethodsPage),
	},
	{
		// Brief 26 AU1: the whole admin's audit trail.
		path: 'audit-trail',
		data: asks('audit.index'),
		loadComponent: () => import('@features/audit/audit-trail-page').then((m) => m.AuditTrailPage),
	},
	{
		// Payroll rules as dated versions (accounts brief S1).
		path: 'payroll-rules',
		// `GET /admin/payroll/rules` asks for See payroll (23 Dec 2026); adding a version still asks Close and lock months.
		data: asks('payroll.index'),
		loadComponent: () => import('@features/payroll/payroll-rules-page').then((m) => m.PayrollRulesPage),
	},
	{
		// Accounts templates AT2 (owner-approved 2026-11-24).
		path: 'accounts-templates',
		data: asks('accounts.index'),
		loadComponent: () =>
			import('./accounts-templates/accounts-templates-page').then((m) => m.AccountsTemplatesPage),
	},
	{
		// Accounts templates AT4: roles in this company's books (owner-approved 2026-11-24).
		path: 'accounts-templates/roles',
		data: asks('accounts.index'),
		loadComponent: () => import('./accounts-templates/roles-page').then((m) => m.RolesPage),
	},
	{
		// Accounts templates AT5: a tax rule set, the rule set builder (owner-approved 2026-11-24).
		path: 'accounts-templates/rules/:code',
		data: asks('accounts.index'),
		loadComponent: () => import('./accounts-templates/rule-set-builder').then((m) => m.RuleSetBuilderPage),
	},
	{
		// Accounts templates AT6: a report template, the report builder (owner-approved 2026-11-24).
		path: 'accounts-templates/reports/:code',
		data: asks('accounts.index'),
		loadComponent: () => import('./accounts-templates/report-builder').then((m) => m.ReportBuilderPage),
	},
	{
		// Accounts templates AT3: one template, the chart builder (owner-approved 2026-11-24).
		path: 'accounts-templates/:code',
		data: asks('accounts.index'),
		loadComponent: () => import('./accounts-templates/template-builder').then((m) => m.TemplateBuilderPage),
	},
	{
		// Accounts brief M2 (owner-approved 2026-11-23).
		path: 'order-routing',
		loadComponent: () => import('./order-routing/order-routing').then((m) => m.OrderRoutingPage),
	},
	{
		// Accounts brief K1 (owner-approved 2026-11-23).
		path: 'locations',
		loadComponent: () => import('./locations/locations-list').then((m) => m.LocationsListPage),
	},
	{
		// Accounts brief K3 (D20 "Books per location"): a location's own page.
		path: 'locations/:id/page',
		loadComponent: () => import('./locations/location-page').then((m) => m.LocationPageView),
	},
	{
		// Accounts brief K2: 'new' or a location id.
		path: 'locations/:id',
		loadComponent: () => import('./locations/location-form').then((m) => m.LocationFormPage),
	},
	{
		// Accounts brief addendum 2, EI1–EI2 (owner-approved 2026-11-23, AE1–AE9).
		path: 'edocs',
		loadComponent: () => import('./edocs/edoc-settings').then((m) => m.EDocSettingsPage),
	},
	{
		// Addendum 2, EI14.
		path: 'edocs/activity',
		data: asks('edocs.settings'),
		loadComponent: () => import('./edocs/edoc-activity').then((m) => m.EDocActivityPage),
	},
	{
		// Accounts brief J3 (owner-approved 2026-11-23).
		path: 'features',
		loadComponent: () => import('./company/feature-switches').then((m) => m.FeatureSwitchesSettings),
	},
	{
		path: 'document-formats',
		loadComponent: () => import('./document-formats/document-formats').then((m) => m.DocumentFormatsSettings),
	},
	{
		path: 'document-formats/:id',
		loadComponent: () => import('./document-formats/format-builder/format-builder').then((m) => m.FormatBuilder),
	},
	{
		path: 'notifications',
		loadComponent: () =>
			import('./notification-settings/notification-settings').then((m) => m.NotificationSettings),
	},
	{
		// Brief "SMS countries and offer hours" (24 Dec 2026): when offer SMS go to each country.
		path: 'offer-sms-hours',
		loadComponent: () => import('./offer-sms-hours/offer-sms-hours').then((m) => m.OfferSmsHoursSettings),
	},
	{
		path: 'insights',
		data: asks('insights.manage'),
		loadComponent: () => import('./insights-settings/insights-settings').then((m) => m.InsightsSettingsPage),
	},
	{
		// Salesman and commission brief (S2, owner 23 Dec 2026): the rule sets, the builder, Where commission rules apply.
		path: 'commission-rules',
		// Any one of the payroll codes reads them, as the menu and the server say.
		data: asks(['payroll.index', 'payroll.edit', 'payroll.post']),
		loadChildren: () => import('@features/commission/commission.routes'),
	},
] as Routes;
