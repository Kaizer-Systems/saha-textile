import { inject, provideAppInitializer } from '@angular/core';
import { TranslocoService } from '@jsverse/transloco';
import { applicationConfig, type Meta, type StoryObj } from '@storybook/angular';

import shopWords from '../../../storefront/public/assets/i18n/en.json';
import { TimeBox } from '../../../storefront/src/app/shared/ui/time-box/time-box';

const words = provideAppInitializer(() => {
	inject(TranslocoService).setTranslation(shopWords, 'en', { merge: true });
});

/** A time of day in India on a shop page, in steps of 15 minutes: picked from the shop's own dropdown and never typed. */
const meta = {
	title: 'Storefront/Forms/Time Box',
	component: TimeBox,
	tags: ['autodocs'],
	parameters: { application: 'storefront' },
	decorators: [applicationConfig({ providers: [words] })],
	args: { labelId: 'send_at_label', value: '10:00', first: '' },
	render: (args) => ({
		props: args,
		template: `<section class="storybookComponentStage"><span class="form-label" [attr.id]="labelId">Time</span>
			<app-time-box [labelId]="labelId" [first]="first" [(value)]="value" /></section>`,
	}),
} satisfies Meta<TimeBox>;

export default meta;
type Story = StoryObj<TimeBox>;

/** Another day than today: the whole day is on the list. */
export const WholeDay: Story = {};

/** Today: the list starts at the next time still to come. */
export const Today: Story = { args: { first: '17:15', value: '17:15' } };

/** No time yet: the box says what to do. */
export const NothingChosen: Story = { args: { value: '' } };
