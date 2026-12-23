import { inject, provideAppInitializer } from '@angular/core';
import { TranslocoService } from '@jsverse/transloco';
import { applicationConfig, type Meta, type StoryObj } from '@storybook/angular';

import adminWords from '../../../admin/public/assets/i18n/en.json';
import { AttachmentsBox } from '../../../admin/src/app/shared/ui/attachments-box/attachments-box';

/**
 * The files kept with a document, such as an expense bill or a self-invoice.
 *
 * Each file opens in a new tab and the cross takes it off the list. "Add a file" picks from the media
 * library or from this computer, up to 20 files, and never twice the same file. The box tells the page
 * the whole new list to save; the files are never printed on the document.
 */
const meta = {
	title: 'Admin/Forms/Attachments Box',
	component: AttachmentsBox,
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
	args: { idPrefix: 'story_bill' },
	render: (args) => ({
		props: args,
		template: `
			<section class="storybookComponentStage" style="max-width: 420px">
				<app-attachments-box [files]="files" [readOnly]="readOnly" [idPrefix]="idPrefix" />
			</section>
		`,
	}),
} satisfies Meta<AttachmentsBox>;

export default meta;
type Story = StoryObj<AttachmentsBox>;

/** An expense bill with its scan and the supplier's challan; each can be opened or taken off. */
export const WithFiles: Story = {
	args: {
		files: [
			{ assetId: 'asset-1', name: 'Biswas Textiles bill 2291.pdf', url: '/files/biswas-textiles-bill-2291.pdf' },
			{ assetId: 'asset-2', name: 'Burrabazar challan.jpg', url: '/files/burrabazar-challan.jpg' },
		],
	},
};

/** A posted document: the files can be opened but not changed. */
export const ReadOnly: Story = {
	args: {
		readOnly: true,
		files: [
			{ assetId: 'asset-1', name: 'Rent receipt Park Street.pdf', url: '/files/rent-receipt-park-street.pdf' },
		],
	},
};

/** Nothing kept yet: a line says so and "Add a file" is offered. */
export const Empty: Story = {};
