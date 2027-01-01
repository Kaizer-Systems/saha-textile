import { inject, provideAppInitializer } from '@angular/core';
import { TranslocoService } from '@jsverse/transloco';
import { applicationConfig, type Meta, type StoryObj } from '@storybook/angular';

import shopWords from '../../../storefront/public/assets/i18n/en.json';
import { DayBox } from '../../../storefront/src/app/shared/ui/day-box/day-box';

const words = provideAppInitializer(() => {
	inject(TranslocoService).setTranslation(shopWords, 'en', { merge: true });
});

/**
 * One day on a shop page, such as the day a gift card is sent. Nothing is typed: a pick in the calendar sets it. The
 * first and the last day come from the server; the days outside them are grey.
 */
const meta = {
	title: 'Storefront/Forms/Day Box',
	component: DayBox,
	tags: ['autodocs'],
	parameters: { application: 'storefront' },
	decorators: [applicationConfig({ providers: [words] })],
	args: { boxId: 'send_on', value: '2026-05-10', first: '2026-05-08', last: '2027-05-08', ahead: null },
	render: (args) => ({
		props: args,
		template: `<section class="storybookComponentStage"><label class="form-label" [attr.for]="boxId">Day</label>
			<app-day-box [boxId]="boxId" [first]="first" [last]="last" [ahead]="ahead" [(value)]="value" /></section>`,
	}),
} satisfies Meta<DayBox>;

export default meta;
type Story = StoryObj<DayBox>;

export const Chosen: Story = {};

/** No day yet: the box says what to do. */
export const NothingChosen: Story = { args: { value: '' } };

/** The calendar, with the limits written under it. */
export const Open: Story = { play: open };

/** A last day so many days ahead: the line says how many, as on the gift card page. */
export const DaysAhead: Story = { args: { last: '2026-08-06', ahead: 90 }, play: open };

/** Two days only: the arrows lead to no other month, and every other day is grey. */
export const FewDays: Story = { args: { value: '2026-05-08', last: '2026-05-09' }, play: open };

function open({ canvasElement }: { canvasElement: HTMLElement }): void {
	canvasElement.querySelector<HTMLInputElement>('.day-box input')?.click();
}
