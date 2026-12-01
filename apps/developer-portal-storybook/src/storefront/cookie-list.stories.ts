import { inject, provideAppInitializer } from '@angular/core';

import { TranslocoService } from '@jsverse/transloco';
import { applicationConfig, type Meta, type StoryObj } from '@storybook/angular';

import { CookieList } from '../../../storefront/src/app/shared/ui/cookie/cookie-list/cookie-list';
import shopWords from '../../../storefront/public/assets/i18n/en.json';

const meta = {
	title: 'Storefront/Content/Cookie List',
	component: CookieList,
	tags: ['autodocs'],
	decorators: [
		applicationConfig({
			// The table's words are the shop's own: every item's purpose and how long it stays.
			providers: [
				provideAppInitializer(() => {
					inject(TranslocoService).setTranslation(shopWords, 'en', { merge: true });
				}),
			],
		}),
	],
	parameters: {
		application: 'storefront',
		docs: {
			description: {
				component:
					'The Privacy Policy’s cookie table (cookie brief version 2, option 2A). It reads the same list as Cookie settings, so the two never disagree; the page draws it where its text has a “[cookie-list]” line.',
			},
		},
	},
	render: () => ({
		template: `
			<section class="storybookComponentStage">
				<app-cookie-list />
			</section>
		`,
	}),
} satisfies Meta<CookieList>;

export default meta;
type Story = StoryObj<CookieList>;

/** Every item the shop stores, necessary first, then functional. */
export const AllItems: Story = {};
