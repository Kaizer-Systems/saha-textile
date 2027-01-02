import { Component, inject } from '@angular/core';
import { provideRouter } from '@angular/router';
import { ToastrService, provideToastr } from '@damjantonkli/ngx-toastr';
import { applicationConfig, type Meta, type StoryObj } from '@storybook/angular';

import { ShopToast } from '../../../storefront/src/app/shared/ui/toast/shop-toast';

const WORDS = {
	success: 'Added to compare',
	warning: 'You can compare up to 4 products. Remove one to add this.',
	error: 'Your wishlist is full. Remove something to save this.',
	info: 'A new version of the shop is ready.',
} as const;
type Kind = keyof typeof WORDS;

/** One button for each kind of toast. */
@Component({
	selector: 'app-toast-kinds',
	template: `
		<div class="d-flex flex-wrap gap-2">
			@for (kind of kinds; track kind) {
				<button
					type="button"
					class="btn theme-bg-color text-white"
					[attr.data-kind]="kind"
					(click)="show(kind)"
				>
					{{ kind }}
				</button>
			}
		</div>
	`,
})
class ToastKinds {
	private readonly toastr = inject(ToastrService);
	readonly kinds = Object.keys(WORDS) as Kind[];

	show(kind: Kind): void {
		this.toastr[kind](WORDS[kind]);
	}
}

/**
 * The shop's toast, with the look and the rules of the admin's: filled in light mode, a white card with a coloured edge
 * in dark mode, a × on each, 5 seconds that stop while the pointer is on it. Opening another page closes it.
 */
const meta = {
	title: 'Storefront/Feedback/Toast',
	component: ToastKinds,
	tags: ['autodocs'],
	parameters: { application: 'storefront' },
	decorators: [
		applicationConfig({
			providers: [
				provideRouter([]),
				provideToastr({
					positionClass: 'toast-top-center',
					toastComponent: ShopToast,
					timeOut: 5000,
					preventDuplicates: true,
					resetTimeoutOnDuplicate: true,
				}),
			],
		}),
	],
	render: () => ({ template: `<section class="storybookComponentStage"><app-toast-kinds /></section>` }),
} satisfies Meta<ToastKinds>;

export default meta;
type Story = StoryObj<ToastKinds>;

/** Press a button to see its kind. */
export const Kinds: Story = {};

/** All four at once; each goes after 5 seconds. */
export const AllFour: Story = {
	play: ({ canvasElement }) => {
		for (const button of canvasElement.querySelectorAll<HTMLButtonElement>('[data-kind]')) button.click();
	},
};
