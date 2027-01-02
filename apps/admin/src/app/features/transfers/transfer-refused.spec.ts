import { describe, expect, it } from 'vitest';

import { refusedByCode, refusedScreen, refusedStep, said } from '@core/accounts/refused-screen.testing';
import {
	TRANSFER_CODES,
	TRANSFER_NAMED,
	TransfersGateway,
	transferProblem,
	transferProblemKey,
} from '@core/transfers/transfers.gateway';

import { TransferPage } from './transfer-page';

import type { TransferView } from '@saha-textile/contracts';

/** A refused step on a transfer says why, in the page's language. */

const transfer = { id: 'trf_1', version: 3, lines: [], timeline: [] } as unknown as TransferView;

describe.each(['en', 'bn'] as const)('a refused step on a transfer, in %s', (lang) => {
	const say = { translate: (key: string, params?: object) => said(lang, key, { ...params }) } as never;
	const sentence = (error: unknown) => {
		const { key, params } = transferProblem(error, say);
		return said(lang, key, params);
	};

	it('asks for another cash box when the carrier’s money was to go into another location’s (R4-18)', () => {
		expect(sentence(refusedByCode('location_out_of_scope', { cashBox: 1 }))).toBe(
			said(lang, 'payroll_problem_location_out_of_scope'),
		);
		expect(sentence(refusedByCode('location_out_of_scope'))).toBe(said(lang, 'cash_problem_location_out_of_scope'));
	});

	it('has words for every code, with the piece it is about', () => {
		for (const code of TRANSFER_CODES) {
			const words = sentence(refusedStep(`${code}:ST-KAT-0901`, {}, `${code}:ST-KAT-0901`));
			expect([code, words]).toEqual([code, said(lang, `tr_problem_${code}`, { sku: 'ST-KAT-0901' })]);
			expect(words).not.toMatch(/tr_problem_|\{\{/);
		}
		for (const [code, key] of Object.entries(TRANSFER_NAMED)) {
			expect([code, transferProblemKey(code).key]).toEqual([code, key]);
			expect(said(lang, key)).not.toBe(key);
		}
		expect(
			sentence(
				refusedStep(
					'transfer_not_enough_stock:ST-KAT-0901',
					{ place: 'Barasat', freeQty: 1, onHandQty: 3, heldQty: 0, reservedQty: 2 },
					'transfer_not_enough_stock:ST-KAT-0901',
				),
			),
		).toMatch(/Barasat.*ST-KAT-0901|ST-KAT-0901.*Barasat/);
		// Fabric sold by the metre is counted in metres.
		const fabric = { place: 'Barasat', soldBy: 'metre', freeQty: 25, onHandQty: 25, heldQty: 0, reservedQty: 0 };
		expect(
			sentence(refusedStep('transfer_not_enough_stock:ST-FAB-01', fabric, 'transfer_not_enough_stock:ST-FAB-01')),
		).toContain(said(lang, 'unit_metres', { value: '2.5' }));
	});

	it('prints nothing for a transfer that hasn’t left, and says so', async () => {
		const { page } = refusedScreen(
			TransferPage,
			lang,
			refusedStep('transfer_not_dispatched', {}, 'transfer_not_dispatched'),
			{ gateways: [[TransfersGateway]] },
		);
		await page.print(transfer);
		expect(page.problem()).toEqual({ key: 'tr_problem_transfer_not_dispatched', params: {} });
	});

	it('names when an e-way bill typed for one on the way ended, and the books’ and the cash pages’ reasons', async () => {
		const ended = 'transfer_eway_bill:eway_bill_ended';
		const { page } = refusedScreen(TransferPage, lang, refusedStep(ended, {}, ended), {
			gateways: [[TransfersGateway]],
		});
		page.entry.set({ number: '341012345679', made: '2026-11-24T11:00', valid: '2026-11-24T11:15', vehicle: '' });
		await page.saveEntry(transfer);
		const { key, params } = page.entryProblem() ?? { key: '', params: {} };
		expect(key).toBe('tr_check_eway_ended');
		expect(said(lang, key, params)).toContain('11:15');

		const locked = 'voucher_problem:period_locked';
		expect(sentence(refusedStep(locked, {}, locked))).toBe(said(lang, 'accounts_problem_period_locked'));
		const role = 'voucher_problem:role_not_mapped:transit_loss';
		expect(sentence(refusedStep(role, {}, role))).toBe(said(lang, 'cash_problem_role', { role: 'transit_loss' }));
		expect(sentence({ status: 0 })).toBe(said(lang, 'something_went_wrong_please_try_again'));
	});
});
