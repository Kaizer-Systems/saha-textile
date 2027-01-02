import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { PriceZone, ZoneRule } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { ZonesService } from '../src/orders-setup/zones.service';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('setup_problem_', 'pur_problem_');

const percent = { kind: 'percentOffBase', base: 'regularSelling', percent: 20 } as const;
/** Two quantity breaks at the same quantity: a mistake the builder names. */
const doubled = ZoneRule.parse({
	id: 'r_twice',
	scope: { tier: 'allProducts' },
	price: {
		kind: 'quantityBreaks',
		breaks: [
			{ minQuantity: 5, formula: percent },
			{ minQuantity: 5, formula: percent },
		],
	},
});
const fine = ZoneRule.parse({ id: 'r_fine', scope: { tier: 'allProducts' }, price: percent });
const zone = (over: Record<string, unknown> = {}) =>
	PriceZone.parse({
		id: 'zone_w',
		code: 'WHOLESALE',
		name: 'Wholesale',
		status: 'draft',
		rules: [fine],
		...over,
	});

function setup(stored: PriceZone | null, options: { inUse?: number; save?: () => Promise<never> } = {}) {
	const zones = {
		findById: async () => stored,
		save: options.save ?? vi.fn(async (row: PriceZone) => row),
		delete: vi.fn(async () => undefined),
	};
	const service = new ZonesService(zones as never, { countByZone: async () => options.inUse ?? 0 } as never);
	return { service, zones };
}
const write = (over: Record<string, unknown> = {}) =>
	({ code: 'WHOLESALE', name: 'Wholesale', description: '', rules: [fine], revision: 0, ...over }) as never;

describe('price zones: the remaining cases', () => {
	it('refuses a zone that does not exist', async () => {
		const refused = await setup(null)
			.service.get('zone_x')
			.catch((error: unknown) => error);
		expect(refused).toBeInstanceOf(NotFoundException);
		expect(refused).toMatchObject({ response: { issues: [{ code: 'zone_not_found' }] } });
	});

	it('keeps the code it was made with, whatever a request written by hand says', async () => {
		const { service, zones } = setup(zone());
		await expect(service.update('zone_w', write({ code: 'TRADE', name: 'Trade' }), null)).rejects.toMatchObject({
			status: 409,
			response: { issues: [{ code: 'zone_code_fixed', path: 'code', params: { code: 'WHOLESALE' } }] },
		});
		expect(zones.save).not.toHaveBeenCalled();
		expect(await service.update('zone_w', write({ name: 'Trade' }), null)).toMatchObject({
			code: 'WHOLESALE',
			name: 'Trade',
		});
	});

	it('needs the revision that was edited, and keeps a live zone free of mistakes', async () => {
		await expect(
			setup(zone()).service.update('zone_w', write({ revision: undefined }), null),
		).rejects.toBeInstanceOf(BadRequestException);
		await expect(
			setup(zone({ status: 'live' })).service.update('zone_w', write({ rules: [doubled] }), null, true),
		).rejects.toMatchObject({
			response: {
				issues: [
					{
						code: 'zone_rule_problems',
						params: { rule: 'r_twice', problem: 'breaks_out_of_order', mistakes: 1 },
					},
				],
			},
		});
		const draft = await setup(zone()).service.update('zone_w', write({ rules: [doubled] }), 'adm_1', true);
		expect(draft.rules).toHaveLength(1);
	});

	it('lets a zone be renamed without the cost permission while its rules on the cost stay as saved', async () => {
		const onCost = ZoneRule.parse({
			id: 'r_cost',
			scope: { tier: 'allProducts' },
			price: { kind: 'percentAboveCost', percent: 12 },
		});
		const stored = zone({ rules: [onCost], version: 3 });
		const renamed = await setup(stored).service.update(
			'zone_w',
			write({ name: 'Wholesale north', rules: [onCost] }),
			null,
		);
		expect(renamed).toMatchObject({ name: 'Wholesale north', version: 3 });
		await expect(
			setup(stored).service.update('zone_w', write({ rules: [onCost, fine] }), null),
		).rejects.toMatchObject({ response: { issues: [{ code: 'cost_permission_needed' }] } });
	});

	it('refuses a status change for RETAIL, and takes a zone back to draft without checking its rules', async () => {
		await expect(
			setup(zone({ system: true })).service.setStatus('zone_w', 'draft', 0, null),
		).rejects.toBeInstanceOf(ConflictException);
		const { service, zones } = setup(zone({ status: 'live', rules: [doubled] }));
		await service.setStatus('zone_w', 'draft', 0, 'adm_1');
		expect(zones.save).toHaveBeenCalledWith(expect.objectContaining({ status: 'draft' }), 0);
	});

	it('deletes a zone no business uses, and refuses one still in use', async () => {
		await expect(setup(zone(), { inUse: 2 }).service.remove('zone_w', null)).rejects.toMatchObject({
			response: { issues: [{ code: 'zone_in_use' }] },
		});
		const { service, zones } = setup(zone());
		await service.remove('zone_w', 'adm_1');
		expect(zones.delete).toHaveBeenCalledWith('zone_w');
	});

	it('says plainly when the code is taken, and lets other save failures through', async () => {
		const taken = setup(null, {
			save: async () => Promise.reject(Object.assign(new Error('dup'), { code: 11000 })),
		});
		await expect(taken.service.create(write(), null)).rejects.toMatchObject({
			response: { issues: [{ code: 'zone_code_taken', params: { code: 'WHOLESALE' } }] },
		});
		const broken = setup(null, { save: async () => Promise.reject(new Error('database down')) });
		await expect(broken.service.create(write(), null)).rejects.toThrow('database down');
	});
});
