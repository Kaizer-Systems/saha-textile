import { inject, provideAppInitializer } from '@angular/core';
import { TranslocoService } from '@jsverse/transloco';
import { applicationConfig, type Meta, type StoryObj } from '@storybook/angular';
import { of } from 'rxjs';

import adminWords from '../../../admin/public/assets/i18n/en.json';
import { FileImportsGateway } from '../../../admin/src/app/core/file-imports/file-imports.gateway';
import { NotificationService } from '../../../admin/src/app/data-access/services/notification.service';
import { ImportRows } from '../../../admin/src/app/shared/ui/file-import/import-rows';
import { couriersList } from '../fixtures/admin-file-imports';
import type {
	FileImportAnswer,
	FileImportMark,
	FileImportRow,
	FileImportRowsShown,
	FileImportView,
} from '@saha-textile/contracts';

const ACCOUNTANT = 'story-accountant';

const mark = (code: string, said: string): FileImportMark => ({ code, said, made: null, stops: false });

const row = (place: number, over: Partial<FileImportRow>): FileImportRow => ({
	row: place,
	line: place + 1,
	lines: 1,
	number: place + 1,
	from: place * 105,
	to: (place + 1) * 105,
	key: null,
	values: {},
	marks: [],
	sums: {},
	match: null,
	found: [],
	needs: false,
	answer: null,
	...over,
});

/** An amount nobody can read, one that somebody typed since, and one that was only rounded. */
const rows: readonly FileImportRow[] = [
	row(214, {
		values: { tracking: 'SRTP4471902', paise: null },
		marks: [mark('amount_unreadable', '1O4.5O')],
		needs: true,
	}),
	row(3_871, {
		values: { tracking: 'SRTP4475559', paise: null },
		marks: [mark('amount_missing', '')],
		needs: true,
		answer: { says: { amountINR: -96.5 }, by: ACCOUNTANT, at: '2026-12-29T05:16:00.000Z' },
	}),
	row(9_020, {
		values: { tracking: 'SRTP4480708', paise: 13_333 },
		marks: [mark('amount_rounded', '133.3333')],
	}),
];

const SHOWN: Readonly<Record<FileImportRowsShown, (row: FileImportRow) => boolean>> = {
	all: () => true,
	open: ({ needs, answer }) => needs && !answer,
	answered: ({ needs, answer }) => needs && answer !== null,
	marked: ({ needs }) => !needs,
};

/** Answers the list as the API does, and keeps what is typed into it for as long as the story is open. */
function couriersRows(file: FileImportView, listed: readonly FileImportRow[]) {
	let standing = [...listed];
	return {
		rows: (_id: string, _page: number, show: FileImportRowsShown) => {
			const shown = standing.filter(SHOWN[show]);
			return of({
				rows: shown,
				total: shown.length,
				listed: standing.length,
				needed: standing.filter(({ needs }) => needs).length,
				names: { [ACCOUNTANT]: 'Mou Ghosh' },
			});
		},
		answer: (_id: string, place: number, { says }: FileImportAnswer) => {
			const answer = { says, by: ACCOUNTANT, at: '2026-12-29T05:18:00.000Z' };
			standing = standing.map((one) => (one.row === place ? { ...one, answer } : one));
			return of(file);
		},
		view: () => of(file),
	};
}

/**
 * The rows of a file that somebody should look at before it is brought in: what the file says, what is wrong with it and how
 * the row comes in.
 *
 * Rows that wait for an answer stand first, each with a box for the amount. Leaving the box saves it. Any other row can be
 * put right with its pencil until the file is brought in. The buttons above show only some of the rows, and the Export
 * menu takes every row of the button that is pressed.
 */
const meta = {
	title: 'Admin/Data/Import Rows',
	component: ImportRows,
	tags: ['autodocs'],
	decorators: [
		applicationConfig({
			providers: [
				{ provide: NotificationService, useValue: { showError: () => undefined } },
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
			<section class="storybookComponentStage" style="max-width: 1000px">
				<app-import-rows [file]="file" />
			</section>
		`,
	}),
} satisfies Meta<ImportRows>;

export default meta;
type Story = StoryObj<ImportRows>;

const listOf = (file: FileImportView, listed: readonly FileImportRow[]): Story => ({
	args: { file },
	decorators: [
		applicationConfig({ providers: [{ provide: FileImportsGateway, useValue: couriersRows(file, listed) }] }),
	],
});

/** One row still waits for its amount; another was answered, and a third is only marked. */
export const WaitsForAnAnswer: Story = listOf(
	couriersList({ id: 'story-rows-open', state: 'placing', run: 5, rows: 12_480, open: 1, listed: rows.length }),
	rows,
);

/** The list after the file was brought in: everything can be read and nothing changed. */
export const BroughtIn: Story = listOf(
	couriersList({ id: 'story-rows-in', state: 'brought_in', run: 9, rows: 12_480, listed: 2 }),
	rows.slice(1),
);
