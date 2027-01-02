// The calendar's own words are marked for $localize, which the app loads in main.ts.
import '@angular/localize/init';

import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { AdminRolesGateway } from '@core/admin-roles/admin-roles.gateway';
import { HttpAdminRolesGateway } from '@core/admin-roles/http-admin-roles.gateway';
import { AdminUsersGateway } from '@core/admin-users/admin-users.gateway';
import { HttpAdminUsersGateway } from '@core/admin-users/http-admin-users.gateway';
import { DateBox } from '@shared/ui/date-box/date-box';
import { ShopAnswers } from '@shared/ui/pick-box/saved-picks.testing';
import { TODAY, form, openPage, savesOnlyWhatWasRead, valuesShown } from '@shared/ui/read-failed/read-failed.testing';

import { AssetFormPage } from './accounts/assets/asset-form';
import { BankFormPage } from './accounts/banks/bank-form';
import { ReportBuilderPage } from './accounts/reports/report-builder-page';
import { SelfInvoiceFormPage } from './accounts/self-invoice-form';
import { VoucherFormPage } from './accounts/voucher-form';
import { BusinessForm } from './business/business-form';
import { CouponBuilder, blankCoupon } from './coupon/coupon-builder';
import { ExpenseBillFormPage, blankExpenseLine } from './purchasing/expense-bill/bill-form';
import { ReturnForm } from './purchasing/purchase-return/return-form';
import { SupplierForm } from './purchasing/supplier/supplier-form';
import { RolePage } from './role/role-page/role-page';
import { LocationFormPage } from './setting/locations/location-form';
import { PersonPlaces } from './user/person-places/person-places';
import { ZoneEditor } from './zone/zone-editor';

/**
 * A form with an id in its address is filled from the record. While that isn't read its boxes are empty: what is typed
 * into them would be saved over the record, or entered beside it a second time.
 */

const PLACE = { id: 'loc_1', name: 'Barasat', shortCode: 'BAR', stateCode: '19', active: true, isDefault: true };
const roles = { provide: AdminRolesGateway, useClass: HttpAdminRolesGateway };
const manager = {
	id: 'one',
	key: 'manager',
	label: 'Manager',
	description: null,
	baseRole: 'staff',
	isSystem: false,
	permissions: ['tag.index'],
};
/** Someone who works at every location. */
const everywhere = {
	...TODAY,
	'me/location': { maySeeAll: true, choices: [PLACE], lookOnly: [], elsewhere: [], current: null },
};
const books = {
	...everywhere,
	'accounts/chart': {
		groups: [],
		ledgers: ['cash', 'rent'].map((id) => ({
			id,
			name: id,
			groupId: 'g1',
			handPosting: true,
			active: true,
			roles: [],
		})),
	},
	'accounts/periods': { locks: [] },
	locations: [PLACE],
};
const voucher = {
	id: 'one',
	kind: 'journal',
	date: '2026-12-20',
	narration: 'Shop rent',
	reverseOn: null,
	attachments: [],
	updatedAt: 'u1',
	lines: [
		{ ledgerId: 'rent', locationId: 'loc_1', debitPaise: 50_000, creditPaise: 0, narration: '' },
		{ ledgerId: 'cash', locationId: 'loc_1', debitPaise: 0, creditPaise: 50_000, narration: '' },
	],
};
/** Another entry, typed while the one in the address isn't there. */
const typedVoucher = (page: VoucherFormPage) => {
	page.date.set('2026-12-30');
	page.rows.set([
		{ ledgerId: 'rent', locationId: 'loc_1', debit: '9', credit: '', narration: '' },
		{ ledgerId: 'cash', locationId: 'loc_1', debit: '', credit: '9', narration: '' },
	]);
};
const rent = { key: 'shop_rent', name: 'Rent of the shop', code: '997212', ratePercent: 18 };
const supplier = {
	id: 'one',
	kind: 'unregistered',
	legalName: 'Silk House',
	shortName: 'Silk House',
	gstin: null,
	stateCode: '19',
	address: { line: 'Main Road', city: 'Barasat', pin: '700124' },
	contactName: 'Asha Das',
	paymentTermsDays: 45,
	usesItemCodes: true,
	deliversParcels: false,
	notes: 'Pays by UPI',
	active: true,
};
const coupon = {
	...blankCoupon(),
	id: 'one',
	code: 'WEDDING15',
	title: 'Wedding season',
	kind: 'percentOff',
	value: 15,
	enabled: true,
	revision: 2,
	usedCount: 0,
};
const zone = {
	id: 'one',
	code: 'WHOLESALE',
	name: 'Wholesale',
	description: 'Shops outside Kolkata',
	status: 'draft',
	system: false,
	version: 1,
	revision: 3,
	rules: [],
};
const entry = {
	id: 'pe_1',
	number: 'PE/26-27/00031',
	supplierName: 'Silk House',
	taxType: 'none',
	locationId: 'loc_1',
	lines: [{ lineId: 'l1', quantity: 5, taxableINR: 4_700, taxINR: 0, freightShareINR: 0 }],
	totals: { cgstINR: 0, sgstINR: 0, igstINR: 0 },
};
const pieces = {
	entryLineId: 'l1',
	sku: 'ST-1',
	title: 'Tant',
	soldBy: 'piece',
	received: 5,
	freeToReturn: 5,
	unitCostINR: 940,
	gstRatePct: 0,
};
const typedName = { legalName: 'Silk', kind: 'unregistered', line: 'Road', stateCode: '19', pin: '700001' } as const;

