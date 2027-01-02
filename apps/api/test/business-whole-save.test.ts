import { ForbiddenException } from '@nestjs/common';
import {
	type AuditLog,
	type Business,
	BusinessCreate,
	BusinessWrite,
	type SavedAddressRow,
	ShopDetails,
} from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { BusinessesService, type SentWithBusiness } from '../src/orders-setup/businesses.service';
import { AdminBusinessesController } from '../src/orders-setup/orders-setup.controller';
import { refusalsInWords } from './refusals-in-words';

import type { AuthenticatedPrincipal } from '../src/auth/session.guard';

/** The business form saves the business, its standing, its set-off setting and a new one's addresses in one press. */
refusalsInWords('setup_problem_', 'pur_problem_', 'biz_');

const FORM = {
	legalName: 'Nandini Boutique LLP',
	businessType: 'other',
	kind: 'unregistered',
	stateCode: '19',
	registeredAddress: { line: '1 Road', city: 'Kolkata', pin: '700001' },
	sellsToUs: false,
	customer: { zoneId: 'zone_retail', creditLimitINR: 0, creditDays: 0 },
};
const AGREEMENT = {
	mode: 'agreement',
	reference: 'STS/1',
	signedOn: '2026-04-01',
	validUntil: '2027-03-31',
	mediaId: 'med_1',
} as const;
const ON_HOLD = { standing: 'creditOnHold', reason: 'Two bills late' } as const;
const form = (over: object = {}) => BusinessWrite.parse({ ...FORM, ...over });
const SELLER = { customer: null, sellsToUs: true, supplier: { paymentTermsDays: 15 } };
const addressOf = (id: string, over: object = {}) =>
	({
		id,
		label: id,
		isDefault: false,
		fullName: 'Nandini Pal',
		line1: '12 Market Road',
		city: 'Kolkata',
		state: 'West Bengal',
		postalCode: '700001',
		country: 'IN',
		...over,
	}) as unknown as SavedAddressRow;

function desk({ setOffOn = true } = {}) {
	let stored: Business | null = null;
	const rows: AuditLog[] = [];
	const revisions: (number | null)[] = [];
	const check = vi.fn(async (_rule: string, _day: string, _how: { path: string }) => null);
	const service = new BusinessesService(
		{
			findById: async () => stored,
			save: async (next: Business, revision: number | null) => {
				revisions.push(revision);
				stored = { ...next, revision: (revision ?? 0) + 1 };
				return stored;
			},
		} as never,
		{} as never,
		{ findById: async (id: string) => ({ id, status: 'live' }) } as never,
		{ withTransaction: (work: (context: object) => Promise<unknown>) => work({}) } as never,
		{} as never,
		{ append: async (row: AuditLog) => void rows.push(row) } as never,
		null,
		null,
		null,
		{ get: async () => ShopDetails.parse({ legalName: 'Saha Textile', address: '', gstin: '19AAPFU0939F1ZS' }) },
		{ get: async () => ({ business: { legalName: 'Saha Textile', gstin: null, addressLines: [] } }) } as never,
		{ getFeatures: async () => ({ on: { business_set_off: setOffOn } }) } as never,
		null,
		{ check } as never,
	);
	return {
		check,
		revisions,
		rows,
		lines: () => rows.map(({ action }) => action),
		create: (over: object = {}, sent: SentWithBusiness = {}) =>
			service.create(form(over), 'adm_1', true, true, sent),
		update: (id: string, over: object) => service.update(id, form(over), 'adm_1', true, true),
		setSetOff: (id: string, over: object) =>
			service.setSetOff(id, { ...AGREEMENT, revision: 1, ...over } as never, 'adm_1'),
		stored: () => stored,
	};
}

