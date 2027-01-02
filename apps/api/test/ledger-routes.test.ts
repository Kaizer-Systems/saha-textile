import { describe, expect, it } from 'vitest';

import { DocumentLocksController, LedgerController } from '../src/ledger/ledger.controller';

/** Every Accounts route hands its input to the ledger with who is acting (accounts brief Q, T, D10; T3 set-up). */

function recording() {
	const calls: unknown[][] = [];
	const service = new Proxy(
		{},
		{
			get:
				(_target, name) =>
				(...args: unknown[]) => (calls.push([name, ...args]), Promise.resolve(name)),
		},
	);
	return { calls, service: service as never };
}

describe('Accounts routes', () => {
	it('pass each request to the ledger', async () => {
		const { calls, service } = recording();
		const routes = new LedgerController(service);
		const principal = { userId: 'adm_owner' } as never;
		const body = { any: 'thing' } as never;
		await routes.chart({ userId: 'adm_owner', permissions: ['accounts.index'] } as never);
		await routes.setUpBooks(principal);
		await routes.setUpBooks();
		await routes.addGroup(body, principal);
		await routes.addLedger(body, principal);
		await routes.saveLedger('led_1', body, principal);
		await routes.balances({ on: '2026-11-24' } as never, principal);
		await routes.statement('led_1', body, principal);
		await routes.vouchers(body);
		await routes.drafts();
		await routes.draft('vd_1');
		await routes.createDraft(body, principal);
		await routes.saveDraft('vd_1', body, principal);
		await routes.deleteDraft('vd_1', principal);
		await routes.voucher('jv_1');
		await routes.history('jv_1');
		await routes.taxRate('jv_1', { date: '2026-05-14' });
		await routes.edit('jv_1', body, principal);
		await routes.post(body, principal);
		await routes.reverse('jv_1', body, principal);
		await routes.periods();
		await routes.markFiled(body, principal);
		await routes.periodChecks({ month: '2026-11' } as never);
		await routes.lock(body, principal);
		expect(calls.map((c) => c[0])).toEqual([
			'chart',
			'othersCashBoxes',
			'setUpBooks',
			'setUpBooks',
			'addGroup',
			'addLedger',
			'saveLedger',
			'balances',
			'statement',
			'vouchers',
			'drafts',
			'draft',
			'saveDraft',
			'saveDraft',
			'deleteDraft',
			'voucher',
			'history',
			'taxRate',
			'edit',
			'postByHand',
			'reverseEntry',
			'periodGrid',
			'markFiled',
			'periodChecks',
			'lockByHand',
		]);
		expect([calls[2]?.[1], calls[3]?.[1], calls[7]?.[1], calls[12]?.[1], calls[23]?.[1]]).toEqual([
			'adm_owner',
			null,
			'2026-11-24',
			null,
			'2026-11',
		]);
		expect(calls[17]).toEqual(['taxRate', 'jv_1', '2026-05-14']);
	});

	it('pass what lies before the books, and a filing taken back, with who asks', async () => {
		const { calls, service } = recording();
		const routes = new LedgerController(service);
		const query = { page: 1 } as never;
		const body = { month: '2026-11', reason: 'Filed for the wrong month' } as never;
		const principal = { userId: 'adm_owner' } as never;
		await routes.beforeBooks(query);
		await routes.takeBackFiling(body, principal);
		expect(calls).toEqual([
			['vouchersBeforeBooks', query],
			['takeBackFiling', body, principal],
		]);
	});

	it('give the whole chart to someone who sees the books, and the paying ledgers alone to anyone else', async () => {
		const { calls, service } = recording();
		const routes = new LedgerController(service);
		for (const permissions of [['accounts.index'], ['payroll.index'], ['purchase.payment'], ['refund.action']])
			await routes.chart({ userId: 'adm_1', permissions } as never);
		await routes.chart();
		expect(calls.map(([name]) => name).filter((name) => name !== 'othersCashBoxes')).toEqual([
			'chart',
			'payingChart',
			'payingChart',
			'payingChart',
			'payingChart',
		]);
	});

	it('names with the chart the cash boxes the person may not pay out of (R4-18)', async () => {
		const chart = { groups: [{ id: 'g_cash' }], ledgers: [{ id: 'led_till' }, { id: 'led_cash' }] };
		const asked: unknown[] = [];
		const routes = new LedgerController({
			chart: async () => chart,
			payingChart: async () => chart,
			othersCashBoxes: async (principal: unknown) => (asked.push(principal), ['led_till']),
		} as never);
		const [books, refunds] = [{ permissions: ['accounts.index'] }, { permissions: ['refund.action'] }] as never[];
		for (const principal of [books, refunds])
			expect(await routes.chart(principal)).toEqual({ ...chart, othersCashBoxes: ['led_till'] });
		expect(asked).toEqual([books, refunds]);
	});

	it('pass document locks to the ledger', async () => {
		const { calls, service } = recording();
		const locks = new DocumentLocksController(service);
		const target = { documentType: 'creditNote', documentId: 'cn_1' } as never;
		await locks.lock(target);
		await locks.touch(target);
		await locks.takeOver(target);
		await locks.release('creditNote', 'cn_1');
		expect(calls.map((c) => c.slice(0, 3))).toEqual([
			['lockDocument', 'creditNote', 'cn_1'],
			['touchDocument', 'creditNote', 'cn_1'],
			['takeOverDocument', 'creditNote', 'cn_1'],
			['releaseDocument', 'creditNote', 'cn_1'],
		]);
	});
});
