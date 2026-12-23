import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * Brief 26 B10 and NC (owner, 5 Dec 2026): which admin fields carry the capitals rule. Names of people and businesses
 * carry the names rule (`appTitleCase`); address lines (building, street, area, landmark, city) the address mode
 * (`appTitleCase="address"`); email, PIN, GSTIN and phone fields carry none.
 */

const APP = resolve(__dirname, '../..');
const NAME = 'name';
const ADDRESS = 'address';

/** Each template, and in it each field (a text unique to its tag) with the rule it carries. */
const FIELDS: Record<string, [string, typeof NAME | typeof ADDRESS][]> = {
	'features/payroll/employees-page.html': [['id="emp_name"', NAME]],
	'features/account/account.html': [['formControlName="displayName"', NAME]],
	'features/auth/accept-invite/accept-invite.html': [['formControlName="displayName"', NAME]],
	'features/purchasing/supplier/supplier-form.html': [
		['id="supplier_legal_name"', NAME],
		['id="supplier_short_name"', NAME],
		['id="supplier_contact"', NAME],
		['id="supplier_line"', ADDRESS],
		['id="supplier_city"', ADDRESS],
	],
	'features/setting/company/company-profile.html': [
		['id="co_legal"', NAME],
		['id="co_trade"', NAME],
		['id="co_prop_name"', NAME],
		['[ngModel]="b.tradeName"', NAME],
		['[ngModel]="p.name"', NAME],
		['[ngModel]="d.name"', NAME],
		['[ngModel]="h.name"', NAME],
		['id="co_nominee"', NAME],
	],
	'features/setting/company/gst-registrations.html': [
		['id="gst_legal"', NAME],
		['id="gst_trade"', NAME],
	],
	'features/setting/shop-details/shop-details.html': [
		['id="shop_legal_name"', NAME],
		['id="shop_trade_name"', NAME],
		['id="shop_address"', ADDRESS],
		['id="shop_city"', ADDRESS],
	],
	'features/setting/locations/location-form.html': [
		['id="location_address"', ADDRESS],
		['id="location_city"', ADDRESS],
	],
	'features/setting/stores/form-store-location/form-store-location.html': [
		['formControlName="address"', ADDRESS],
		['formControlName="landmark"', ADDRESS],
	],
	// Picture 12: the counter's buyer is Create order's buyer card; "+ Add customer" there takes the name.
	'features/order/create-order/order-buyer-card.html': [['id="counter_address"', ADDRESS]],
	'features/order/create-order/counter-customer-popup.ts': [['id="counter_customer_name"', NAME]],
	'features/accounts/banks/bank-form.html': [['id="bank_holder"', NAME]],
	'features/cash/petty-popup.html': [['id="petty_supplier"', NAME]],
	'features/setting/document-formats/format-builder/signature-panel.html': [['id="docf_sig_name"', NAME]],
	'features/order/details/order-status-popup.html': [['id="ship_courier"', NAME]],
	'features/order/details/order-edoc-popup.html': [['id="edoc_transporter"', NAME]],
	'features/customer/form-customer/form-customer.html': [
		['formControlName="displayName"', NAME],
		['id="address_fullName"', NAME],
		['id="address_line1"', ADDRESS],
		['id="address_line2"', ADDRESS],
		['id="address_city"', ADDRESS],
	],
	'features/business/business-form.html': [
		['id="biz_legal_name"', NAME],
		['id="biz_trade_name"', NAME],
		['id="biz_line"', ADDRESS],
		['formControlName="city"', ADDRESS],
	],
	'features/order/checkout/order-checkout.html': [
		['id="inv_ck_name"', NAME],
		['id="inv_ck_street"', ADDRESS],
		['id="inv_ck_city"', ADDRESS],
	],
	'features/order/details/order-invoice-address-popup.html': [
		['id="inv_name"', NAME],
		['id="inv_street"', ADDRESS],
		['id="inv_city"', ADDRESS],
	],
	'shared/ui/postal-address-form/postal-address-form.html': [
		[`[id]="id + '_name'"`, NAME],
		[`[id]="id + '_line1'"`, ADDRESS],
		[`[id]="id + '_line2'"`, ADDRESS],
		[`[id]="id + '_landmark'"`, ADDRESS],
		[`[id]="id + '_city'"`, ADDRESS],
	],
};

/** The input and text area tags of a template. */
function fieldsOf(file: string): string[] {
	return readFileSync(resolve(APP, file), 'utf8').match(/<(input|textarea)\b[^>]*>/g) ?? [];
}

function ruleOf(tag: string): typeof NAME | typeof ADDRESS | null {
	if (/\bappTitleCase="address"/.test(tag)) return ADDRESS;
	return /\bappTitleCase\b/.test(tag) ? NAME : null;
}

describe('the admin fields that carry the capitals rule (B10, NC)', () => {
	it('gives every person or business name the names rule and every address line the address mode', () => {
		for (const [file, fields] of Object.entries(FIELDS)) {
			const tags = fieldsOf(file);
			for (const [anchor, rule] of fields) {
				const found = tags.filter((tag) => tag.includes(anchor));
				expect(found, `${file} ${anchor}`).toHaveLength(1);
				expect(ruleOf(found[0] ?? ''), `${file} ${anchor}`).toBe(rule);
			}
		}
	});

	it('never puts it on an email, PIN, GSTIN or phone field of those forms', () => {
		const never = /email|postal|pin\b|pinCode|_pin|gstin|phone|mobile|calling/i;
		const marked = Object.keys(FIELDS).flatMap((file) =>
			fieldsOf(file).filter((tag) => never.test(tag) && ruleOf(tag) !== null),
		);
		expect(marked).toEqual([]);
	});
});
