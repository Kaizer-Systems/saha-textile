import { NO_ERRORS_SCHEMA } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { QueryClient } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { expect, it, vi } from 'vitest';

import { dayLimits, pickDay, refusedDay, saidBy, writeInto } from '@core/date-rules/day-limits.testing';
import { AuthStore } from '@core/state/auth.store';
import { newZoneRule } from '@core/zones/zone-blocks';
import { ZonesGateway } from '@core/zones/zones.gateway';
import { NotificationService } from '@data-access/services/notification.service';
import { ProductService } from '@data-access/services/product.service';
import { DateBox } from '@shared/ui/date-box/date-box';

import { ZoneEditor } from './zone-editor';
import en from '../../../../public/assets/i18n/en.json';

import type { PriceZone, PriceZoneWrite, ZoneRule } from '@saha-textile/contracts';

/** When a rule of a price zone applies (date rules, Part 9): picked, from now on, the end after the start. */

vi.mock('@data-access/queries/category.queries', () => ({ injectCategoriesQuery: () => ({ data: () => undefined }) }));

const TODAY = '2026-12-26';
const rule = (id: string, validFrom: string | null, validUntil: string | null): ZoneRule => ({
	...newZoneRule('allProducts'),
	id,
	validFrom,
	validUntil,
});
/** On since 1 November, until the end of the year. */
const running = rule('r_1', '2026-10-31T18:30:00.000Z', '2026-12-31T18:29:00.000Z');

async function open() {
	const zone = { id: 'zone_1', code: 'WHOLESALE', name: 'Wholesale', description: '', status: 'live', revision: 3 };
	const stored = { ...zone, system: false, rules: [running] } as unknown as PriceZone;
	const gateway = {
		get: vi.fn(() => of(stored)),
		save: vi.fn((_id: string | null, sent: PriceZoneWrite) => of({ ...stored, rules: sent.rules } as PriceZone)),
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
			dayLimits(TODAY, { first: { on: `${TODAY}T04:30:00.000Z`, why: 'before_now' }, last: null }).provider,
			{ provide: ActivatedRoute, useValue: { snapshot: { paramMap: convertToParamMap({ id: 'zone_1' }) } } },
			{ provide: Router, useValue: { navigate: vi.fn(async () => true) } },
			{ provide: ZonesGateway, useValue: gateway },
			{ provide: ProductService, useValue: { getCatalogProducts: () => of({ items: [] }) } },
			{ provide: NotificationService, useValue: { showSuccess: vi.fn(), showError: vi.fn() } },
			{ provide: QueryClient, useValue: { invalidateQueries: vi.fn(async () => undefined) } },
			{ provide: AuthStore, useValue: { permissions: () => ['price_zone.edit'] } },
		],
	});
	TestBed.overrideComponent(ZoneEditor, {
		set: { imports: [TranslocoTestingModule, DateBox], schemas: [NO_ERRORS_SCHEMA] },
	});
	const fixture = TestBed.createComponent(ZoneEditor);
	const shown = async () => {
		fixture.detectChanges();
		await fixture.whenStable();
		fixture.detectChanges();
	};
	await shown();
	/** The start and the end of each rule card, in the order of the page. */
	const boxes = () => [
		...(fixture.nativeElement as HTMLElement).querySelectorAll<HTMLInputElement>('app-date-box input'),
	];
	const pick = async (at: number, value: string) => {
		pickDay(boxes()[at], value);
		await shown();
	};
	const sent = () => gateway.save.mock.lastCall?.[1].rules;
	return { editor: fixture.componentInstance, gateway, boxes, pick, sent, shown };
}

it('keeps the days a rule was saved with, and a day written into the page changes nothing', async () => {
	const { editor, boxes, sent, shown } = await open();
	expect(boxes().map(saidBy)).toEqual([
		{ day: 'Sun, 1 Nov 2026 · 12:00 am', why: undefined },
		{ day: 'Thu, 31 Dec 2026 · 11:59 pm', why: undefined },
	]);
	for (const box of boxes()) {
		expect([box.type, box.readOnly]).toEqual(['text', true]);
		writeInto(box, '2099-01-01T00:00');
	}
	await shown();
	await editor.save();
	expect(sent()).toEqual([running]);
});

it('starts from now on and ends after its start, or the zone can’t be saved', async () => {
	const { editor, gateway, boxes, pick, sent } = await open();
	await pick(0, '2027-01-01T00:00');
	// The end is as it was saved: the start that moved past it is the one that says so.
	expect(saidBy(boxes()[0]).why).toContain('Rule starts 1 Jan 2027, 12:00 am is not before the end');
	expect(saidBy(boxes()[1]).why).toBeUndefined();
	expect(editor.canSave()).toBe(false);
	expect(await editor.save()).toBeNull();
	expect(gateway.save).not.toHaveBeenCalled();
	await pick(1, '');
	expect(editor.canSave()).toBe(true);
	await editor.save();
	expect(sent()).toEqual([{ ...running, validFrom: '2026-12-31T18:30:00.000Z', validUntil: null }]);
});

it('a copied rule keeps its days, and a start that has gone by is refused until it is cleared', async () => {
	const { editor, boxes, pick, sent, shown } = await open();
	editor.duplicate(running);
	await shown();
	expect(boxes()).toHaveLength(4);
	expect(saidBy(boxes()[2]).why).toContain('Rule starts 1 Nov 2026, 12:00 am has already passed.');
	expect(saidBy(boxes()[3])).toEqual({ day: 'Thu, 31 Dec 2026 · 11:59 pm', why: undefined });
	expect(editor.canSave()).toBe(false);
	await pick(2, '');
	await editor.save();
	expect(sent()).toMatchObject([running, { validFrom: null, validUntil: running.validUntil }]);
});

it('says the API’s refusal of a day in the same words', async () => {
	const { editor, gateway } = await open();
	gateway.save.mockReturnValueOnce(
		throwError(() => refusedDay('zoneRule.validUntil', '2026-12-01T04:30:00.000Z', 'before_now')),
	);
	expect(await editor.save()).toBeNull();
	expect(editor.error()).toContain('Rule ends 1 Dec 2026, 10:00 am has already passed.');
});
