import { inject, provideAppInitializer } from '@angular/core';
import { TranslocoService } from '@jsverse/transloco';
import { applicationConfig, type Meta, type StoryObj } from '@storybook/angular';

import adminWords from '../../../admin/public/assets/i18n/en.json';
import { ImportRuns, type ImportRun } from '../../../admin/src/app/core/file-imports/import-runs';
import { ImportProgress } from '../../../admin/src/app/shared/ui/file-import/import-progress';
import { COURIERS_LIST_ID, couriersList } from '../fixtures/admin-file-imports';

/**
 * How far a file that is brought in has come: one bar for each step, as long as its own figures, with a tick once it is done.
 *
 * Two bars stand there until somebody presses "Bring in", and four after it. Where the import waits for the storage, for
 * room on the disk or for the connection, a line says so; it goes on by itself.
 */
const meta = {
	title: 'Admin/Feedback/Import Progress',
	component: ImportProgress,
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
	render: (args) => ({
		props: args,
		template: `
			<section class="storybookComponentStage" style="max-width: 560px">
				<app-import-progress [file]="file" />
			</section>
		`,
	}),
} satisfies Meta<ImportProgress>;

export default meta;
type Story = StoryObj<ImportProgress>;

/** The same file while this browser sends it: only then it is known here how much of it has arrived. */
const sending = (run: Pick<ImportRun, 'sent' | 'paused'>): Story => {
	const file = couriersList({});
	return {
		args: { file },
		decorators: [
			applicationConfig({
				providers: [
					provideAppInitializer(() => {
						inject(ImportRuns).runs.set(new Map([[COURIERS_LIST_ID, { file, problem: null, ...run }]]));
					}),
				],
			}),
		],
	};
};

const rowsDone = (row: number) => ({ byte: row * 105, line: row + 1, number: row + 1, row });

/** The file is on its way from this browser. */
export const SendingTheFile: Story = sending({ sent: 851_968, paused: false });

/** The connection is lost while the file is on its way: the rest is sent once it is back. */
export const ConnectionLost: Story = sending({ sent: 851_968, paused: true });

/** All rows are read, and the first 7,500 of them are brought in. */
export const BringingIn: Story = {
	args: {
		file: couriersList({
			state: 'bringing',
			run: 6,
			rows: 12_480,
			at: rowsDone(7_501),
			broughtInBy: 'story-accountant',
		}),
	},
};

/** The storage doesn't answer: the line says since when it waits. */
export const WaitingForTheStorage: Story = {
	args: {
		file: couriersList({
			state: 'matching',
			run: 4,
			rows: 12_480,
			at: rowsDone(4_001),
			waiting: {
				for: 'storage',
				since: '2026-12-29T05:12:00.000Z',
				missingBytes: null,
				again: '2026-12-29T05:13:00.000Z',
				times: 2,
			},
		}),
	},
};

/** All of it counts: every bar is full. */
export const BroughtIn: Story = {
	args: {
		file: couriersList({
			state: 'brought_in',
			run: 9,
			rows: 12_480,
			at: rowsDone(12_481),
			broughtInBy: 'story-accountant',
			endedAt: '2026-12-29T05:20:00.000Z',
		}),
	},
};