savesOnlyWhatWasRead([
	form({
		name: 'a voucher finished from its draft',
		read: 'accounts/vouchers/drafts/one',
		save: '#voucher_post',
		saved: { url: 'accounts/vouchers', body: { draftId: 'one', date: '2026-12-20', narration: 'Shop rent' } },
		type: VoucherFormPage,
		with: { id: undefined, params: { draftId: 'one' } },
		answers: { ...books, 'accounts/vouchers/drafts/one': voucher },
		fill: typedVoucher,
	}),
	form({
		name: 'a voucher’s draft',
		read: 'accounts/vouchers/drafts/one',
		save: '#voucher_save_draft',
		saved: { url: 'accounts/vouchers/drafts/one', body: { expectedUpdatedAt: 'u1', narration: 'Shop rent' } },
		type: VoucherFormPage,
		with: { id: undefined, params: { draftId: 'one' } },
		answers: { ...books, 'accounts/vouchers/drafts/one': voucher },
		fill: typedVoucher,
	}),
	form({
		name: 'a role',
		read: 'roles',
		gone: { items: [] },
		save: '#role_save',
		saved: { url: 'roles/one', body: { label: 'Manager', permissions: ['tag.index'] } },
		type: RolePage,
		with: {
			inputs: { mode: 'edit' },
			providers: [roles, { provide: AdminUsersGateway, useClass: HttpAdminUsersGateway }],
		},
		answers: {
			roles: { items: [manager] },
		},
		fill: (page) => page.name.set('Managers'),
	}),
	form({
		name: 'a supplier',
		read: 'suppliers/one',
		save: '#supplier_save',
		saved: {
			url: 'suppliers/one',
			body: { legalName: 'Silk House', contactName: 'Asha Das', notes: 'Pays by UPI' },
		},
		type: SupplierForm,
		answers: { 'suppliers/one': supplier, 'geo/countries': { countries: [], notOffered: [] } },
		fill: (page) => page.form.patchValue(typedName),
	}),
	form({
		name: 'a business',
		read: 'businesses/one',
		save: 'button[type=submit]',
		saved: { url: 'businesses/one', body: { legalName: 'Silk House', revision: 4 } },
		type: BusinessForm,
		answers: {
			...TODAY,
			'businesses/one': {
				...supplier,
				tradeName: '',
				businessType: 'privateLimited',
				registeredAddress: supplier.address,
				contacts: [],
				roles: { customer: null, supplier: true },
				setOff: { mode: 'never' },
				addresses: [],
				revision: 4,
			},
		},
		fill: (page) => page.form.patchValue(typedName),
	}),
	form({
		name: 'a location',
		read: 'locations',
		gone: [],
		save: '#location_save',
		saved: { url: 'locations/one', body: { name: 'Barasat', address: 'KB Basu Road', expectedUpdatedAt: 'u1' } },
		type: LocationFormPage,
		answers: {
			locations: [
				{ ...PLACE, id: 'one', address: 'KB Basu Road', city: 'Barasat', pin: '700124', updatedAt: 'u1' },
			],
		},
		fill: (page) => {
			page.set('name', 'Barasat 2');
			page.set('shortCode', 'B2');
		},
	}),
	form({
		name: 'a bank account',
		read: 'accounts/banks/one',
		save: '#bank_save',
		saved: { url: 'accounts/banks/one', body: { number: '501000123456', holder: 'K.R. Marketing', version: 0 } },
		type: BankFormPage,
		answers: {
			...books,
			'accounts/banks/one': {
				id: 'one',
				kind: 'current',
				ifsc: 'HDFC0000008',
				bankName: 'HDFC Bank',
				branch: 'Barasat',
				holder: 'K.R. Marketing',
				number: '501000123456',
				shortName: 'HDFC current',
				limitINR: null,
				ratePercent: null,
				maturesOn: null,
				locationId: 'loc_1',
				locationIds: ['loc_1'],
				openingINR: 0,
				openingOn: null,
				chequeFrom: '',
				chequeTo: '',
				upiIds: ['shop@hdfc'],
				active: true,
				version: 0,
			},
		},
		fill: (page) => {
			page.set('ifsc', 'HDFC0000008');
			page.set('bankName', 'HDFC');
			page.set('holder', 'KR');
			page.set('number', '111111');
			page.set('shortName', 'HDFC');
		},
	}),
	form({
		name: 'an expense bill',
		read: 'expense-bills/one',
		save: '#eb_save',
		saved: { url: 'expense-bills/one', body: { billNumber: 'BP-77', note: 'November', version: 2 } },
		type: ExpenseBillFormPage,
		answers: {
			...everywhere,
			'purchases/places': [PLACE],
			suppliers: { items: [{ ...supplier, id: 'sup_1' }], total: 1 },
			'expense-bills/form': { locations: [PLACE], ledgers: [{ id: 'rent', name: 'Rent' }] },
			'expense-bills/one': {
				id: 'one',
				number: null,
				status: 'draft',
				version: 2,
				supplierId: 'sup_1',
				supplierName: 'Silk House',
				billNumber: 'BP-77',
				billDate: '2026-12-20',
				locationId: 'loc_1',
				note: 'November',
				attachments: [],
				lines: [
					{
						expenseLedgerId: 'rent',
						what: 'Shop rent',
						sac: '',
						taxableINR: 50_000,
						gstRatePct: 0,
						credit: 'claim',
						blockedClause: '',
					},
				],
			},
		},
		fill: (page) => {
			page.supplierId.set('sup_1');
			page.billNumber.set('BP-77');
			page.billDate.set('2026-12-20');
			page.locationId.set('loc_1');
			page.lines.set([
				{ ...blankExpenseLine(), expenseLedgerId: 'rent', what: 'Shop rent', taxable: '5', gstRatePct: 0 },
			]);
		},
	}),
	form({
		name: 'a self-invoice',
		read: 'accounts/self-invoices/one',
		save: '#si_save',
		saved: { url: 'accounts/self-invoices/one', body: { taxableINR: 60_000, forMonth: '2026-11', version: 3 } },
		type: SelfInvoiceFormPage,
		// A box for a month and one for a day, which the shop here would answer alike.
		with: { leaveOut: [DateBox] },
		answers: {
			...books,
			'accounts/self-invoices/form': {
				suppliers: [{ id: 'sup_1', name: 'Bose Properties', stateCode: '19' }],
				choices: [rent],
				placeOfSupply: '19',
				dueBy: null,
			},
			'accounts/self-invoices/one': {
				id: 'one',
				status: 'draft',
				version: 3,
				locationId: 'loc_1',
				supplierId: 'sup_1',
				rule: rent,
				forMonth: '2026-11',
				receivedOn: '2026-12-01',
				taxableINR: 60_000,
			},
		},
		fill: (page) => {
			page.supplierId.set('sup_1');
			page.ruleKey.set('shop_rent');
			page.forMonth.set('2026-12');
			page.receivedOn.set('2026-12-30');
			page.taxable.set('5');
		},
	}),
	form({
		name: 'a coupon',
		read: 'coupons/one',
		save: '.title-header .btn-theme',
		saved: { url: 'coupons/one', body: { code: 'WEDDING15', value: 15, revision: 2 } },
		type: CouponBuilder,
		answers: { ...TODAY, 'coupons/one': coupon },
		fill: (page) => page.patch({ code: 'WEDDING15', title: 'Wedding' }),
	}),
	form({
		name: 'a zone',
		read: 'zones/one',
		save: '.justify-content-end .btn-outline',
		saved: { url: 'zones/one', body: { name: 'Wholesale', description: 'Shops outside Kolkata', revision: 3 } },
		type: ZoneEditor,
		answers: { ...TODAY, 'zones/one': zone },
		fill: (page) => {
			page.name.set('Trade');
			page.code.set('TRADE');
		},
	}),
	form({
		name: 'a purchase return’s draft',
		read: 'purchase-returns/one',
		save: '#pr_save',
		saved: { url: 'purchase-returns/one', body: { reason: 'wrong_item', noteToSupplier: 'Torn', version: 3 } },
		type: ReturnForm,
		answers: {
			'purchases/places': [PLACE],
			'purchases/entries/pe_1': entry,
			'purchase-returns/returnable': [pieces],
			'purchase-returns/for-entry/pe_1': [],
			'purchase-returns/one': {
				id: 'one',
				status: 'draft',
				kind: 'return_goods',
				reason: 'wrong_item',
				origin: 'manual',
				noteToSupplier: 'Torn',
				photoAssetIds: [],
				holdId: null,
				purchaseEntryId: 'pe_1',
				locationId: 'loc_1',
				lines: [{ entryLineId: 'l1', quantity: 2 }],
				version: 3,
			},
		},
		fill: (page) => {
			page.entry.set(entry as never);
			page.locationId.set('loc_1');
			page.rows.set([{ line: pieces as never, quantity: '1' }]);
		},
	}),
	form({
		name: 'a fixed asset',
		read: 'accounts/assets/one',
		save: '#asset_save',
		saved: { url: 'accounts/assets/one', body: { name: 'Billing counter', reference: 'Bill 77', version: 4 } },
		asks: 'accounts/assets/one/dispose/preview',
		type: AssetFormPage,
		answers: {
			...books,
			'accounts/assets/categories': { categories: [], residualPercent: 5 },
			'accounts/assets/one': {
				id: 'one',
				tag: 'FA-0001',
				name: 'Billing counter',
				categoryKey: 'furniture',
				locationId: 'loc_1',
				costINR: 50_000,
				putToUseOn: '2026-04-10',
				method: 'slm',
				lifeMonths: 120,
				residualINR: 2_500,
				run: 'monthly',
				taxRatePct: 10,
				inputGst: 'claimed',
				reference: 'Bill 77',
				status: 'active',
				accumulatedPaise: 0,
				depreciatedThrough: null,
				charges: [],
				disposal: null,
				disposalRuns: 0,
				cancellation: null,
				assetLedgerId: 'led_fa',
				acquisitionVoucherId: null,
				version: 4,
			},
		},
		fill: (page) => {
			page.name.set('Counter');
			page.locationId.set('loc_1');
			page.cost.set(9);
			page.putToUseOn.set('2026-12-30');
		},
	}),
	form({
		name: 'a saved report',
		read: 'accounts/reports/saved/one',
		save: '#report_save',
		saved: {
			url: 'accounts/reports/saved/one',
			body: { name: 'Sales by city', folder: 'Sales', spec: { columns: ['city'] }, version: 0 },
		},
		asks: 'accounts/reports/run',
		type: ReportBuilderPage,
		with: { providers: [roles] },
		answers: {
			...TODAY,
			'insights/access': { tabs: [] },
			'accounts/reports/catalogue': { invoices: [{ key: 'city', type: 'text', summable: false }] },
			'POST accounts/reports/run': { columns: [], rows: [], totals: [], count: 0, truncated: false },
			'accounts/reports/saved/one': {
				id: 'one',
				name: 'Sales by city',
				folder: 'Sales',
				spec: { dataset: 'invoices', columns: ['city'], filters: [], groupBy: [], totals: [], sort: null },
				periodPreset: 'last_month',
				from: '2026-11-01',
				to: '2026-11-30',
				openTo: 'everyone',
				roleIds: [],
				createdBy: 'me',
				version: 0,
			},
		},
		fill: (page) => {
			page.name.set('Another');
			page.folder.set('Sales');
			page.columns.set(['city']);
			// The pop-up asks for the name, then saves.
			page.openSave = () => void page.save();
		},
	}),
]);

