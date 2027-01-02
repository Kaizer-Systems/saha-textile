import { NO_ERRORS_SCHEMA, type Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { of, throwError } from 'rxjs';
import { expect, it, vi } from 'vitest';

import {
	dayLimits,
	pickDay,
	pickRange,
	rangeSaid,
	refusedDay,
	saidBy,
	writeInto,
} from '@core/date-rules/day-limits.testing';
import { AdminDatePipe } from '@core/i18n/admin-date.pipe';
import { type GoLiveView, PageBuilderGateway, type PageSection } from '@core/page-builder/page-builder.gateway';
import { LanguageNamePipe, PluralPipe } from '@shared/pipes/language.pipes';
import { DateBox } from '@shared/ui/date-box/date-box';
import { RangeBox } from '@shared/ui/range-box/range-box';

import { newSection, pictureFor } from './builder-state';
import { PbGoLive } from './pb-go-live';
import { PbPicture } from './pb-picture';
import { PbSectionForm } from './pb-section-form';
import en from '../../../../../public/assets/i18n/en.json';

/** When a page goes live and ends, and when a section or a picture shows (date rules, Part 9): picked, from now on. */

const TODAY = '2026-12-26';
const GONE = '2026-10-31T18:30:00.000Z';

async function open<T>(component: Type<T>, gateway: object, start: (made: T) => void, inputs: Record<string, unknown>) {
	const modal = { close: vi.fn(), dismiss: vi.fn() };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			TranslocoTestingModule.forRoot({
				langs: { en },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			dayLimits(TODAY, { first: { on: `${TODAY}T04:30:00.000Z`, why: 'before_now' }, last: null }).provider,
			{ provide: NgbActiveModal, useValue: modal },
			{ provide: PageBuilderGateway, useValue: gateway },
		],
	});
	TestBed.overrideComponent(component, {
		set: {
			imports: [TranslocoTestingModule, DateBox, RangeBox, AdminDatePipe, LanguageNamePipe, PluralPipe],
			schemas: [NO_ERRORS_SCHEMA],
		},
	});
	const fixture = TestBed.createComponent(component);
	for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value);
	start(fixture.componentInstance);
	const page = fixture.nativeElement as HTMLElement;
	const shown = async () => {
		fixture.detectChanges();
		await fixture.whenStable();
		fixture.detectChanges();
	};
	await shown();
	const box = (id: string) => page.querySelector(`#${id}`) as HTMLInputElement;
	const pick = async (id: string, at: string) => {
		pickDay(box(id), at);
		await shown();
	};
	const pickBoth = async (id: string, from: string, to: string) => {
		pickRange(box(id), from, to);
		await shown();
	};
	return { made: fixture.componentInstance, modal, page, box, pick, pickBoth, shown, fixture };
}

const view = (problems: GoLiveView['problems'] = []): GoLiveView => ({
	layoutId: 'lay_winter',
	layoutName: 'Winter weddings',
	draftRevisionId: 'rev_5',
	problems,
	waitingPictures: 0,
	liveLayoutName: null,
	changes: { firstTime: true, list: [], newPictures: 0 },
	budget: [],
	summary: { sections: 1, sliders: 0, sliderPictures: 0, earlyPictures: 0 },
	notes: [],
	linkedBlocks: [],
	handBackTo: [{ layoutId: 'lay_today', name: 'Today’s home page' }],
	naturalHandBack: null,
	canGoLive: true,
});

async function goLive(problems: GoLiveView['problems'] = []) {
	const gateway = {
		goLive: vi.fn((_id: string, _request: object) => of({ state: 'scheduled', page: {} })),
		goLiveView: vi.fn(() => of(view())),
	};
	const popup = await open(
		PbGoLive,
		gateway,
		(made) => made.start('lay_winter', view(problems), ['en'], { hero: 'Three pieces', news: 'Newsletter' }),
		{},
	);
	return { ...popup, gateway };
}

it('goes live at a time from now on and ends after it, or it isn’t sent', async () => {
	const { made, gateway, box, pick, shown } = await goLive();
	expect(made.canGo()).toBe(true);
	for (const id of ['pb_from', 'pb_until']) {
		expect([box(id).type, box(id).readOnly, box(id).value]).toEqual(['text', true, '']);
		// A time written into the page's own HTML is no time picked.
		writeInto(box(id), '2099-01-01T00:00');
	}
	await shown();
	expect([made.when(), made.ends(), made.canGo()]).toEqual(['now', 'another', true]);
	// Picking a time says that it is meant.
	await pick('pb_from', '2026-12-26T08:00');
	expect([made.when(), made.canGo()]).toEqual(['at', false]);
	expect(saidBy(box('pb_from')).why).toContain('Goes live 26 Dec 2026, 8:00 am has already passed.');
	await pick('pb_from', '2027-01-01T00:00');
	expect(made.canGo()).toBe(true);
	await pick('pb_until', '2026-12-31T23:59');
	expect([made.ends(), made.canGo()]).toEqual(['at', false]);
	expect(saidBy(box('pb_until')).why).toContain('Ends 31 Dec 2026, 11:59 pm is not after the start');
	await made.go();
	expect(gateway.goLive).not.toHaveBeenCalled();
	await pick('pb_until', '2027-01-31T23:59');
	await made.go();
	expect(gateway.goLive.mock.lastCall?.[1]).toMatchObject({
		from: '2026-12-31T18:30:00.000Z',
		until: '2027-01-31T18:29:00.000Z',
	});
});