describe('a business saved with everything its form holds', () => {
	it('takes the standing, the set-off setting and the addresses of a new one, each with its line in the edit log', async () => {
		const d = desk();
		const addresses = [addressOf('adr_a'), addressOf('adr_b', { isDefault: true })];
		const saved = await d.create({ standing: ON_HOLD, setOff: AGREEMENT }, { addresses });
		expect(saved).toMatchObject({
			legalName: 'Nandini Boutique LLP',
			roles: { customer: { standing: 'creditOnHold', standingReason: 'Two bills late', standingBy: 'adm_1' } },
			setOff: AGREEMENT,
			revision: 3,
		});
		expect(saved.addresses.map(({ id, isDefault }) => [id, isDefault])).toEqual([
			['adr_a', false],
			['adr_b', true],
		]);
		expect(d.lines()).toEqual([
			'business.create',
			'business.update',
			'business.update',
			'business.standing',
			'business.setoff_setting',
		]);
		const added = d.rows.slice(1, 3).map(({ diffs }) => JSON.stringify(diffs));
		expect([added[0]?.includes('adr_b'), added[1]?.includes('adr_b')]).toEqual([false, true]);
		expect(d.stored()).toEqual(saved);
	});

	it('makes the first address the default when none is marked, and is as before without the parts', async () => {
		const d = desk();
		const saved = await d.create({}, { addresses: [addressOf('adr_a'), addressOf('adr_b')] });
		expect(saved.addresses.map(({ isDefault }) => isDefault)).toEqual([true, false]);
		const plain = desk();
		expect(await plain.create()).toMatchObject({ addresses: [], setOff: { mode: 'never' }, revision: 1 });
		expect(plain.lines()).toEqual(['business.create']);
	});

	it('changes the standing and the set-off setting over the copy the form was filled from', async () => {
		const d = desk();
		const { id } = await d.create();
		const saved = await d.update(id, { revision: 1, standing: ON_HOLD, setOff: AGREEMENT });
		expect(saved).toMatchObject({
			roles: { customer: { standing: 'creditOnHold' } },
			setOff: AGREEMENT,
			revision: 4,
		});
		expect(d.revisions).toEqual([null, 1, 2, 3]);
		expect(d.lines().slice(1)).toEqual(['business.update', 'business.standing', 'business.setoff_setting']);
	});

	it('refuses the older copy before anything is judged', async () => {
		const d = desk({ setOffOn: false });
		const { id } = await d.create();
		await expect(d.update(id, { revision: 0, setOff: AGREEMENT })).rejects.toMatchObject({
			response: { issues: [{ code: 'stale_revision' }] },
		});
		expect(d.revisions).toHaveLength(1);
	});

	it('names the box of the set-off setting a refusal is about: by its place in the form, or alone on its own route', async () => {
		const off = desk({ setOffOn: false });
		const refused = (path: string) => ({ response: { issues: [{ code: 'setoff_switched_off', path }] } });
		await expect(off.create({ setOff: AGREEMENT })).rejects.toMatchObject(refused('setOff.mode'));
		expect(off.stored()).toBeNull();
		const { id } = await off.create();
		await expect(off.update(id, { revision: 1, setOff: AGREEMENT })).rejects.toMatchObject(refused('setOff.mode'));
		await expect(off.setSetOff(id, {})).rejects.toMatchObject(refused('mode'));
		const on = desk();
		const asked = () => on.check.mock.calls.splice(0).map(([rule, , { path }]) => [rule, path] as const);
		const made = await on.create({ setOff: AGREEMENT });
		expect(asked()).toEqual([
			['businessAgreement.signedOn', 'setOff.signedOn'],
			['businessAgreement.validUntil', 'setOff.validUntil'],
		]);
		await on.setSetOff(made.id, { validUntil: null, revision: made.revision });
		expect(asked()).toEqual([['businessAgreement.signedOn', 'signedOn']]);
	});

	it('takes an agreement off though set-off is switched off, and no standing for one that does not buy from us', async () => {
		const d = desk({ setOffOn: false });
		const { id } = await d.create();
		expect(await d.update(id, { revision: 1, setOff: { mode: 'never' } })).toMatchObject({
			setOff: { mode: 'never' },
		});
		await expect(d.update(id, { ...SELLER, revision: 3, standing: ON_HOLD })).rejects.toMatchObject({
			response: { issues: [{ code: 'not_a_customer', path: 'standing' }] },
		});
	});
});

describe('the business form’s two requests', () => {
	const person = (...permissions: string[]) =>
		({ userId: 'adm_1', permissions }) as unknown as AuthenticatedPrincipal;
	function counter() {
		const businesses = { create: vi.fn(async () => 'made'), update: vi.fn(async () => 'saved') };
		const book = { checkedList: vi.fn(async (typed: object[]) => typed.map((row) => ({ ...row, id: 'adr_1' }))) };
		const controller = new AdminBusinessesController(businesses as never, book as never);
		const body = (over: object) => BusinessCreate.parse({ ...FORM, ...over });
		return { businesses, book, controller, body };
	}
	const TYPED = {
		label: 'Shop',
		fullName: 'Nandini Pal',
		line1: '12 Market Road',
		city: 'Kolkata',
		state: 'West Bengal',
		postalCode: '700001',
		countryCode: 'IN',
		mobile: { countryCallingCode: '91', number: '9830012345' },
	};

	it('sends a new business on with its parts and its checked addresses, for those who may save each', async () => {
		const { businesses, book, controller, body } = counter();
		const everyone = person('business.edit', 'business.hold', 'business.settle', 'business.credit');
		const sent = body({ standing: ON_HOLD, setOff: AGREEMENT, addresses: [TYPED] });
		expect(await controller.create(sent, everyone)).toBe('made');
		const { addresses, ...business } = sent;
		expect(book.checkedList).toHaveBeenCalledExactlyOnceWith(addresses);
		expect(businesses.create).toHaveBeenCalledExactlyOnceWith(business, 'adm_1', false, true, {
			principal: everyone,
			addresses: [expect.objectContaining({ id: 'adr_1', label: 'Shop' })],
		});
		await controller.create(body({}), person());
		expect(businesses.create).toHaveBeenLastCalledWith(body({}), 'adm_1', false, false, {
			principal: person(),
			addresses: [],
		});
		expect(await controller.update('biz_1', form({ revision: 1, setOff: AGREEMENT }), everyone)).toBe('saved');
		expect(businesses.update).toHaveBeenCalledExactlyOnceWith(
			'biz_1',
			form({ revision: 1, setOff: AGREEMENT }),
			'adm_1',
			false,
			true,
			{ principal: everyone },
		);
	});

	it('refuses the whole save when one part needs a permission the person has not got', async () => {
		const { businesses, controller, body } = counter();
		const all = ['business.edit', 'business.hold', 'business.settle'];
		const without = (code: string) => person(...all.filter((one) => one !== code));
		const parts = [
			['business.hold', { standing: ON_HOLD }],
			['business.settle', { setOff: { mode: 'never' } }],
			['business.edit', { addresses: [TYPED] }],
		] as const;
		for (const [code, part] of parts)
			await expect(controller.create(body(part), without(code)), code).rejects.toBeInstanceOf(ForbiddenException);
		for (const [code, part] of parts.slice(0, 2))
			expect(() => controller.update('biz_1', form({ revision: 1, ...part }), without(code)), code).toThrow(
				ForbiddenException,
			);
		expect(() => controller.update('biz_1', form({ revision: 1, standing: ON_HOLD }))).toThrow(ForbiddenException);
		expect([businesses.create.mock.calls, businesses.update.mock.calls]).toEqual([[], []]);
	});
});