let shop: ShopAnswers;
beforeEach(() => {
	vi.useFakeTimers();
	shop = new ShopAnswers();
});
afterEach(() => {
	vi.useRealTimers();
});

it('a voucher posted while its draft can’t be read is not sent, so the draft nobody saw is not removed', async () => {
	shop.refuses.set('accounts/vouchers/drafts/one', 500);
	let steps: Promise<void>[] = [];
	await openPage(shop, {
		type: VoucherFormPage,
		with: { id: undefined, params: { draftId: 'one' } },
		answers: books,
		open: (page) => {
			typedVoucher(page);
			// Pressed all the same, as a key held down while the page changes would.
			steps = [page.post(), page.saveDraft()];
		},
	});
	await Promise.all(steps);
	expect(shop.sent).toEqual([]);
});

/** What a page is headed, and what it says of the record in plain words. */
const headed = (el: HTMLElement) => el.querySelector('h5')?.textContent?.replace(/\s+/g, ' ').trim();
const inWords = (el: HTMLElement) => [...el.querySelectorAll('ul.small li, .srb-words')].length;

it.each([
	{
		on: 'a coupon',
		type: CouponBuilder,
		read: 'coupons/one',
		saved: coupon,
		as: 'edit_coupon',
		then: 'WEDDING15 · Wedding season',
	},
	{ on: 'a zone', type: ZoneEditor, read: 'zones/one', saved: zone, as: 'zone_edit_title', then: 'zone_edit_title' },
])('$on on its way is not called a new one, nor described in plain words', async ({ type, read, saved, as, then }) => {
	shop.late.set(read, 60_000);
	const { el, settle } = await openPage<unknown>(shop, { type, answers: { ...TODAY, [read]: saved } });
	expect([headed(el), inWords(el)]).toEqual([as, 0]);
	await settle(61_000);
	expect([headed(el), inWords(el) > 0]).toEqual([then, true]);
});

