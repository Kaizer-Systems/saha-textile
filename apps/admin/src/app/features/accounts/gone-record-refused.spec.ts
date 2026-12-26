import { describe, expect, it } from 'vitest';

import { DeliveryBillsGateway } from '@core/accounts/delivery-bills.gateway';
import { govCorrectionRefusal } from '@core/accounts/gov-corrections.gateway';
import { refusedByCode, refusedScreen, said } from '@core/accounts/refused-screen.testing';

import { BillParcelsPickPopup } from './delivery-bills/bill-parcels-pick';

/** A step on a bill or a correction that is no longer there says so, in the shipped words of both languages. */
describe.each(['en', 'bn'] as const)('a record that is no longer there, in %s', (lang) => {
	it('the courier’s bill whose parcels are picked', async () => {
		const { page } = refusedScreen(BillParcelsPickPopup, lang, refusedByCode('expense_bill_not_found'), {
			gateways: [[DeliveryBillsGateway]],
		});
		await page.start({ bill: { id: 'xb_1' }, match: null } as never);
		expect(page.error()).toBe(said(lang, 'eb_problem_expense_bill_not_found'));
		expect(page.error()).not.toBe('eb_problem_expense_bill_not_found');
	});

	it('the government correction being changed', () => {
		const translate = (key: string, params?: Record<string, unknown>) => said(lang, key, params);
		const words = govCorrectionRefusal(refusedByCode('gov_correction_not_found'), { translate } as never);
		expect(words).toBe(said(lang, 'govc_problem_gov_correction_not_found'));
		expect(words).not.toBe('govc_problem_gov_correction_not_found');
	});
});
