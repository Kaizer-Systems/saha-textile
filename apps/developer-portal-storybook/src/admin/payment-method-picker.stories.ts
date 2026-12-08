import { inject, provideAppInitializer } from '@angular/core';
import { TranslocoService } from '@jsverse/transloco';
import { applicationConfig, type Meta, type StoryObj } from '@storybook/angular';
import { of } from 'rxjs';

import adminWords from '../../../admin/public/assets/i18n/en.json';
import { PaymentMethodsGateway } from '../../../admin/src/app/core/accounts/payment-methods.gateway';
import { PaymentMethodPickerComponent } from '../../../admin/src/app/shared/ui/payment-method-picker/payment-method-picker';
import type { PaymentChoices, PaymentMethodChoice } from '@saha-textile/contracts';

const cash: PaymentMethodChoice = {
	id: 'pm-cash',
	kind: 'cash',
	systemKey: 'cash',
	name: { en: 'Cash', bn: 'নগদ' },
	label: null,
	instruments: [],
	off: null,
};

const card: PaymentMethodChoice = {
	id: 'pm-card',
	kind: 'card',
	systemKey: 'card',
	name: { en: 'Card', bn: 'কার্ড' },
	label: 'machine',
	instruments: [
		{
			id: 'in-plutus-1',
			path: ['Pine Labs', 'Plutus 1'],
			places: ['Behala store'],
			bankAccount: false,
			off: null,
			isDefault: true,
		},
		{ id: 'in-plutus-2', path: ['Pine Labs', 'Plutus 2'], places: ['Behala store'], bankAccount: false, off: null },
		{ id: 'in-paytm', path: ['Paytm', 'Paytm 1'], places: ['Behala store'], bankAccount: false, off: 'no_bank' },
	],
	off: null,
};

const upi: PaymentMethodChoice = {
	id: 'pm-upi',
	kind: 'upi',
	systemKey: 'upi',
	name: { en: 'UPI', bn: 'ইউপিআই' },
	label: 'paid_to',
	instruments: [{ id: 'in-qr', path: ['Counter QR code'], places: ['Behala store'], bankAccount: false, off: null }],
	off: null,
};

const transfer: PaymentMethodChoice = {
	id: 'pm-transfer',
	kind: 'bankTransfer',
	systemKey: 'bankTransfer',
	name: { en: 'Bank transfer', bn: 'ব্যাংক ট্রান্সফার' },
	label: 'into',
	instruments: [
		{
			id: 'in-hdfc',
			path: ['K.R. Marketing', 'HDFC Bank current account'],
			places: [],
			bankAccount: true,
			off: null,
		},
		{ id: 'in-sbi', path: ['K.R. Marketing', 'SBI Park Street'], places: [], bankAccount: true, off: null },
	],
	off: null,
};

const greyed: PaymentMethodChoice = {
	id: 'pm-gateway',
	kind: 'gateway',
	systemKey: 'gateways',
	name: { en: 'Payment gateway', bn: 'পেমেন্ট গেটওয়ে' },
	label: null,
	instruments: [],
	off: 'no_bank',
};

/** Answers the list of methods a payment screen takes, the way the server does for one place. */
function gatewayOf(methods: PaymentMethodChoice[]) {
	return applicationConfig({
		providers: [
			{
				provide: PaymentMethodsGateway,
				useValue: { choices: () => of({ methods } satisfies PaymentChoices) },
			},
		],
	});
}

/**
 * The payment method choice on every screen that records a payment.
 *
 * Staff see the methods taken where the payment was taken, as cards with each kind's icon. A method
 * that cannot be used yet is greyed with its reason. Below the cards, the machine, QR code, bank
 * account or courier is picked from a list; when only one can be used it is shown, not asked, and the
 * store's default comes preselected.
 */
const meta = {
	title: 'Admin/Forms/Payment Method Picker',
	component: PaymentMethodPickerComponent,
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
	args: {
		screen: 'recordPayment',
		kinds: ['cash', 'card', 'upi', 'bankTransfer', 'gateway'],
		place: 'loc-behala',
		idPrefix: 'story_pay',
	},
	render: (args) => ({
		props: args,
		template: `
			<section class="storybookComponentStage" style="max-width: 760px">
				<div class="row"><app-payment-method-picker [screen]="screen" [kinds]="kinds" [place]="place" [cards]="cards" [idPrefix]="idPrefix" /></div>
			</section>
		`,
	}),
} satisfies Meta<PaymentMethodPickerComponent>;

export default meta;
type Story = StoryObj<PaymentMethodPickerComponent>;

/** Several methods: the first usable card is chosen and its machines are listed, the store's default marked. */
export const SeveralMethods: Story = {
	decorators: [gatewayOf([cash, card, upi, transfer, greyed])],
};

/** One usable QR code at the store: it is shown in a line instead of being asked. */
export const OneInstrument: Story = {
	args: { kinds: ['upi'] },
	decorators: [gatewayOf([cash, upi])],
};

/** Cash alone: nothing more to pick. */
export const CashOnly: Story = {
	args: { kinds: ['cash'] },
	decorators: [gatewayOf([cash, card])],
};