it('a copy of a coupon that can’t be read is not a blank coupon either', async () => {
	shop.refuses.set('coupons/one', 500);
	let page: CouponBuilder | undefined;
	const { el, settle } = await openPage(shop, {
		type: CouponBuilder,
		with: { id: undefined, query: { from: 'one' } },
		answers: { ...TODAY, 'coupons/one': coupon },
		open: (one) => (page = one),
	});
	expect([!!el.querySelector('app-read-failed'), headed(el), page?.canSave()]).toEqual([true, undefined, false]);
	shop.refuses.clear();
	el.querySelector<HTMLButtonElement>('app-read-failed button')?.click();
	await settle();
	expect([headed(el), page?.draft()]).toEqual([
		'cpn_new',
		expect.objectContaining({ code: '', title: 'Wedding season', value: 15, enabled: false }),
	]);
});

it.each([
	{ on: 'a purchase return', type: ReturnForm, read: 'purchase-returns/one', as: 'edit_purchase_return' },
	{ on: 'a fixed asset', type: AssetFormPage, read: 'accounts/assets/one', as: 'assets_title' },
])('$on on its way or unreadable is not headed as a new one', async ({ type, read, as }) => {
	shop.late.set(read, 60_000);
	const page = { type, answers: books };
	expect(headed((await openPage<unknown>(shop, page)).el)).toBe(as);
	shop.refuses.set(read, 500);
	const { el, settle } = await openPage<unknown>(shop, page);
	await settle(10_000);
	expect([...el.querySelectorAll('h5')].map((one) => one.textContent?.trim())).toEqual([as]);
});

