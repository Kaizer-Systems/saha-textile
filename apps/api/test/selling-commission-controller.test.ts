import { describe, expect, it, vi } from 'vitest';

import {
	AdminCommissionController,
	CounterCommissionController,
	OrderSalesmanController,
	PayrollCommissionController,
} from '../src/commission/commission.controller';

/** The commission routes: each hands the person who asked, and what they asked for, to its service. */

const manager = { userId: 'adm_1' } as never;

function rules() {
	const answer = (name: string) => vi.fn(async (..._args: unknown[]) => ({ from: name }));
	const service = {
		list: answer('list'),
		create: answer('create'),
		tryRuleSet: answer('tryRuleSet'),
		detail: answer('detail'),
		save: answer('save'),
		activate: answer('activate'),
		remove: answer('remove'),
		where: answer('where'),
		setSwitch: answer('setSwitch'),
		saveShops: answer('saveShops'),
		saveException: answer('saveException'),
		removeException: answer('removeException'),
		salesmen: answer('salesmen'),
		status: answer('status'),
	};
	return { service, admin: new AdminCommissionController(service as never) };
}

describe('Settings › Commission rules', () => {
	it('names who asked on every write, or nobody', async () => {
		const { service, admin } = rules();
		const body = { revision: 3 } as never;
		await expect(admin.list()).resolves.toEqual({ from: 'list' });
		await admin.create(body, manager);
		await admin.tryIt(body);
		await admin.detail('crs_1');
		await admin.save('crs_1', body, manager);
		await admin.activate('crs_1', body, undefined);
		await expect(admin.where()).resolves.toEqual({ from: 'where' });
		await admin.setSwitch(body, manager);
		await admin.saveShops(body, manager);
		await admin.createException(body, manager);
		await admin.saveException('cex_1', { ...(body as object), expectedUpdatedAt: 'shown' } as never, manager);
		await expect(admin.removeException('cex_1', manager)).resolves.toEqual({ ok: true });
		expect(service.create).toHaveBeenCalledWith(body, 'adm_1');
		expect(service.tryRuleSet).toHaveBeenCalledWith(body);
		expect(service.detail).toHaveBeenCalledWith('crs_1');
		expect(service.save).toHaveBeenCalledWith('crs_1', body, 'adm_1');
		expect(service.activate).toHaveBeenCalledWith('crs_1', body, null);
		expect(service.setSwitch).toHaveBeenCalledWith(body, 'adm_1');
		expect(service.saveShops).toHaveBeenCalledWith(body, 'adm_1');
		expect(service.saveException.mock.calls).toEqual([
			[null, body, 'adm_1'],
			['cex_1', body, 'adm_1', 'shown'],
		]);
		expect(service.removeException).toHaveBeenCalledWith('cex_1', 'adm_1');
	});

	it('deletes a rule set only at a revision it was shown', async () => {
		const { service, admin } = rules();
		await expect(admin.remove('crs_1', '4', manager)).resolves.toEqual({ ok: true });
		expect(service.remove).toHaveBeenCalledWith('crs_1', 4, 'adm_1');
		for (const raw of [undefined, 'latest', '1.5', '-1'])
			await expect(admin.remove('crs_1', raw, manager)).rejects.toMatchObject({
				status: 400,
				response: { issues: [{ path: 'revision', code: 'revision_required' }] },
			});
		expect(service.remove).toHaveBeenCalledTimes(1);
	});
});

describe('the counter and a bill’s salesman', () => {
	it('asks for this shop’s staff and commission as the person at the counter', async () => {
		const { service } = rules();
		const counter = new CounterCommissionController(service as never);
		await counter.salesmen({ locationId: 'loc_mad', q: 'so' }, manager);
		await counter.status({ locationId: 'loc_mad' }, manager);
		expect(service.salesmen).toHaveBeenCalledWith({ locationId: 'loc_mad', q: 'so' }, manager);
		expect(service.status).toHaveBeenCalledWith('loc_mad', manager);
	});

	it('changes a bill’s salesman with the reason given', async () => {
		const changeSalesman = vi.fn(async () => ({ id: 'ord_1' }));
		const orders = new OrderSalesmanController({ changeSalesman } as never);
		const body = { employeeId: 'emp_2', reason: 'Wrong name' };
		await expect(orders.change('ord_1', body, manager)).resolves.toEqual({ id: 'ord_1' });
		expect(changeSalesman).toHaveBeenCalledWith('ord_1', body, manager);
	});
});

describe('Payroll › Sales commission and My commission', () => {
	it('reads the month, a person’s statement and the reader’s own', async () => {
		const service = { month: vi.fn(), statement: vi.fn(), mine: vi.fn() };
		const payroll = new PayrollCommissionController(service as never);
		await payroll.month({ month: '2026-12' }, manager);
		await payroll.statement('emp_1', { month: '2026-12' }, manager);
		await payroll.mine({ month: '2026-12' }, manager);
		expect(service.month).toHaveBeenCalledWith('2026-12', manager);
		expect(service.statement).toHaveBeenCalledWith('emp_1', '2026-12', manager);
		expect(service.mine).toHaveBeenCalledWith('2026-12', manager);
	});

	it('sends each printed statement as a file to keep, never cached', async () => {
		const file = (name: string) => async () => ({ fileName: `${name}.pdf`, data: new Uint8Array([37, 80]) });
		const payroll = new PayrollCommissionController({
			statementsPdf: file('all'),
			minePdf: file('mine'),
			statementPdf: file('one'),
		} as never);
		const sent = async (print: (reply: never) => Promise<void>) => {
			const headers: Record<string, string> = {};
			let body: Buffer | null = null;
			const reply = {
				header: (name: string, value: string) => ((headers[name] = value), reply),
				send: (data: Buffer) => ((body = data), reply),
			};
			await print(reply as never);
			return { headers, body };
		};
		const query = { month: '2026-12' };
		await expect(sent((reply) => payroll.statementsPdf(query, reply, manager))).resolves.toEqual({
			headers: {
				'Content-Type': 'application/pdf',
				'Content-Disposition': 'attachment; filename="all.pdf"',
				'Cache-Control': 'no-store',
			},
			body: Buffer.from([37, 80]),
		});
		expect((await sent((reply) => payroll.minePdf(query, reply, manager))).headers).toMatchObject({
			'Content-Disposition': 'attachment; filename="mine.pdf"',
		});
		expect((await sent((reply) => payroll.statementPdf('emp_1', query, reply, manager))).headers).toMatchObject({
			'Content-Disposition': 'attachment; filename="one.pdf"',
		});
	});
});
