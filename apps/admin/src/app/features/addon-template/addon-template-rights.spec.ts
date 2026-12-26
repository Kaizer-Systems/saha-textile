import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';

import { TranslocoService } from '@jsverse/transloco';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { AdminLanguagesGateway } from '@core/admin-languages/admin-languages.gateway';
import { AuthStore } from '@core/state/auth.store';
import { AddonTemplateService } from '@data-access/services/addon-template.service';

import { AddonTemplate } from './addon-template';

/** Editing an add-on template asks both rights its save asks: Edit products and Change prices. */

const fall = { code: 'fall & pico', label: { en: 'Fall' }, priceINR: 100, fields: [], sizeGuide: [] };

function list(...permissions: string[]) {
	const router = { url: '/addon-template', navigate: vi.fn() };
	const queryParamMap = convertToParamMap({});
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			{ provide: AddonTemplateService, useValue: { list: () => of([fall]), remove: vi.fn(), save: vi.fn() } },
			{ provide: AuthStore, useValue: { permissions: signal(permissions) } },
			{ provide: Router, useValue: router },
			{ provide: ActivatedRoute, useValue: { queryParamMap: of(queryParamMap), snapshot: { queryParamMap } } },
			{ provide: AdminLanguagesGateway, useValue: { missing: vi.fn() } },
			{
				provide: TranslocoService,
				useValue: { translate: (key: string) => key, selectTranslation: () => of({}) },
			},
		],
	});
	TestBed.overrideComponent(AddonTemplate, { set: { imports: [], template: '' } });
	const page = TestBed.createComponent(AddonTemplate).componentInstance;
	TestBed.tick();
	page.onAction({ actionToPerform: 'edit', data: fall } as never);
	return { opened: router.navigate.mock.calls, maySave: page.maySave() };
}

describe('who may edit an add-on template', () => {
	it('opens it for someone who may save it, and nothing for anyone else', () => {
		expect(list('product.edit', 'product.price')).toEqual({
			opened: [[['/addon-template', 'edit', 'fall%20%26%20pico']]],
			maySave: true,
		});
		expect(list('product.edit')).toEqual({ opened: [], maySave: false });
		expect(list('product.price')).toEqual({ opened: [], maySave: false });
	});
});
