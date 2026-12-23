import { inject, provideAppInitializer } from '@angular/core';
import { TranslocoService } from '@jsverse/transloco';
import { applicationConfig, type Meta, type StoryObj } from '@storybook/angular';
import { of } from 'rxjs';

import adminWords from '../../../admin/public/assets/i18n/en.json';
import { EDocsGateway } from '../../../admin/src/app/core/edocs/edocs.gateway';
import { EWayBillActionsView } from '../../../admin/src/app/shared/ui/ewb-actions/ewb-actions';
import type { EWayBillActions } from '@saha-textile/contracts';

/** An active e-way bill for a tax invoice from K.R. Marketing to a Kolkata buyer. */
function billWith(state: Partial<Omit<EWayBillActions, 'document'>>): EWayBillActions {
	return {
		document: {
			id: 'ewb-doc-1',
			kind: 'eWayBill',
			gstin: '19DBYPS6736R1ZZ',
			documentType: 'taxInvoice',
			documentId: 'inv-1',
			documentNumber: 'KRM/26-27/000142',
			documentDate: '2026-12-01',
			orderId: 'order-1',
			partyName: 'Sunita Banerjee Sarees, Gariahat',
			partyGstin: '19AABCS1234C1Z5',
			valueINR: 48_600,
			path: 'ewbDirect',
			status: 'active',
			irn: null,
			ackNo: null,
			ackDate: null,
			signedQr: null,
			signedInvoice: null,
			ewbNumber: '291008734512',
			generatedAt: '2026-12-01T10:30:00.000Z',
			validUntil: '2026-12-03T18:29:00.000Z',
			partB: {
				mode: 'road',
				vehicleNo: 'WB02AK4471',
				vehicleType: 'regular',
				transporterId: null,
				transporterName: null,
				transportDocNo: null,
				transportDocDate: null,
				distanceKm: 14,
			},
			portalPdfId: null,
			cancellation: null,
			createdAt: '2026-12-01T10:30:00.000Z',
			createdBy: 'user-1',
		},
		connected: true,
		partB: { open: true, why: null },
		extend: { open: false, why: 'tooEarly', from: '2026-12-03T10:29:00.000Z', until: null },
		cancel: { open: true, why: null, until: '2026-12-02T10:30:00.000Z' },
		pdfUrl: null,
		...state,
	};
}

/** Answers the e-way bill's actions the way the server does for one order. */
function bill(actions: EWayBillActions) {
	return applicationConfig({
		providers: [{ provide: EDocsGateway, useValue: { eWayBillActions: () => of(actions) } }],
	});
}

/**
 * The buttons under an order's or transfer's e-way bill: Update vehicle, Extend and Cancel.
 *
 * Each button shows only when it can be used, or greyed with the reason on hover and in the line
 * below. Each pop-up sends to the e-way bill system when it is connected, or saves what staff did on
 * the portal when it is not. When the connection does not answer, the pop-up turns into the by-hand
 * one with what was typed kept.
 */
const meta = {
	title: 'Admin/Orders/E-way Bill Actions',
	component: EWayBillActionsView,
	tags: ['autodocs'],
	decorators: [
		applicationConfig({
			providers: [
				provideAppInitializer(() => {
					inject(TranslocoService).setTranslation(adminWords, 'en', { merge: true });
				}),
			],
		}),
	],
	parameters: { application: 'admin' },
	args: { orderId: 'order-1' },
	render: (args) => ({
		props: args,
		template: `
			<section class="storybookComponentStage" style="max-width: 720px">
				<app-ewb-actions [orderId]="orderId" [facts]="facts" [link]="link" />
			</section>
		`,
	}),
} satisfies Meta<EWayBillActionsView>;

export default meta;
type Story = StoryObj<EWayBillActionsView>;

/** Near the end of its validity: Extend is open with a warning, Cancel has a few hours left, the portal PDF prints. */
export const ExtendOpen: Story = {
	decorators: [
		bill(
			billWith({
				extend: { open: true, why: null, from: '2026-12-03T10:29:00.000Z', until: '2026-12-04T02:29:00.000Z' },
				pdfUrl: '/files/ewb-291008734512.pdf',
			}),
		),
	],
};

/** Greyed with reasons: the bill has ended and Cancel's 24 hours have gone. */
export const GreyedWithReasons: Story = {
	args: { facts: true },
	decorators: [
		bill(
			billWith({
				partB: { open: false, why: 'ended' },
				extend: { open: false, why: 'tooLate', from: null, until: null },
				cancel: { open: false, why: 'past24Hours', until: null },
			}),
		),
	],
};

/** Not connected to the e-way bill system: the pop-ups ask for what the portal answered, by hand. */
export const PortalByHand: Story = {
	args: { facts: true },
	decorators: [bill(billWith({ connected: false }))],
};

/** The E-way bills list's warning: only the Extend link, opening the same pop-up. */
export const ExtendLinkOnly: Story = {
	args: { link: true },
	decorators: [
		bill(
			billWith({
				extend: { open: true, why: null, from: '2026-12-03T10:29:00.000Z', until: '2026-12-04T02:29:00.000Z' },
			}),
		),
	],
};
