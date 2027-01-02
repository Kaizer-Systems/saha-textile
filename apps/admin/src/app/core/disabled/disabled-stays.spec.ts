// The calendar's own words are marked for $localize, which the app loads in main.ts.
import '@angular/localize/init';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import {
	ApplicationRef,
	ChangeDetectionStrategy,
	Component,
	inject,
	NgZone,
	RendererFactory2,
	signal,
	type Type,
} from '@angular/core';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { FormControl, FormGroup, FormsModule, ReactiveFormsModule } from '@angular/forms';
import { provideAnimations } from '@angular/platform-browser/animations';
import { ActivatedRoute, convertToParamMap, provideRouter, Router } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbActiveModal, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { Select2 } from 'ng-select2-component';
import { NEVER } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DateRulesGateway } from '@core/date-rules/date-rules.gateway';
import { Redirect } from '@features/redirect/redirect';
import { DateBox } from '@shared/ui/date-box/date-box';
import { provideSearchThreshold } from '@shared/ui/select/search-threshold';

import { provideDisabledStays } from './disabled-stays';

/** What each field gives its page when somebody changes it. */
const TAKEN = {
	typed: '',
	model: '',
	tick: '',
	way: '',
	list: '',
	note: '',
	file: '',
	grouped: '',
	attribute: '',
	read: '',
};

@Component({
	selector: 'app-every-kind',
	imports: [DateBox, FormsModule, ReactiveFormsModule, Select2],
	template: `
		<form [formGroup]="form">
			<input
				id="typed"
				formControlName="typed"
			/>
		</form>
		<input
			id="model"
			[disabled]="off()"
			[ngModel]="taken.model"
			(ngModelChange)="taken.model = $event"
		/>
		<input
			id="tick"
			type="checkbox"
			[disabled]="off()"
			(change)="taken.tick = 'changed'"
		/>
		<input
			id="way"
			type="radio"
			[disabled]="off()"
			(change)="taken.way = 'changed'"
		/>
		<select
			id="list"
			[disabled]="off()"
			(change)="taken.list = $any($event.target).value"
		>
			<option value="kept">Kept</option>
			<option value="changed">Changed</option>
		</select>
		<select
			id="choice"
			(change)="later = $any($event.target).value"
		>
			<option value="kept">Kept</option>
			<option
				id="option"
				value="gone"
				[disabled]="off()"
			>
				Gone
			</option>
		</select>
		<textarea
			id="note"
			[disabled]="off()"
			(input)="taken.note = $any($event.target).value"
		></textarea>
		<input
			id="file"
			type="file"
			[disabled]="off()"
			(change)="taken.file = 'changed'"
		/>
		<input
			id="attribute"
			[attr.disabled]="off() ? '' : null"
			(input)="taken.attribute = 'changed'"
		/>
		<button
			id="press"
			type="button"
			[disabled]="off()"
			(click)="pressed = pressed + 1"
		>
			<i id="icon"></i>
		</button>
		<fieldset
			id="group"
			[disabled]="off()"
		>
			<input
				id="grouped"
				(input)="taken.grouped = 'changed'"
			/>
			<div
				id="beside"
				(click)="beside = beside + 1"
			></div>
		</fieldset>
		<a
			id="link"
			[attr.disabled]="off() ? '' : null"
			(click)="followed = followed + 1"
		>
			Link
		</a>
		@for (row of rows(); track row) {
			<input
				[id]="row"
				[disabled]="off()"
				(input)="later = row"
			/>
		}
		<select2
			id="theme"
			[disabled]="off()"
			[data]="[{ value: 'a', label: 'A' }]"
			(update)="picked = true"
		/>
		<input
			id="read"
			[readonly]="off()"
			(click)="pressed = pressed + 1"
			(input)="taken.read = 'changed'"
		/>
		<textarea
			id="shown"
			readonly
			(change)="later = 'shown'"
		></textarea>
		<app-date-box
			field="order.shippedOn"
			boxId="day"
			[disabled]="off()"
		/>
		<input
			id="always"
			disabled
			(input)="later = 'always'"
		/>
	`,
	changeDetection: ChangeDetectionStrategy.OnPush,
})
class EveryKind {
	readonly off = signal(true);
	readonly rows = signal<readonly string[]>([]);
	readonly form = new FormGroup({ typed: new FormControl({ value: 'kept', disabled: true }) });
	readonly taken = { ...TAKEN };
	pressed = 0;
	beside = 0;
	followed = 0;
	later = '';
	picked = false;

	open() {
		this.off.set(false);
		this.form.enable();
	}
}

@Component({
	template: `
		<input
			id="in-pop-up"
			[disabled]="off()"
			(input)="taken = true"
		/>
	`,
	changeDetection: ChangeDetectionStrategy.OnPush,
})
class PopUp {
	readonly modal = inject(NgbActiveModal);
	readonly off = signal(true);
	taken = false;
}

/** The kinds a value is changed in, each with the event a browser sends. */
const KINDS = [
	['typed', 'input'],
	['model', 'input'],
	['tick', 'change'],
	['way', 'change'],
	['list', 'change'],
	['note', 'input'],
	['file', 'change'],
	['attribute', 'input'],
	['grouped', 'input'],
	['read', 'input'],
] as const;

