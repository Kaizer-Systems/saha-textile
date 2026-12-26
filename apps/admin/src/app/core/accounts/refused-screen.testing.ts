import { type ProviderToken, type Type, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';

import { TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';

import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { shippedWords } from './shipped-words.testing';

/** For specs only: the admin's own words, read once for each language. */
const WORDS = { en: shippedWords('en', /./), bn: shippedWords('bn', /./) };

type Lang = keyof typeof WORDS;

/** For specs only: what the admin says for a key, its values put in; a key it has no words for comes back as itself. */
export const said = (lang: Lang, key: string, params: Record<string, unknown> = {}): string =>
	(WORDS[lang][key] ?? key).replace(/\{\{\s*(\w+)\s*\}\}/g, (_, name: string) =>
		String(params[name] ?? `{{${name}}}`),
	);

/** For specs only: a refused step as the services answer it: its code and values, an English sentence beside them. */
export const refusedStep = (
	code: string,
	params: Record<string, string | number> = {},
	message = 'In English',
	target: string | null = null,
) => ({ error: { error: { issues: [{ path: target ? [code, target] : [code], code, message, params }] } } });

/** For specs only: the same from a service that refuses with `accountsRefusal`: the code is the issue's text as well. */
export const refusedByCode = (code: string, params: Record<string, string | number> = {}) =>
	refusedStep(code, params, code);

/** Every step asked of it is refused, except the ones `answers` gives. */
function refusing(refusal: unknown, answers: Record<string, unknown> = {}): object {
	return new Proxy(answers, {
		get: (given, name) =>
			name in given || name === 'ngOnDestroy' ? given[String(name)] : () => throwError(() => refusal),
	});
}

interface Setup {
	/** The gateways whose steps are refused, each with the steps that answer all the same. */
	gateways: [gateway: ProviderToken<unknown>, answers?: Record<string, unknown>][];
	providers?: unknown[];
	permissions?: string[];
	/** The id in the page's address. */
	id?: string | null;
	inputs?: Record<string, unknown>;
}

/**
 * For specs only: a page as its class alone (no template), every word read from the shipped files, every step it asks
 * its gateways for refused with `refusal`; `notices` are the errors its toast showed. Nothing succeeds here, so a page
 * that says it did, closes its pop-up or goes elsewhere fails its spec.
 */
export function refusedScreen<T>(
	type: Type<T>,
	lang: Lang,
	refusal: unknown,
	{ gateways, providers = [], permissions = [], id = 'one', inputs = {} }: Setup,
): { page: T; notices: string[] } {
	const notices: string[] = [];
	const translate = (key: string, params?: Record<string, unknown>) => said(lang, key, params);
	const params = convertToParamMap(id ? { id } : {});
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideTanStackQuery(new QueryClient()),
			{
				provide: ActivatedRoute,
				useValue: {
					paramMap: of(params),
					queryParamMap: of(convertToParamMap({})),
					snapshot: { paramMap: params, queryParamMap: convertToParamMap({}) },
				},
			},
			{ provide: Router, useValue: {} },
			{ provide: NgbModal, useValue: {} },
			{ provide: NgbActiveModal, useValue: {} },
			{ provide: NotificationService, useValue: { showError: (text: string) => void notices.push(text) } },
			{ provide: AuthStore, useValue: { permissions: signal(permissions) } },
			{
				provide: TranslocoService,
				useValue: {
					translate,
					getActiveLang: () => lang,
					langChanges$: of(lang),
					selectTranslation: () => of(WORDS[lang]),
				},
			},
			...gateways.map(([provide, answers]) => ({ provide, useValue: refusing(refusal, answers) })),
			...(providers as never[]),
		],
	});
	TestBed.overrideComponent(type, { set: { imports: [], template: '', providers: [] } });
	const { componentInstance: page, componentRef } = TestBed.createComponent(type);
	for (const [name, value] of Object.entries(inputs)) componentRef.setInput(name, value);
	return { page, notices };
}
