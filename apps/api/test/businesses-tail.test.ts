import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';

import { BusinessesService } from '../src/orders-setup/businesses.service';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('setup_problem_', 'pur_problem_');

const write = {
	legalName: 'Nila Traders',
	tradeName: 'Nila',
	businessType: 'proprietorship' as const,
	gstin: null,
	pan: null,
	stateCode: '99',
	registeredAddress: { line: '1 Road', city: 'Kolkata', pin: '700001' },
	contacts: [{ name: 'Rina', email: null, mobile: null, isAccounts: false }],
	sellsToUs: false,
	customer: null,
	notes: null,
	active: true,
};

const customerRole = {
	zoneId: 'zone_retail',
	creditLimitINR: 50_000,
	creditDays: 15,
	standing: 'active',
	standingReason: null,
	standingBy: null,
	standingAt: null,
};

interface Setup {
	zones?: Array<Record<string, unknown>>;
	/** A zone deleted between the look at it and the step that gives it to a business. */
	goesMeanwhile?: string;
	stored?: Record<string, unknown> | null;
	rows?: { receivable: unknown[]; payable: unknown[] };
	found?: unknown[];
	/** It has purchase papers. */
	papers?: boolean;
}

function setup(options: Setup = {}) {
	let stored = options.stored === undefined ? null : options.stored;
	const appended: Array<Record<string, unknown>> = [];
	const zones = options.zones ?? [
		{ id: 'zone_retail', code: 'RETAIL', name: 'Retail', status: 'live' },
		{ id: 'zone_w', code: 'W', name: 'Wholesale', status: 'live' },
		{ id: 'zone_old', code: 'OLD', name: 'Old', status: 'archived' },
	];
	const service = new BusinessesService(
		{
			save: async (business: Record<string, unknown>) => {
				stored = { ...business, revision: Number(business['revision'] ?? 0) + 1 };
				return stored;
			},
			findById: async () => stored,
			list: async () => ({
				items: [{ id: 'biz_1', legalName: 'Nila', roles: { supplier: false, customer: null }, active: true }],
				total: 1,
				counts: { customer: 1 },
			}),
			searchBuyers: async () => options.found ?? [],
			buyersByIds: async () => options.found ?? [],
		} as never,
		{
			balance: async () => 0,
			list: async (_id: string, side: 'receivable' | 'payable') => ({
				rows: (options.rows ?? { receivable: [], payable: [] })[side],
				total: 0,
				openingINR: 0,
			}),
			append: async (entry: Record<string, unknown>) => {
				appended.push(entry);
				return entry;
			},
			forDocument: async (documentId: string) =>
				Object.values(options.rows ?? {})
					.flat()
					.filter((row) => (row as { documentId: string }).documentId === documentId),
			findReversalOf: async (_businessId: string, id: string) =>
				appended.find((row) => row['reversalOf'] === id) ?? null,
		} as never,
		{
			findById: async (id: string) => zones.find((zone) => zone.id === id) ?? null,
			hold: async (id: string) => zones.some((zone) => zone.id === id && id !== options.goesMeanwhile),
			list: async () => zones,
		} as never,
		{ withTransaction: (work: (context: object) => Promise<unknown>) => work({ outer: false }) } as never,
		{
			issue: async (paper: { money?: string }) =>
				paper.money === 'businessAccount' ? 'RC/26-27/000002' : 'JV/26-27/000003',
		} as never,
		null,
		null,
		null,
		{ findByGstin: async () => null, hasDocuments: async () => options.papers ?? false } as never,
	);
	return { service, appended, current: () => stored };
}