const field = <T extends HTMLElement = HTMLInputElement>(id: string) => document.getElementById(id) as T;
/** As in the browser's tools: what closes a field is taken out of the page's HTML. */
const takeOut = (id: string) => {
	for (const closed of ['disabled', 'readonly']) field(id).removeAttribute(closed);
};
/** Whether a field takes nothing: disabled, itself or with its group, or only to read. */
const closed = (id: string) => field(id).matches(':disabled') || field(id).readOnly === true;
/** What hears of a change in the page is told before anything else happens. */
const heard = () => Promise.resolve();
/** Changes the value as a person does, or a script in the browser's console. */
const change = (id: string, event: string) => {
	const box = field(id);
	if (box.type !== 'file') box.value = 'changed';
	box.dispatchEvent(new Event(event, { bubbles: true }));
};

describe('a field the admin disabled, opened with the browser’s tools', () => {
	let fixture: ComponentFixture<unknown>;
	const show = async <T>(page: Type<T>, providers: unknown[] = []) => {
		TestBed.configureTestingModule({
			imports: [
				TranslocoTestingModule.forRoot({ langs: { en: {} }, translocoConfig: { availableLangs: ['en'] } }),
			],
			providers: [
				{ provide: DateRulesGateway, useValue: { bounds: () => NEVER } },
				provideAnimations(),
				provideDisabledStays(),
				provideSearchThreshold(),
				...(providers as []),
			],
		});
		const made = TestBed.createComponent(page);
		fixture = made;
		document.body.append(made.nativeElement);
		await settled();
		return made.componentInstance;
	};
	const settled = async () => {
		fixture.detectChanges();
		await fixture.whenStable();
		fixture.detectChanges();
	};
	afterEach(() => {
		fixture.nativeElement.remove();
		TestBed.resetTestingModule();
	});

	it.each([...KINDS.map(([id]) => id), 'option', 'press', 'group', 'always', 'shown'])(
		'is disabled again before anybody can use it: %s',
		async (id) => {
			await show(EveryKind);
			// A field in a disabled group has no `disabled` of its own: the group is opened.
			const opened = id === 'grouped' ? 'group' : id;
			takeOut(opened);
			expect(closed(opened)).toBe(false);
			await heard();
			expect(closed(opened)).toBe(true);
		},
	);

	it.each(KINDS)('gives its page nothing that a script sends in the same breath: %s', async (id, event) => {
		const page = await show(EveryKind);
		takeOut(id === 'grouped' ? 'group' : id);
		change(id, event);
		await settled();
		expect(page.taken).toEqual(TAKEN);
		expect(page.form.getRawValue()).toEqual({ typed: 'kept' });
		expect(page.form.dirty).toBe(false);
	});

	it('is not pressed, nor the icon in it', async () => {
		const page = await show(EveryKind);
		for (const id of ['press', 'icon']) {
			takeOut('press');
			field(id).click();
		}
		takeOut('always');
		change('always', 'input');
		expect([page.pressed, page.later]).toEqual([0, '']);
	});

	it('takes no row of a list that is disabled, and every other one', async () => {
		const page = await show(EveryKind);
		const choose = (value: string) => {
			field('choice').value = value;
			field('choice').dispatchEvent(new Event('change', { bubbles: true }));
			return page.later;
		};
		takeOut('option');
		expect(choose('gone')).toBe('');
		expect(choose('kept')).toBe('kept');
		page.open();
		await settled();
		expect(choose('gone')).toBe('gone');
	});

	it('keeps a theme dropdown shut, whose state is not in the page at all', async () => {
		const page = await show(EveryKind);
		const list = field('theme').querySelector<HTMLElement>('[role=combobox]');
		list?.removeAttribute('aria-disabled');
		list?.click();
		await settled();
		expect(list?.getAttribute('aria-expanded')).toBe('false');
		/** Clicks the row of the list, which stands in the page also while it is shut; its page is told a moment later. */
		const pick = async () => {
			field('theme').querySelector<HTMLElement>('[role=option]')?.click();
			await new Promise((told) => setTimeout(told));
			return page.picked;
		};
		expect(await pick()).toBe(false);
		page.open();
		await settled();
		expect(await pick()).toBe(true);
	});

	it('opens no calendar for a date that is disabled, from its box or its button', async () => {
		const page = await show(EveryKind);
		const openers = () => [
			...document.querySelectorAll<HTMLInputElement>('app-date-box input, app-date-box button'),
		];
		/** Whether the calendar opens from the box, and from the button beside it. */
		const opens = () =>
			openers().map((opener) => {
				opener.click();
				fixture.detectChanges();
				const open = !!document.querySelector('app-date-box .show, [ngbdropdownmenu].show');
				field('day').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
				fixture.detectChanges();
				return open;
			});
		for (const opener of openers()) opener.removeAttribute('disabled');
		expect(opens()).toEqual([false, false]);
		await heard();
		expect(openers().every((opener) => opener.disabled)).toBe(true);
		page.open();
		await settled();
		expect(opens()).toEqual([true, true]);
	});

	it.each(KINDS)('takes the value at once when the admin itself opened it: %s', async (id, event) => {
		const page = await show(EveryKind);
		page.open();
		await settled();
		change(id, event);
		expect({ ...page.taken, ...page.form.getRawValue() }[id]).toBe('changed');
		await heard();
		expect(closed(id)).toBe(false);
	});

	it('is pressed once the admin opened it, and disabled again when the admin closes it', async () => {
		const page = await show(EveryKind);
		page.open();
		await settled();
		field('icon').click();
		expect(page.pressed).toBe(1);
		page.off.set(true);
		await settled();
		takeOut('press');
		await heard();
		expect(field<HTMLButtonElement>('press').disabled).toBe(true);
	});

	it('is clicked while it is only to read, as a date is to open its calendar, and takes no value', async () => {
		const page = await show(EveryKind);
		field('read').click();
		expect(page.pressed).toBe(1);
		takeOut('shown');
		change('shown', 'change');
		expect(page.later).toBe('');
	});

	it('leaves alone a link that only looks disabled, and what is no field in a disabled group', async () => {
		const page = await show(EveryKind);
		field('link').click();
		// Sent to it, as a browser does: the test's page takes everything in a disabled group for a field.
		field('beside').dispatchEvent(new MouseEvent('click', { bubbles: true }));
		document.dispatchEvent(new Event('change'));
		expect([page.followed, page.beside]).toEqual([1, 1]);
		field('link').removeAttribute('disabled');
		await heard();
		expect(field('link').hasAttribute('disabled')).toBe(false);
	});

	it('holds in a list drawn later, and opens there with the rest', async () => {
		const page = await show(EveryKind);
		page.rows.set(['row-1']);
		await settled();
		takeOut('row-1');
		change('row-1', 'input');
		expect(page.later).toBe('');
		page.open();
		page.rows.set(['row-1', 'row-2']);
		await settled();
		change('row-2', 'input');
		expect(page.later).toBe('row-2');
	});

	it('holds in a pop-up, and opens there too', async () => {
		await show(EveryKind);
		const popUp = TestBed.inject(NgbModal).open(PopUp, { animation: false });
		const page = popUp.componentInstance as PopUp;
		await settled();
		takeOut('in-pop-up');
		change('in-pop-up', 'input');
		await heard();
		expect([page.taken, field('in-pop-up').disabled]).toEqual([false, true]);
		page.off.set(false);
		TestBed.inject(ApplicationRef).tick();
		change('in-pop-up', 'input');
		expect([page.taken, field('in-pop-up').disabled]).toEqual([true, false]);
		page.modal.close();
	});

	it('costs no screen another look', async () => {
		await show(EveryKind);
		const looked = vi.fn();
		const looks = TestBed.inject(NgZone).onMicrotaskEmpty.subscribe(looked);
		takeOut('press');
		await heard();
		expect(field<HTMLButtonElement>('press').disabled).toBe(true);
		expect(looked).not.toHaveBeenCalled();
		looks.unsubscribe();
	});

	it('asks the same renderer once, however often a screen is drawn with it, and ends with the app', async () => {
		await show(EveryKind);
		const factory = TestBed.inject(RendererFactory2);
		const drawn = factory.createRenderer(null, null);
		const { setProperty } = drawn;
		expect(factory.createRenderer(null, null)).toBe(drawn);
		expect(drawn.setProperty).toBe(setProperty);
		const press = field<HTMLButtonElement>('press');
		TestBed.resetTestingModule();
		document.body.append(press);
		press.disabled = false;
		await heard();
		expect(press.disabled).toBe(false);
		press.remove();
	});

	it('saves an old address under its own path, whatever was typed over it in an opened box', async () => {
		const row = { id: '1', sourcePath: '/gone', statusCode: 301, targetPath: '/new', reason: 'slug_change' };
		const url = `/redirect/edit/${encodeURIComponent(row.sourcePath)}`;
		const snapshot = { queryParamMap: convertToParamMap({}), url: [] };
		TestBed.configureTestingModule({ providers: [provideRouter([])] });
		vi.spyOn(Router.prototype, 'url', 'get').mockReturnValue(url);
		const page = await show(Redirect, [
			provideHttpClient(),
			provideHttpClientTesting(),
			{ provide: ActivatedRoute, useValue: { snapshot } },
		]);
		const api = TestBed.inject(HttpTestingController);
		api.expectOne(({ method }) => method === 'GET').flush([{ ...row, updatedAt: '2027-01-01T04:30:00.000Z' }]);
		await settled();
		expect(field('sourcePath').disabled).toBe(true);

		takeOut('sourcePath');
		change('sourcePath', 'input');
		const target = field('targetPath');
		target.value = '/newer';
		target.dispatchEvent(new Event('input', { bubbles: true }));
		page.save();

		const { request } = api.expectOne(({ method }) => method === 'POST');
		expect(request.body).toMatchObject({ sourcePath: '/gone', targetPath: '/newer' });
		await heard();
		expect(field('sourcePath').disabled).toBe(true);
		vi.restoreAllMocks();
	});
});
