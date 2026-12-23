import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * Brief 26 B10 and NC (owner, 5 Dec 2026): which shop fields carry the capitals rule. Names of people and businesses
 * get the names rule, address lines (street, landmark, city) the address mode, and each asks a phone's keyboard to
 * start every word with a capital; email, PIN, GSTIN and phone fields carry none.
 */

const APP = resolve(__dirname, '../..');

/** The input and text area tags of a template. */
const fieldsOf = (file: string): string[] =>
	readFileSync(resolve(APP, file), 'utf8').match(/<(input|textarea)\b[^>]*>/g) ?? [];
const tagWith = (file: string, anchor: string): string => {
	const found = fieldsOf(file).filter((tag) => tag.includes(anchor));
	expect(found, `${file} ${anchor}`).toHaveLength(1);
	return found[0] ?? '';
};

/** The shop's reactive forms, through the shop's own `appTitleCase` directive (names only). */
const DIRECTIVE: [string, string][] = [
	['features/auth/register/register.html', 'formControlName="name"'],
	['features/page/contact-us/contact-us.html', 'id="fullname"'],
	['shared/ui/modal/edit-profile-modal/edit-profile-modal.html', 'formControlName="name"'],
	['shared/ui/modal/question-modal/question-modal.html', 'id="askerName"'],
	['features/account/bank-details/bank-details.html', 'id="bank_holder_name"'],
];

/** The address form and the checkout, through their own handlers when the field is left. */
const ADDRESS_FORM = 'shared/ui/shop-address-form/shop-address-form.html';
const CHECKOUT = 'features/shop/checkout/checkout.html';
const HANDLED: [string, string, string][] = [
	[ADDRESS_FORM, `[id]="id + '_name'"`, `(blur)="capitalise('fullName')"`],
	[ADDRESS_FORM, `[id]="id + '_line1'"`, `(blur)="capitalise('line1')"`],
	[ADDRESS_FORM, `[id]="id + '_landmark'"`, `(blur)="capitalise('landmark')"`],
	[ADDRESS_FORM, `[id]="id + '_city'"`, `(blur)="capitalise('city')"`],
	[CHECKOUT, 'id="chk_business_name"', 'businessName.set(titleCase('],
	[CHECKOUT, 'id="chk_india_name"', `setIndia('fullName', titleCase(`],
	[CHECKOUT, 'id="chk_india_street"', `setIndia('line1', addressCase(`],
	[CHECKOUT, 'id="chk_india_city"', `setIndia('city', addressCase(`],
];

describe('the shop fields that carry the capitals rule (B10, NC)', () => {
	it('gives the names of the shop’s other forms the names rule through the directive', () => {
		for (const [file, anchor] of DIRECTIVE) {
			const tag = tagWith(file, anchor);
			expect(tag, `${file} ${anchor}`).toMatch(/\sappTitleCase\s/);
			expect(tag, `${file} ${anchor}`).not.toContain('appTitleCase="');
		}
	});

	it('runs the names rule or the address mode when a checkout or address field is left, with the phone hint', () => {
		for (const [file, anchor, handler] of HANDLED) {
			const tag = tagWith(file, anchor);
			expect(tag, `${file} ${anchor}`).toContain(handler);
			expect(tag, `${file} ${anchor}`).toContain('autocapitalize="words"');
		}
	});

	it('never puts it on an email, PIN, GSTIN or phone field of those forms', () => {
		const never = /email|postal|pin\b|_pin|gstin|phone|mobile|business_number/i;
		const files = [...DIRECTIVE.map(([file]) => file), ADDRESS_FORM, CHECKOUT];
		const marked = files.flatMap((file) =>
			fieldsOf(file).filter(
				(tag) =>
					never.test(tag) && /appTitleCase|autocapitalize|titleCase\(|addressCase\(|capitalise\(/.test(tag),
			),
		);
		expect(marked).toEqual([]);
	});
});
