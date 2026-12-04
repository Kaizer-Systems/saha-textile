import { inject, provideAppInitializer, computed, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { applicationConfig, moduleMetadata, type Decorator, type Meta, type StoryObj } from '@storybook/angular';

import { NotificationService } from '../../../admin/src/app/data-access/services/notification.service';
import { monthChoices } from '../../../admin/src/app/features/payroll/attendance-words';
import { ExportMenu } from '../../../admin/src/app/shared/ui/export-menu/export-menu';
import { PeriodPicker } from '../../../admin/src/app/shared/ui/period-picker/period-picker';
import {
	ToolChoice,
	ToolItemDirective,
	ToolRow,
	type ToolEntry,
} from '../../../admin/src/app/shared/ui/tool-row/tool-row';
import englishWords from '../../../admin/public/assets/i18n/en.json';
import bengaliWords from '../../../admin/public/assets/i18n/bn.json';

type Language = 'en' | 'bn';

interface ToolbarArgs {
	/** The page card's width in pixels; a narrower screen narrows it further. */
	width: number;
}

const languageOf = (value: unknown): Language => (value === 'bn' ? 'bn' : 'en');

/** "December 2026" and "Dec 2026", written as the attendance page's monthLabel and monthShortLabel write them. */
const monthIn =
	(language: Language, form: 'long' | 'short') =>
	(month: string): string => {
		const [year, number] = month.split('-').map(Number) as [number, number];
		const name = new Date(Date.UTC(year, number - 1, 1)).toLocaleString(language === 'bn' ? 'bn-IN' : 'en-GB', {
			month: form,
			timeZone: 'UTC',
		});
		return `${name} ${month.slice(0, 4)}`;
	};

/** The sample business's stores; a store's name shows as typed, in either language. */
const STORES = [
	{ id: 'gariahat', name: 'Gariahat store' },
	{ id: 'behala', name: 'Behala store' },
] as const;

/** The attendance page's reports (its ATTENDANCE_REPORTS) and its three views. */
const REPORTS = ['grid', 'late', 'absences', 'leave'] as const;
const VIEWS = ['grid', 'calendar', 'penalties'] as const;
type Report = (typeof REPORTS)[number];
type View = (typeof VIEWS)[number];

/** The report list's words: its longest reads "Totals and leave" so the row fits, as on the page. */
const reportWords = (report: Report): string =>
	report === 'leave' ? 'att_report_leave_short' : `att_report_${report}`;

/** The toolbar's state and what each part lists when it is in More, as the attendance page builds them. */
function toolbar(language: Language) {
	const month = signal('2026-12');
	const store = signal<string>(STORES[0].id);
	const report = signal<Report>('grid');
	const view = signal<View>('grid');
	return {
		month,
		store,
		report,
		view,
		stores: STORES,
		reports: REPORTS,
		views: VIEWS,
		reportWords,
		months: monthChoices('2026-12', 12, 1),
		monthName: monthIn(language, 'long'),
		monthShort: monthIn(language, 'short'),
		// The story has no rows to export, so Export and its lines in More save nothing.
		exportSource: () => null,
		storeEntries: computed<ToolEntry[]>(() =>
			STORES.map((s) => ({
				id: `att_more_store_${s.id}`,
				text: s.name,
				active: s.id === store(),
				run: () => store.set(s.id),
			})),
		),
		reportEntries: computed<ToolEntry[]>(() =>
			REPORTS.map((r) => ({
				id: `att_more_report_${r}`,
				label: reportWords(r),
				active: r === report(),
				run: () => report.set(r),
			})),
		),
		viewEntries: computed<ToolEntry[]>(() =>
			VIEWS.map((v) => ({
				id: `att_more_view_${v}`,
				label: `att_view_${v}`,
				active: v === view(),
				run: () => view.set(v),
			})),
		),
		exportEntries: (['csv', 'xlsx', 'pdf'] as const).map<ToolEntry>((format) => ({
			id: `att_more_export_${format}`,
			label: `export_as_${format}`,
			run: () => undefined,
		})),
		// The pop-up to apply leave belongs to the page; here the line opens nothing.
		leaveEntries: [
			{ id: 'att_more_leave_for', label: 'att_leave_for', icon: 'ri-user-add-line', run: () => undefined },
		] satisfies ToolEntry[],
	};
}

/** The attendance page's toolbar, part for part, in a page card of the story's width. */
const template = `
	<section
		class="storybookComponentStage"
		style="width: 100%; min-height: 640px; grid-template-columns: minmax(0, 1fr); place-items: start center"
	>
		<div
			class="card mb-0"
			style="max-width: 100%"
			[style.width.px]="width"
		>
			<div class="card-body">
				<app-tool-row id="att_toolbar">
					<app-period-picker
						toolItem="month"
						id="att_month"
						[toolCompact]="6"
						[months]="months"
						[monthValue]="month()"
						[monthName]="monthName"
						[monthShortName]="monthShort"
						[anchorClass]="'form-control d-flex align-items-center justify-content-between gap-2 text-nowrap'"
						(month)="month.set($event)"
					/>
					<select
						toolItem="store"
						toolHeading="location"
						class="form-select w-auto"
						id="att_store"
						[toolFold]="5"
						[toolEntries]="storeEntries()"
						[attr.aria-label]="'location' | transloco"
						[ngModel]="store()"
						(ngModelChange)="store.set($event)"
					>
						@for (s of stores; track s.id) {
							<option [value]="s.id">{{ s.name }}</option>
						}
					</select>
					<select
						toolItem="report"
						toolHeading="att_report"
						class="form-select w-auto"
						id="att_report"
						[toolFold]="3"
						[toolEntries]="reportEntries()"
						[attr.aria-label]="'att_report' | transloco"
						[ngModel]="report()"
						(ngModelChange)="report.set($event)"
					>
						@for (r of reports; track r) {
							<option [value]="r">{{ reportWords(r) | transloco }}</option>
						}
					</select>
					<div
						toolItem="view"
						toolHeading="att_view"
						[toolCompact]="4"
						[toolFold]="7"
						[toolEntries]="viewEntries()"
					>
						<div
							toolWide
							class="btn-group"
							role="group"
							[attr.aria-label]="'att_view' | transloco"
						>
							@for (v of views; track v) {
								<button
									type="button"
									class="btn btn-sm"
									[id]="'att_view_' + v"
									[class.btn-theme]="view() === v"
									[class.btn-outline]="view() !== v"
									[attr.aria-pressed]="view() === v"
									(click)="view.set(v)"
								>
									{{ 'att_view_' + v | transloco }}
								</button>
							}
						</div>
						<app-tool-choice
							toolNarrow
							class="d-none"
							id="att_view_menu"
							label="att_view"
							[entries]="viewEntries()"
						/>
					</div>
					<app-export-menu
						toolEnd
						toolItem="export"
						toolHeading="export_menu"
						id="att_export"
						[toolFold]="2"
						[toolEntries]="exportEntries"
						[iconOnly]="true"
						[source]="exportSource"
					/>
					<button
						toolEnd
						toolItem="leave"
						type="button"
						class="btn btn-outline text-nowrap"
						id="att_leave_for"
						[toolFold]="1"
						[toolEntries]="leaveEntries"
						[title]="'att_leave_for' | transloco"
					>
						<i class="ri-user-add-line"></i>
						{{ 'att_leave_apply' | transloco }}
					</button>
				</app-tool-row>
			</div>
		</div>
	</section>
`;

/** The admin's own words in both languages, and the story's language (its `language` parameter) chosen. */
const inLanguage: Decorator<ToolbarArgs> = (story, context) =>
	applicationConfig<ToolbarArgs>({
		providers: [
			{ provide: NotificationService, useValue: { showError: () => undefined } },
			provideAppInitializer(() => {
				const words = inject(TranslocoService);
				words.setTranslation(englishWords, 'en', { merge: true });
				words.setTranslation(bengaliWords, 'bn', { merge: true });
				// Storybook's own Transloco knows English alone, and would read "bn" as a scope of it.
				words.setAvailableLangs(['en', 'bn']);
				words.setActiveLang(languageOf(context.parameters['language']));
			}),
		],
	})(story, context);

/** Opens More once the row has fitted itself to its width, after the admin's font has arrived. */
const openMore: StoryObj<ToolbarArgs>['play'] = async ({ canvasElement }) => {
	await document.fonts.ready;
	for (let frame = 0; frame < 60; frame++) {
		const more = canvasElement.querySelector<HTMLButtonElement>('#att_toolbar_more');
		if (more?.parentElement && !more.parentElement.classList.contains('d-none')) {
			more.click();
			return;
		}
		await new Promise((done) => requestAnimationFrame(done));
	}
};

/**
 * The tool row (`app-tool-row`): a toolbar that stays one line at every width, shown here as Payroll ›
 * Attendance uses it. Its parts are the month, the store, the report list, the Days · Calendar · Penalties
 * switch, Export (a menu) and Apply leave. When the row is short of room its parts give way one step at a
 * time, in the order the page numbers them: Apply leave folds into More first, then Export (keeping CSV,
 * Excel and PDF under its own heading), then the report list; the switch becomes one button showing the
 * current choice (`app-tool-choice`); then the store folds, the month shows its short name, and last the
 * switch folds too. The month never folds. More lists each folded part under its own heading and marks the
 * current choice.
 *
 * The row measures itself again whenever its width or its words change, before the browser paints, so it
 * is never seen on two lines. Drag the width control (the page card's width) to watch the parts fold and
 * come back. Picking a month, store, report or view works as on the page; Export and Apply leave do
 * nothing in the story.
 */
const meta = {
	title: 'Admin/Layout/Tool Row',
	component: ToolRow,
	tags: ['autodocs'],
	decorators: [
		moduleMetadata({
			imports: [FormsModule, TranslocoModule, ToolItemDirective, ToolChoice, PeriodPicker, ExportMenu],
		}),
		inLanguage,
	],
	parameters: {
		application: 'admin',
		language: 'en',
	},
	args: {
		width: 1180,
	},
	argTypes: {
		width: { control: { type: 'range', min: 300, max: 1300, step: 10 } },
	},
	render: (args, { parameters }) => ({
		props: { ...args, ...toolbar(languageOf(parameters['language'])) },
		template,
	}),
} satisfies Meta<ToolbarArgs>;

export default meta;
type Story = StoryObj<ToolbarArgs>;

/** A wide page card (1180 px): every part on the row, and no More. */
export const Wide: Story = {};

/** A card 1000 px wide: Apply leave and Export are in More, Export keeping its three formats under its heading. */
export const Narrower: Story = {
	args: { width: 1000 },
	play: openMore,
};

/**
 * A tablet's card (720 px): the switch is one button showing Days, and the report list, Export and Apply
 * leave are in More.
 */
export const Tablet: Story = {
	args: { width: 720 },
	play: openMore,
};

/**
 * A phone's card (358 px): the month shows its short name, and the store, the report list, the view,
 * Export and Apply leave are in More, each under its own heading.
 */
export const Phone: Story = {
	args: { width: 358 },
	play: openMore,
};

/** The same toolbar in বাংলা, every word from the admin's Bengali words, on the wide card. */
export const InBengali: Story = {
	parameters: { language: 'bn' },
};

/** বাংলা on a phone, More open: the folded parts under their Bengali headings. */
export const InBengaliOnAPhone: Story = {
	args: { width: 358 },
	parameters: { language: 'bn' },
	play: openMore,
};
