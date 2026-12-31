// The calendar's own words are marked for $localize, which the app loads in main.ts.
import '@angular/localize/init';

import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { AdminRolesGateway } from '@core/admin-roles/admin-roles.gateway';
import { HttpAdminRolesGateway } from '@core/admin-roles/http-admin-roles.gateway';
import { AdminUsersGateway } from '@core/admin-users/admin-users.gateway';
import { HttpAdminUsersGateway } from '@core/admin-users/http-admin-users.gateway';
import { DateBox } from '@shared/ui/date-box/date-box';
import { ShopAnswers } from '@shared/ui/pick-box/saved-picks.testing';
import { TODAY, form, openPage, savesOnlyWhatWasRead } from '@shared/ui/read-failed/read-failed.testing';

import { BankFormPage } from './accounts/banks/bank-form';
import { ReportBuilderPage } from './accounts/reports/report-builder-page';
import { SelfInvoiceFormPage } from './accounts/self-invoice-form';
import { VoucherFormPage } from './accounts/voucher-form';
import { BusinessForm } from './business/business-form';
import { ExpenseBillFormPage, blankExpenseLine } from './purchasing/expense-bill/bill-form';
import { SupplierForm } from './purchasing/supplier/supplier-form';
import { RolePage } from './role/role-page/role-page';
import { LocationFormPage } from './setting/locations/location-form';
import { PersonPlaces } from './user/person-places/person-places';

/**
 * A form with an id in its address is filled from the record. While that isn't read its boxes are empty: what is typed
 * into them would be saved over the record, or entered beside it a second time.
 */

const PLACE = { id: 'loc_1', name: 'Barasat', shortCode: 'BAR', stateCode: '19', active: true, isDefault: true };
const roles = { provide: AdminRolesGateway, useClass: HttpAdminRolesGateway };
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
			roles: {
				items: [
					{
						id: 'one',
						key: 'manager',
						label: 'Manager',
						description: null,
						baseRole: 'staff',
						isSystem: false,
						permissions: ['tag.index'],
					},
				],
			},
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