it('a time taken out again leaves the choice, and one not asked for holds nothing', async () => {
	const { made, pick, shown } = await goLive();
	await pick('pb_from', '2026-12-26T08:00');
	await pick('pb_from', '');
	expect([made.when(), made.canGo()]).toEqual(['at', false]);
	await pick('pb_until', '2026-12-25T08:00');
	await pick('pb_until', '');
	expect([made.ends(), made.canGo()]).toEqual(['at', false]);
	await pick('pb_from', '2026-12-26T08:00');
	made.when.set('now');
	made.ends.set('another');
	await shown();
	expect(made.canGo()).toBe(true);
});

it('names each section and picture whose day has passed, in the words of its box, and goes to it', async () => {
	const day = { why: 'before_now', sent: GONE, boundary: `${TODAY}T04:30:00.000Z`, today: TODAY };
	const works = { first: `${TODAY}T04:30:00.000Z`, last: null };
	const { made, page, modal } = await goLive([
		{ kind: 'show_days', sectionId: 'news', type: 'newsletter', field: 'until', day: { ...day, works } },
		{
			kind: 'show_days',
			sectionId: 'hero',
			piece: 'main',
			picture: 1,
			field: 'from',
			day: { ...day, works: null, none: { on: `${TODAY}T04:30:00.000Z`, why: 'before_now' } },
		},
	]);
	expect(made.canGo()).toBe(false);
	const list = page.querySelector('[data-check="days"]') as HTMLElement;
	const text = list.textContent?.replace(/\s+/g, ' ') ?? '';
	expect(text).toContain('2 days to pick again');
	expect(text).toContain('Newsletter → Show until 1 Nov 2026, 12:00 am has already passed.');
	expect(text).toMatch(/Three pieces · .+ · picture 2 → Show from 1 Nov 2026, 12:00 am has already passed\./);
	list.querySelector('button')?.click();
	expect(modal.close).toHaveBeenCalledWith({ kind: 'go_to', problem: made.dayProblems()[0] });
	expect(made.dayLine({ kind: 'show_days' })).toBe('');
});

it('says the API’s refusal of a time in the same words', async () => {
	const { made, gateway } = await goLive();
	gateway.goLive.mockReturnValueOnce(throwError(() => refusedDay('pageSwitch.from', GONE, 'before_now')) as never);
	await made.go();
	expect(made.error()).toContain('Goes live 1 Nov 2026, 12:00 am has already passed.');
});

it('a section shows from now on, and a day the draft was saved with may stay', async () => {
	const section = { ...newSection('newsletter', []), from: GONE } as PageSection;
	const { made, box, pickBoth, shown, fixture } = await open(PbSectionForm, {}, (form) => form.tab.set('look'), {
		section,
		saved: section,
		locale: 'en',
	});
	const sent: PageSection[] = [];
	made.changed.subscribe((next) => sent.push(next));
	expect(rangeSaid(box('pb_days'))).toEqual({
		days: 'From 1 Nov 2026, no end',
		times: ['00:00', ''],
		why: undefined,
	});
	await pickBoth('pb_days', '2026-11-01T00:00', '2027-01-31T23:59');
	expect(sent.at(-1)).toMatchObject({ from: GONE, until: '2027-01-31T18:29:00.000Z' });
	// The same day in a section the draft doesn't have yet is a new one.
	fixture.componentRef.setInput('saved', null);
	await shown();
	expect(rangeSaid(box('pb_days')).why).toContain('Show from 1 Nov 2026, 12:00 am has already passed.');
	// Somebody else is editing: nothing can be picked.
	fixture.componentRef.setInput('readOnly', true);
	await shown();
	expect(box('pb_days').getAttribute('aria-disabled')).toBe('true');
});

it('a picture whose end is before its start isn’t handed back', async () => {
	const picture = { ...pictureFor('med_1', null), from: GONE };
	const { made, modal, page, box, pickBoth } = await open(
		PbPicture,
		{ wordsMap: () => of({ bands: [] }) },
		(popup) => popup.start(picture, 'en', false),
		{},
	);
	const done = () => page.querySelector('#pb_picture_done') as HTMLButtonElement;
	expect(rangeSaid(box('pb_pic_days')).why).toBeUndefined();
	expect(done().disabled).toBe(false);
	await pickBoth('pb_pic_days', '2027-02-01T00:00', '2027-01-31T23:59');
	expect(rangeSaid(box('pb_pic_days')).why).toContain('is not before the end');
	expect(done().disabled).toBe(true);
	made.done();
	expect(modal.close).not.toHaveBeenCalled();
	await pickBoth('pb_pic_days', '2027-02-01T00:00', '2027-02-28T23:59');
	made.done();
	expect(modal.close.mock.lastCall?.[0]).toMatchObject({
		from: '2027-01-31T18:30:00.000Z',
		until: '2027-02-28T18:29:00.000Z',
	});
});
