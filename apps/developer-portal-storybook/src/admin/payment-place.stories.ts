import { inject, provideAppInitializer } from '@angular/core';
import { TranslocoService } from '@jsverse/transloco';
import { applicationConfig, type Meta, type StoryObj } from '@storybook/angular';
import { of } from 'rxjs';

import adminWords from '../../../admin/public/assets/i18n/en.json';
import { LocationsGateway } from '../../../admin/src/app/core/locations/locations.gateway';
import { PaymentPlaceComponent } from '../../../admin/src/app/shared/ui/payment-method-picker/payment-place';

const stores = [
	{ id: 'loc-behala', name: 'Behala store', active: true, store: true },
	{ id: 'loc-gariahat', name: 'Gariahat store', active: true, store: true },
	{ id: 'loc-burrabazar', name: 'Burrabazar warehouse', active: true, store: false },
];

/** Answers the header's location chip and the list of places, the way the server does. */
function locationsOf(allLocations: boolean) {
	return applicationConfig({
		providers: [
			{
				provide: LocationsGateway,
				useValue: {
					chip: () =>
						of({
							current: allLocations ? null : { id: 'loc-behala', name: 'Behala store', shortCode: 'BHL' },
							allLocations,
							choices: [],
							maySwitch: true,
							maySeeAll: true,
						}),
					list: () => of(stores),
				},
			},
		],
	});
}

/**
 * Where a payment was taken, which the payment method list follows.
 *
 * Staff tied to one store, and anyone whose header chip is on a store, are not asked: that store is
 * used. On "All locations" the pop-up first asks with a select of the stores and "Not at a store", and
 * starts from the person's last answer on this device.
 */
const meta = {
	title: 'Admin/Forms/Payment Place',
	component: PaymentPlaceComponent,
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
	args: { idPrefix: 'story_place' },
	render: (args) => ({
		props: { ...args, taken: undefined },
		template: `
			<section class="storybookComponentStage" style="max-width: 420px">
				<app-payment-place [fixed]="fixed" [idPrefix]="idPrefix" [(place)]="taken" />
				<p class="small text-muted mt-2 mb-0">Place used: {{ taken === undefined ? 'not known yet' : taken === null ? 'not at a store' : taken }}</p>
			</section>
		`,
	}),
} satisfies Meta<PaymentPlaceComponent>;

export default meta;
type Story = StoryObj<PaymentPlaceComponent>;

/** On "All locations" the pop-up asks, with the stores and "Not at a store". */
export const AsksWhereTaken: Story = {
	decorators: [locationsOf(true)],
};

/** The header chip is on a store: that store is used and nothing is asked. */
export const StoreFromHeader: Story = {
	decorators: [locationsOf(false)],
};

/** The screen already knows the place (the counter's store), so it is used as it is. */
export const KnownByTheScreen: Story = {
	args: { fixed: 'loc-gariahat' },
	decorators: [locationsOf(true)],
};
