import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { FormControl, FormGroup, FormsModule, ReactiveFormsModule } from '@angular/forms';

import { Select2, type Select2Data } from 'ng-select2-component';
import { beforeEach, describe, expect, it } from 'vitest';

import { applyDisabledState } from './disabled-state';
import { isOff } from './select.testing';

/** A theme dropdown shows that it is disabled, whoever disabled it: its form's control, its model or its own input. */
@Component({
	imports: [FormsModule, ReactiveFormsModule, Select2],
	template: `
		<form [formGroup]="form">
			<select2
				id="type"
				formControlName="type"
				[data]="rows"
			/>
			@if (more()) {
				<select2
					id="status"
					formControlName="status"
					[data]="rows"
				/>
			}
		</form>
		<select2
			id="model"
			[data]="rows"
			[(ngModel)]="picked"
			[disabled]="closed()"
		/>
		<select2
			id="plain"
			[data]="rows"
			[value]="picked"
			[disabled]="closed()"
			(update)="told = told + 1"
		/>
		<select2
			id="many"
			multiple
			resettable
			[data]="rows"
			[value]="['simple']"
			[disabled]="closed()"
			(update)="told = told + 1"
		/>
	`,
})
class Lists {
	readonly rows: Select2Data = [
		{ value: 'simple', label: 'Simple' },
		{ value: 'variable', label: 'Variable' },
	];
	readonly form = new FormGroup({
		type: new FormControl('simple'),
		status: new FormControl({ value: 'simple', disabled: true }),
	});
	readonly more = signal(false);
	readonly closed = signal(false);
	picked = 'simple';
	told = 0;
}

async function drawn() {
	const fixture = TestBed.createComponent(Lists);
	const settle = async () => {
		fixture.detectChanges();
		await fixture.whenStable();
		fixture.detectChanges();
		// The library tells its page what was picked a moment later.
		await new Promise((told) => setTimeout(told));
	};
	await settle();
	/** Whether a list is disabled, has the theme's class for it, and says so to a screen reader. */
	const shown = (id: string) => {
		const list = (fixture.nativeElement as HTMLElement).querySelector(`#${id}`);
		const said = list?.querySelector('[role=combobox]')?.getAttribute('aria-disabled');
		return [isOff(list), !!list?.querySelector('.select2-container--disabled'), said === 'true'];
	};
	/** Clicks a row of a list in the page, shut or open: as somebody who shows a hidden list with the browser's tools. */
	const clickRow = async (id: string, at: number) => {
		(fixture.nativeElement as HTMLElement).querySelectorAll<HTMLElement>(`#${id} [role=option]`)[at]?.click();
		await settle();
	};
	const listOf = (id: string) =>
		fixture.debugElement.query(({ nativeElement }) => (nativeElement as HTMLElement).id === id)
			.componentInstance as Select2;
	return { page: fixture.componentInstance, settle, shown, clickRow, listOf };
}
const DISABLED = [true, true, true];
const OPEN = [false, false, false];

describe('a theme dropdown that is disabled', () => {
	beforeEach(() => {
		// Twice: applied again, it stands over the library's own handler, not over itself.
		applyDisabledState();
		applyDisabledState();
	});

	it('shows it when its control is disabled, and opens again with it', async () => {
		const { page, settle, shown } = await drawn();
		expect(shown('type')).toEqual(OPEN);
		page.form.controls.type.disable({ emitEvent: false });
		await settle();
		expect(shown('type')).toEqual(DISABLED);
		page.form.enable();
		await settle();
		expect(shown('type')).toEqual(OPEN);
	});

	it('shows it from the first when its control was disabled before it was drawn', async () => {
		const { page, settle, shown } = await drawn();
		page.more.set(true);
		await settle();
		expect(shown('status')).toEqual(DISABLED);
	});

	it('shows it when the whole form is disabled', async () => {
		const { page, settle, shown } = await drawn();
		page.more.set(true);
		page.form.disable();
		await settle();
		expect([shown('type'), shown('status')]).toEqual([DISABLED, DISABLED]);
	});

	it('follows its own input as before, with a model or without', async () => {
		const { page, settle, shown } = await drawn();
		expect([shown('model'), shown('plain')]).toEqual([OPEN, OPEN]);
		page.closed.set(true);
		await settle();
		expect([shown('model'), shown('plain')]).toEqual([DISABLED, DISABLED]);
		page.closed.set(false);
		await settle();
		expect([shown('model'), shown('plain')]).toEqual([OPEN, OPEN]);
	});

	it('takes no row that is clicked in its hidden list, and takes it again once it is open', async () => {
		const { page, settle, clickRow } = await drawn();
		page.form.controls.type.disable();
		page.closed.set(true);
		await settle();
		for (const id of ['type', 'model', 'plain', 'many']) await clickRow(id, 1);
		expect([page.form.getRawValue().type, page.picked, page.told]).toEqual(['simple', 'simple', 0]);
		page.form.enable();
		page.closed.set(false);
		await settle();
		for (const id of ['plain', 'type', 'model']) await clickRow(id, 1);
		expect([page.form.getRawValue().type, page.picked, page.told]).toEqual(['variable', 'variable', 1]);
	});

	it('is neither cleared, nor filled, nor picked in with the keys', async () => {
		const { page, settle, listOf } = await drawn();
		const many = listOf('many');
		const enter = () => {
			many['hoveringOption'].set(page.rows[1] as never);
			many.keyDown(new KeyboardEvent('keydown', { key: 'Enter' }));
		};
		const chosen = () => [many.selectedOption].flat().map((row) => row?.value);
		page.closed.set(true);
		await settle();
		for (const press of [() => many.reset(), () => many.selectAll(), enter]) press();
		await settle();
		expect([chosen(), page.told]).toEqual([['simple'], 0]);
		page.closed.set(false);
		await settle();
		enter();
		await settle();
		expect([chosen(), page.told > 0]).toEqual([['simple', 'variable'], true]);
		many.reset();
		await settle();
		expect(chosen()).toEqual([]);
	});
});
