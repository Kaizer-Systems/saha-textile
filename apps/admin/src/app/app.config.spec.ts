import { HTTP_INTERCEPTORS } from '@angular/common/http';
import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';

import { TranslocoService } from '@jsverse/transloco';
import { NgbCalendar } from '@ng-bootstrap/ng-bootstrap';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AdminRolesGateway } from '@core/admin-roles/admin-roles.gateway';
import { HttpAdminRolesGateway } from '@core/admin-roles/http-admin-roles.gateway';
import { AdminUsersGateway } from '@core/admin-users/admin-users.gateway';
import { HttpAdminUsersGateway } from '@core/admin-users/http-admin-users.gateway';
import { AdminAuthGateway } from '@core/auth/auth-gateway';
import { HttpAdminAuthGateway } from '@core/auth/http-auth.gateway';
import { AuthInterceptor } from '@core/interceptors/auth.interceptor';
import { CashSheetReasonInterceptor } from '@core/interceptors/cash-sheet-reason.interceptor';
import { ClientBuildInterceptor } from '@core/interceptors/client-build.interceptor';
import { GlobalErrorHandlerInterceptor } from '@core/interceptors/global-error-handler.interceptor';
import { LoaderInterceptor } from '@core/interceptors/loader.interceptor';
import { LostAnswerInterceptor } from '@core/interceptors/lost-answer.interceptor';
import { OnceKeyInterceptor } from '@core/interceptors/once-key.interceptor';
import { RefusalBodyInterceptor } from '@core/interceptors/refusal-body.interceptor';
import { IndiaCalendar } from '@shared/ui/date-box/india-calendar';

import { appConfig } from './app.config';
import { routes } from './app.routes';

/** What the admin starts with: its real gateways, the order its requests are handled in, its pages and its language. */

beforeEach(() => {
	// Starting asks for the runtime settings and the session; there is no server here to answer.
	vi.spyOn(console, 'error').mockImplementation(() => undefined);
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => new Response('{}', { status: 503 })),
	);
	TestBed.resetTestingModule();
	// The tests run without zone.js, which main.ts loads first.
	TestBed.configureTestingModule({ providers: [...appConfig.providers, provideZonelessChangeDetection()] });
});
afterEach(() => {
	TestBed.resetTestingModule();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe('the admin’s providers', () => {
	it('talk to the API for sign-in, people and roles', () => {
		expect(TestBed.inject(AdminAuthGateway)).toBeInstanceOf(HttpAdminAuthGateway);
		expect(TestBed.inject(AdminUsersGateway)).toBeInstanceOf(HttpAdminUsersGateway);
		expect(TestBed.inject(AdminRolesGateway)).toBeInstanceOf(HttpAdminRolesGateway);
	});

	it('handle a request in order: the form’s key, the session, the build, a refusal, a closed cash sheet’s reason, the loader, no answer at all, a refused download’s reason', () => {
		expect(TestBed.inject(HTTP_INTERCEPTORS).map((interceptor) => interceptor.constructor)).toEqual([
			// First, so that what the others send again is the same save and carries the same key.
			OnceKeyInterceptor,
			AuthInterceptor,
			ClientBuildInterceptor,
			GlobalErrorHandlerInterceptor,
			// After the one that shows refusals, so that a refusal it asks about and answers is never shown.
			CashSheetReasonInterceptor,
			LoaderInterceptor,
			// Before the others see the failure: what it means to the person stands beside it.
			LostAnswerInterceptor,
			// Last, so that the others already find the reason of a refused download read out of the file it came as.
			RefusalBodyInterceptor,
		]);
	});

	it('draw every calendar with India’s today', () => {
		expect(TestBed.inject(NgbCalendar)).toBeInstanceOf(IndiaCalendar);
	});

	it('open the admin’s own pages, in English until another language is chosen', () => {
		expect(TestBed.inject(Router).config).toEqual(routes);
		expect(TestBed.inject(TranslocoService).getDefaultLang()).toBe('en');
	});
});