it('Edit role’s summary has no figures, nobody and nothing until the role is read', async () => {
	const summary = async (refused = '') => {
		if (refused) shop.refuses.set(refused, 500);
		const form = await openPage(shop, {
			type: RolePage,
			with: {
				inputs: { mode: 'edit' },
				providers: [valuesShown, roles, { provide: AdminUsersGateway, useClass: HttpAdminUsersGateway }],
			},
			answers: { roles: { items: [manager] }, users: { items: [], meta: { total: 0 } } },
		});
		const said = () =>
			[form.el.querySelector('#role_summary .alert'), ...form.el.querySelectorAll('#role_summary li')].map(
				(one) => one?.textContent?.replace(/\s+/g, ' ').trim(),
			);
		return { said, settle: form.settle };
	};
	const places = 'user_loc_title ur_role_places_per_person';
	shop.late.set('roles', 60_000);
	const { said, settle } = await summary();
	expect(said()).toEqual(['ur_sum_counts — —', 'ur_people', places, 'ur_needs_care']);
	await settle(61_000);
	expect(said()).toEqual(['ur_sum_counts 1 1', 'ur_people ur_role_nobody', places, 'ur_needs_care ur_none']);
	shop.late.clear();
	expect((await summary('users')).said()[1]).toBe('ur_people —');
});

