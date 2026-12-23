import { signal } from '@angular/core';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ShippingMonthPage } from '@features/accounts/delivery-bills/shipping-month-page';
import { CashClaimPage } from '@features/cash/claim-page';
import { OrderCheckout } from '@features/order/checkout/order-checkout';
import { MyAttendancePage } from '@features/payroll/my-attendance-page';
import { PayrollRulesPage } from '@features/payroll/payroll-rules-page';
import { BundleBuilder } from '@features/product/bundles/bundle-builder';
import { ReportBuilderPage } from '@features/setting/accounts-templates/report-builder';
import { RuleSetBuilderPage } from '@features/setting/accounts-templates/rule-set-builder';
import { TemplateBuilderPage } from '@features/setting/accounts-templates/template-builder';
import { SrbTry } from '@features/shipping/builder/srb-try';
import { TransferPage } from '@features/transfers/transfer-page';
import { YouTubeVideosField } from '@shared/ui/youtube-videos-field/youtube-videos-field';

import { revealOpened } from './reveal-opened';

vi.mock('./reveal-opened', () => ({ revealOpened: vi.fn() }));

const reveal = vi.mocked(revealOpened);
/** The element each place asked to bring into view, with its options. */
const asked = () => reveal.mock.calls.map(([, key, options]) => (options ? [key, options] : key));

beforeEach(() => reveal.mockClear());

/** Every place that opens something away from its button brings it into view (brief answers ib-reply, ib-off). */
describe('the places that reveal what they open', () => {
	it('reason cards: a claim’s Reject, a transfer’s Reject and Cancel', () => {
		const claim = { rejecting: signal(false) };
		CashClaimPage.prototype.toggleReject.call(claim as never);
		expect(claim.rejecting()).toBe(true);
		const transfer = { asking: signal<'reject' | 'cancel' | null>(null) };
		TransferPage.prototype.ask.call(transfer as never, 'cancel');
		expect(transfer.asking()).toBe('cancel');
		expect(asked()).toEqual(['claim_reason', 'tr_reason']);
	});

	it('builders: a bundle’s product search, template nodes, report lines, rule rows, penalty rules', () => {
		const bundle = { addingTo: signal<string | null>(null) };
		BundleBuilder.prototype.startAdding.call(bundle as never, 'extras');
		expect(bundle.addingTo()).toBe('extras');
		const template = { selected: signal<unknown>(null) };
		TemplateBuilderPage.prototype.choose.call(template as never, { kind: 'ledger', key: 'cash' });
		expect(template.selected()).toEqual({ kind: 'ledger', key: 'cash' });
		const report = { selected: signal<string | null>(null) };
		ReportBuilderPage.prototype.choose.call(report as never, 'sales');
		const rules = { selected: signal<string | null>(null) };
		RuleSetBuilderPage.prototype.choose.call(rules as never, 'r1');
		expect([report.selected(), rules.selected()]).toEqual(['sales', 'r1']);
		const payroll = { penaltyOpen: signal('') };
		PayrollRulesPage.prototype.togglePenalty.call(payroll as never, 'P1');
		expect(payroll.penaltyOpen()).toBe('P1');
		PayrollRulesPage.prototype.togglePenalty.call(payroll as never, 'P1');
		expect(payroll.penaltyOpen()).toBe('');
		expect(asked()).toEqual([
			'bundle_add_search',
			'tb_name',
			'rb_label',
			'rs_name',
			'pr_pn_builder',
			'pr_pn_builder',
		]);
	});

	it('lists and boxes: My days, unbilled parcels, another video, a test cart’s name, a new address', () => {
		const attendance = { showDays: signal(false) };
		MyAttendancePage.prototype.toggleDays.call(attendance as never);
		expect(attendance.showDays()).toBe(true);
		const month = { showUnbilled: signal(false) };
		ShippingMonthPage.prototype.toggleUnbilled.call(month as never);
		expect(month.showUnbilled()).toBe(true);
		const video = { adding: signal(false), id: () => 'blog_video' };
		YouTubeVideosField.prototype.addAnother.call(video as never);
		expect(video.adding()).toBe(true);
		const tryIt = { naming: signal(false) };
		SrbTry.prototype.startNaming.call(tryIt as never);
		expect(tryIt.naming()).toBe(true);
		const pick = signal<unknown>(null);
		OrderCheckout.prototype.addNew.call({} as never, pick as never, 'billing_new');
		expect(pick()).toEqual({ kind: 'new' });
		expect(asked()).toEqual([
			['att_days', { focus: false }],
			['ms_unbilled_list', { focus: false }],
			'blog_video',
			'ship_try_cart_name',
			'billing_new_name',
		]);
	});
});