describe('businesses: the last cases', () => {
	it('lists a business that sells nothing to us at nothing owed, and counts missing tabs as none', async () => {
		const page = await setup().service.list({ role: 'all', page: 1, pageSize: 10 } as never);
		expect(page.items[0]).toMatchObject({ weOweINR: 0, sellsToUs: false });
		expect(page.counts).toEqual({ all: 0, customer: 1, supplier: 0, both: 0, creditOnHold: 0, blocked: 0 });
	});

	it('answers "not found" for a business that does not exist', async () => {
		const refused = await setup()
			.service.get('biz_none')
			.catch((error: unknown) => error);
		expect(refused).toBeInstanceOf(NotFoundException);
		expect(refused).toMatchObject({ response: { issues: [{ code: 'business_not_found' }] } });
	});

	it('shows a buyer’s accounts phone, and a zone named Retail when no zone is known at all', async () => {
		const { service } = setup({
			zones: [],
			found: [
				{
					id: 'biz_1',
					legalName: 'Nila',
					tradeName: null,
					gstin: null,
					contacts: [{ isAccounts: true, mobile: { countryCallingCode: '91', number: '9830012345' } }],
					roles: { supplier: false, customer: customerRole },
				},
			],
		});
		expect(await service.searchBuyers('nila', 5)).toEqual([
			expect.objectContaining({
				phone: '+91 9830012345',
				zone: { id: 'zone_retail', code: 'RETAIL', name: 'Retail' },
			}),
		]);
	});

	it('names the businesses a form has saved as the picker does, and gives nothing else of them', async () => {
		const { service } = setup({
			found: [
				{
					id: 'biz_1',
					legalName: 'Nila Textiles Private Limited',
					tradeName: 'Nila',
					gstin: '19AAAAA0000A1ZZ',
				},
				{ id: 'biz_2', legalName: 'Loom House', tradeName: '' },
			],
		});
		expect(await service.buyerNames(['biz_1', 'biz_2', 'biz_gone'])).toEqual([
			{ id: 'biz_1', name: 'Nila' },
			{ id: 'biz_2', name: 'Loom House' },
		]);
	});

	it('creates a business that only we know about: no PAN, no state name, not a buyer', async () => {
		const { service } = setup();
		const created = await service.create(write as never, null, false, false);
		expect(created).toMatchObject({ pan: null, stateName: '', roles: { supplier: false, customer: null } });
	});

	it('turns a business into a buyer, in a new zone, with credit set by someone who may, or none otherwise', async () => {
		const { service } = setup({ stored: null });
		const made = await service.create(write as never, 'adm', true, true);
		const buyer = await service.update(
			made.id,
			{
				...write,
				revision: 1,
				stateCode: '98',
				customer: { zoneId: 'zone_w', creditLimitINR: 90_000, creditDays: 45 },
			} as never,
			'adm',
			true,
			true,
		);
		expect(buyer).toMatchObject({ stateName: '' });
		expect(buyer.roles.customer).toMatchObject({ zoneId: 'zone_w', creditLimitINR: 90_000, creditDays: 45 });
		const plain = setup({ stored: { ...made, roles: { supplier: false, customer: null } } });
		const noCredit = await plain.service.update(
			made.id,
			{
				...write,
				revision: 1,
				customer: { zoneId: 'zone_retail', creditLimitINR: 90_000, creditDays: 45 },
			} as never,
			'adm',
			false,
			false,
		);
		expect(noCredit.roles.customer).toMatchObject({ creditLimitINR: 0, creditDays: 0, standing: 'active' });
	});

	it('keeps a business with purchase papers marked "Sells to us", and names it', async () => {
		const seller = {
			id: 'biz_1',
			legalName: 'Nila Traders',
			roles: { supplier: true, customer: null },
			revision: 1,
		};
		const { service } = setup({ stored: seller, papers: true });
		await expect(
			service.update('biz_1', { ...write, revision: 1 } as never, 'adm', true, true),
		).rejects.toMatchObject({
			response: { issues: [{ code: 'supplier_has_documents', params: { business: 'Nila Traders' } }] },
		});
	});

	it('refuses a zone that does not exist or was archived', async () => {
		const { service } = setup();
		const buyer = { ...write, customer: { zoneId: 'zone_none', creditLimitINR: 0, creditDays: 0 } };
		await expect(service.create(buyer as never, 'adm', true, true)).rejects.toBeInstanceOf(BadRequestException);
		const archived = { ...write, customer: { zoneId: 'zone_old', creditLimitINR: 0, creditDays: 0 } };
		await expect(service.create(archived as never, 'adm', true, true)).rejects.toMatchObject({
			response: { issues: [{ code: 'zone_unknown' }] },
		});
	});

	it('refuses a zone that went after it was picked: for a new business, a changed one, and the zone’s own save', async () => {
		const buyer = { ...write, customer: { zoneId: 'zone_w', creditLimitINR: 0, creditDays: 0 } };
		const gone = { response: { issues: [{ code: 'zone_unknown', path: 'customer.zoneId' }] } };
		const added = setup({ goesMeanwhile: 'zone_w' });
		await expect(added.service.create(buyer as never, 'adm', true, true)).rejects.toMatchObject(gone);
		const stored = {
			...write,
			...{ id: 'biz_1', revision: 1, createdAt: '2026-11-01T00:00:00.000Z' },
			roles: { supplier: false, customer: { ...customerRole, zoneId: 'zone_retail' } },
		};
		const changed = setup({ goesMeanwhile: 'zone_w', stored });
		await expect(
			changed.service.update('biz_1', { ...buyer, revision: 1 } as never, 'adm', true, true),
		).rejects.toMatchObject(gone);
		await expect(changed.service.setZone('biz_1', 'zone_w', 'adm')).rejects.toMatchObject(gone);
	});

	it('takes receipts only from a buyer, inside the caller’s transaction when given, booked by "system" without a name', async () => {
		const seller = setup({ stored: { id: 'biz_1', roles: { supplier: true, customer: null } } });
		await expect(
			seller.service.recordReceipt('biz_1', { amountINR: 100, receivedOn: '2026-11-20' } as never, null),
		).rejects.toBeInstanceOf(ConflictException);
		const buyer = setup({ stored: { id: 'biz_1', roles: { supplier: false, customer: customerRole } } });
		const entry = await buyer.service.recordReceipt(
			'biz_1',
			{ amountINR: 100, receivedOn: '2026-11-20', method: 'upi', reference: 'UPI-100', note: null } as never,
			null,
			{ outer: true } as never,
		);
		expect(entry).toMatchObject({
			amountINR: -100,
			by: 'system',
			documentNumber: 'RC/26-27/000002',
			reference: 'UPI-100',
		});
	});
});
