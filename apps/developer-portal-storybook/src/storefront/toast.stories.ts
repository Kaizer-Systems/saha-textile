import { Component, inject } from '@angular/core';
import { provideRouter } from '@angular/router';
import { applicationConfig, type Meta, type StoryObj } from '@storybook/angular';

import { NotificationService } from '../../../storefront/src/app/data-access/services/notification.service';
import { provideShopToasts } from '../../../storefront/src/app/shared/ui/toast/shop-toast';

/** A button for a step that worked, and one for a step that didn't. */
@Component({
	selector: 'app-toast-kinds',
	template: `
		<div class="d-flex flex-wrap gap-2">
			<button
				type="button"
				class="btn theme-bg-color text-white"
				(click)="notifier.showSuccess('Added to compare')"
			>
				It worked
			</button>
			<button
				type="button"
				class="btn theme-bg-color text-white"
				(click)="notifier.showError('Your wishlist is full. Remove something to save this.')"
			>
				It didn't
			</button>
		</div>
	`,
})
class ToastKinds {
	readonly notifier = inject(NotificationService);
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
	decorators: [applicationConfig({ providers: [provideRouter([]), provideShopToasts()] })],
	render: () => ({ template: `<section class="storybookComponentStage"><app-toast-kinds /></section>` }),
} satisfies Meta<ToastKinds>;

export default meta;
type Story = StoryObj<ToastKinds>;

/** Press a button to see its toast. */
export const Kinds: Story = {};

/** Both at once; each goes after 5 seconds. */
export const Both: Story = {
	play: ({ canvasElement }) => {
		for (const button of canvasElement.querySelectorAll('button')) button.click();
	},
};
