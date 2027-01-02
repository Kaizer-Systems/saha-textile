import { Supplier } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { HomeStateSuppliers } from '../src/purchasing/home-state-suppliers';
import { HOME_STATE_TURN } from '../src/purchasing/purchasing-support';

/** The tax type of each supplier follows the home State, in the step of the registration that moves it. */
const STEP = { session: 'the step' };
const supplier = (id: string, stateCode: string, taxType: Supplier['taxType'], kind: Supplier['kind'] = 'regular') =>
	({ id, legalName: id, kind, stateCode, taxType }) as Supplier;

function build(rows: Supplier[], name: string | null = 'Rina') {
	const order: string[] = [];
	const done =
		(what: string) =>
		async (..._with: unknown[]) =>
			void order.push(what);
	const list = vi.fn(async ({ page }: { page: number }) => {
		order.push('list');
		return { items: rows.slice((page - 1) * 200, page * 200), total: rows.length };
	});
	const suppliers = { list, save: vi.fn(done('save')) };
	const turns = { takeTurns: vi.fn(done('turn')) };
	const log = { append: vi.fn(done('line')) };
	const admins = {
		namesOf: vi.fn(async (ids: readonly string[]) => new Map(name ? ids.map((id) => [id, name]) : [])),
	};
	const service = new HomeStateSuppliers(suppliers as never, turns, log as never, admins);
	return { service, suppliers, turns, log, admins, order };
}

describe('the suppliers under a new home State', () => {
	const wb = supplier('sup_wb', '19', 'intra_state');
	const mh = supplier('sup_mh', '27', 'inter_state');
	const none = supplier('sup_up', '09', 'none', 'composition');

	it('change to the tax the two States give, after the turn was taken, with one line that names them', async () => {
		const { service, suppliers, turns, log, admins, order } = build([wb, mh, none]);
		await service.follow('19', '27', 'adm_1', STEP as never);
		expect(order).toEqual(['turn', 'list', 'save', 'save', 'line']);
		expect(turns.takeTurns).toHaveBeenCalledWith([HOME_STATE_TURN], null, STEP);
		expect(suppliers.list).toHaveBeenCalledWith(expect.anything(), expect.anything(), STEP);
		expect(suppliers.save).toHaveBeenCalledWith(
			expect.objectContaining({ id: 'sup_mh', taxType: 'intra_state' }),
			STEP,
		);
		expect(suppliers.save).toHaveBeenCalledWith(
			expect.objectContaining({ id: 'sup_wb', taxType: 'inter_state' }),
			STEP,
		);
		expect(admins.namesOf).toHaveBeenCalledWith(['adm_1'], STEP);
		expect(log.append).toHaveBeenCalledWith(
			expect.objectContaining({
				...{ action: 'shop_details.suppliers_retaxed', actorUserId: 'adm_1', entityId: 'shop' },
				metadata: {
					text: "Rina's new GSTIN moved the home State from West Bengal to Maharashtra: 1 supplier now charges CGST + SGST, 1 supplier now charges IGST. Draft entries take this on their next save; posted entries keep their tax.",
					toIntraState: ['sup_mh'],
					toInterState: ['sup_wb'],
				},
			}),
			STEP,
		);
	});

	it('say that a first GSTIN set the State, and that nobody is known by that name', async () => {
		const carried = supplier('sup_mh', '27', 'intra_state');
		const first = build([carried], null);
		await first.service.follow(null, '19', 'adm_gone', STEP as never);
		const text = () => JSON.stringify(first.log.append.mock.lastCall);
		expect(text()).toContain("Someone's new GSTIN set the home State to West Bengal: 0 suppliers now charge CGST");
		await first.service.follow('00', '19', null, STEP as never);
		expect(text()).toContain("Someone's new GSTIN moved the home State from 00 to West Bengal");
	});

	it('are left alone, without a line, where the new State gives each the tax it has', async () => {
		const { service, suppliers, log } = build([wb, none]);
		await service.follow(null, '19', 'adm_1', STEP as never);
		expect(suppliers.save).not.toHaveBeenCalled();
		expect(log.append).not.toHaveBeenCalled();
	});

	it('are all read, whatever their number', async () => {
		const many = Array.from({ length: 200 }, (_, at) =>
			at ? supplier(`sup_${at}`, '19', 'intra_state') : supplier('sup_0', '27', 'inter_state'),
		);
		const { service, suppliers } = build(many);
		const moves = await service.moves('27');
		expect(moves.toIntraState.map(({ id }) => id)).toEqual(['sup_0']);
		expect(moves.toInterState).toHaveLength(199);
		expect(suppliers.list).toHaveBeenCalledTimes(2);
	});
});
