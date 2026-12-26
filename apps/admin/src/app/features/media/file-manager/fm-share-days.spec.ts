import { NO_ERRORS_SCHEMA } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbActiveModal, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { expect, it, vi } from 'vitest';

import { dayLimits, pickDay, refusedDay, saidBy, writeInto } from '@core/date-rules/day-limits.testing';
import { AdminDatePipe } from '@core/i18n/admin-date.pipe';
import { MediaLibraryGateway } from '@core/media-library/media-library.gateway';
import { AuthStore } from '@core/state/auth.store';
import { FileSizePipe, PluralPipe } from '@shared/pipes/language.pipes';
import { DateBox } from '@shared/ui/date-box/date-box';

import { FmShare } from './fm-share';
import en from '../../../../../public/assets/i18n/en.json';

import type { MediaFileRow } from '@core/media-library/media-library.gateway';
import type { ShareLinkCreate, ShareLinkUpdate } from '@saha-textile/contracts';

/** The day a share link stops with (date rules, Part 9): picked, from today on, to the end of that day in India. */

const TODAY = '2026-12-26';
const FILE = {
	id: 'med_pdf',
	name: 'size-chart.pdf',
	kind: 'file',
	bytes: 10,
	location: '',
} as unknown as MediaFileRow;
/** Stops at the end of 31 December. */
const LINK = {
	id: 'lnk_1',
	assetId: 'med_pdf',
	codeEnd: 'T3vX',
	who: 'anyone',
	expiresAt: '2026-12-31T18:29:59.999Z',
	stoppedAt: null,
	stoppedBecause: null,
	opens: 0,
	lastOpenedAt: null,
	createdBy: 'adm_1',
	createdByName: 'Asha',
	createdAt: '2026-12-01T10:00:00.000Z',
	hasPassword: false,
	state: 'active',
};

async function open(links: object[] = []) {
	const gateway = {
		links: vi.fn(() => of({ visibility: 'private', publicUrl: null, publicPicture: null, links })),
		createLink: vi.fn((_file: string, _body: ShareLinkCreate) => of({ ...LINK, code: 'AbCdEfGhIjKlMnOpQrT3vX' })),
		updateLink: vi.fn((_link: string, _body: ShareLinkUpdate) => of(LINK)),
	};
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
			dayLimits(TODAY, { first: { on: TODAY, why: 'before_now' }, last: null }).provider,
			{ provide: MediaLibraryGateway, useValue: gateway },
			{ provide: AuthStore, useValue: { permissions: () => ['attachment.share'] } },
			{ provide: NgbActiveModal, useValue: { close: vi.fn(), dismiss: vi.fn() } },
			{ provide: NgbModal, useValue: { open: vi.fn() } },
			{ provide: QueryClient, useValue: { invalidateQueries: vi.fn() } },
		],
	});
	TestBed.overrideComponent(FmShare, {
		set: {
			imports: [TranslocoTestingModule, AdminDatePipe, DateBox, FileSizePipe, PluralPipe],
			schemas: [NO_ERRORS_SCHEMA],
		},
	});
	const fixture = TestBed.createComponent(FmShare);
	const share = fixture.componentInstance;
	const shown = async () => {
		fixture.detectChanges();
		await fixture.whenStable();
		fixture.detectChanges();
	};
	await share.start(FILE);
	await shown();
	const box = () => (fixture.nativeElement as HTMLElement).querySelector('app-date-box input') as HTMLInputElement;
	const pick = async (day: string) => {
		pickDay(box(), day);
		await shown();
	};
	return { share, gateway, box, pick, shown };
}

it('a new link’s day is picked: one that has passed makes no link, and text written into the page is not a day', async () => {
	const { share, gateway, box, pick, shown } = await open();
	share.expiry.set('date');
	await shown();
	expect([box().type, box().readOnly]).toEqual(['text', true]);
	writeInto(box(), '2027-01-31');
	await share.create();
	expect(share.error()).toBe('Pick the date the link stops working.');
	await pick('2026-12-25');
	expect(saidBy(box()).why).toContain('Link stops working 25 Dec 2026 has already passed.');
	await share.create();
	expect(gateway.createLink).not.toHaveBeenCalled();
	await pick(TODAY);
	expect(saidBy(box())).toEqual({ day: 'Sat, 26 Dec 2026', why: undefined });
	await share.create();
	expect(gateway.createLink).toHaveBeenCalledWith('med_pdf', {
		expiry: 'date',
		who: 'anyone',
		expiresAt: '2026-12-26T18:29:59.999Z',
	});
});

it('a link’s new day is judged too, and the day it has may stay', async () => {
	const { share, gateway, box, pick, shown } = await open([LINK]);
	share.changing.set({ id: 'lnk_1', expiry: 'date', date: '' });
	await shown();
	await pick('2026-12-20');
	expect(saidBy(box()).why).toContain('Link stops working 20 Dec 2026 has already passed.');
	await share.saveEnd();
	expect(gateway.updateLink).not.toHaveBeenCalled();
	await pick('2026-12-31');
	await share.saveEnd();
	expect(gateway.updateLink).toHaveBeenCalledWith('lnk_1', {
		expiry: 'date',
		expiresAt: '2026-12-31T18:29:59.999Z',
	});
	expect([share.lastDay(LINK.expiresAt), share.lastDay(null)]).toEqual(['2026-12-31', '']);
});

it('says the API’s refusal of a day in the same words', async () => {
	const { share, gateway } = await open();
	gateway.createLink.mockReturnValueOnce(
		throwError(() => refusedDay('shareLink.expiresAt', '2026-12-25', 'before_now')) as never,
	);
	share.expiry.set('date');
	share.date.set('2026-12-27');
	await share.create();
	expect(share.error()).toContain('Link stops working 25 Dec 2026 has already passed.');
});