it('where a person works is changed only once their own marks are read', async () => {
	const at = 'locations/users/one';
	const opening = {
		type: PersonPlaces,
		with: {
			inputs: {
				userId: 'one',
				giver: { userId: 'me', administrator: true, level: 'admin', permissions: [], reach: null, ready: true },
			},
		},
		answers: {
			locations: [PLACE, { ...PLACE, id: 'loc_2', name: 'Second shop' }],
			[at]: { worksAt: ['loc_1'], looksAt: ['loc_2'], homeLocationId: 'loc_1', everyPlace: 'none' },
		},
		// Everything marked at once: nothing of it holds while the marks they have aren't there.
		open: (page: PersonPlaces) => {
			page.mark('loc_2', 'work');
			page.home('loc_2');
			page.answer('work');
		},
	} as const;
	shop.refuses.set(at, 500);
	const { el, settle } = await openPage(shop, opening);
	const boxes = () =>
		[...el.querySelectorAll<HTMLInputElement | HTMLSelectElement>('input, select')].map((box) => box.disabled);
	expect([!!el.querySelector('app-read-failed'), boxes()]).toEqual([true, []]);

	shop.refuses.clear();
	shop.late.set(at, 60_000);
	el.querySelector<HTMLButtonElement>('app-read-failed button')?.click();
	await settle();
	expect(boxes()).toEqual([true, true, true, true, true]);
	await settle(61_000);
	expect(el.querySelector<HTMLInputElement>('#person_places_every_none')?.checked).toBe(true);
	expect(boxes()).toEqual([false, false, false, false, false, false]);
});
