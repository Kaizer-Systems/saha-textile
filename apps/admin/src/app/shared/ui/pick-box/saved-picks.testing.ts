import { CurrencyPipe } from '@angular/common';
import {
	type HttpInterceptorFn,
	HttpErrorResponse,
	HttpResponse,
	provideHttpClient,
	withInterceptors,
} from '@angular/common/http';
import { CUSTOM_ELEMENTS_SCHEMA, ErrorHandler, type Provider, type Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap, provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { Select2, type Select2Option } from 'ng-select2-component';
import { delay, of, switchMap, throwError, timer } from 'rxjs';
import { vi } from 'vitest';

import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { ImageUpload } from '@shared/ui/image-upload/image-upload';

/** One product of the shop these tests open the forms over. */
export interface ShopRow {
	id: string;
	slug: string;
	title: string;
	sku: string;
	status: string;
	type: string;
	variantCount: number;
	stock: number;
	thumbnailUrl: string | null;
}

/** The API as the forms' own services call it, over a shop of 130 products, the newest first as the server lists them. */
export class ShopAnswers {
	readonly products: ShopRow[] = Array.from({ length: 130 }, (_, i) => ({
		id: `p${i + 1}`,
		slug: `product-${i + 1}`,
		title: `Product ${i + 1}`,
		sku: `SKU-${i + 1}`,
		status: 'draft',
		type: 'simple',
		variantCount: 1,
		stock: 5,
		thumbnailUrl: null,
	}));
	/** What an address answers, a change under its method (`POST events/evt_1`); the products answer for themselves. */
	readonly answers = new Map<string, unknown>();
	/** Addresses that answer later than the others, in ms. */
	readonly late = new Map<string, number>();
	/** Whether a read by ids is refused. */
	refusesIds = false;
	/** Addresses that are refused, with the status they are refused with; a change under its method. */
	readonly refuses = new Map<string, number>();
	/** What such a refusal says of itself, by the same address; the others give no reason. */
	readonly reasons = new Map<string, string>();
	/** What the forms sent, the newest last. */
	readonly sent: { url: string; body: unknown }[] = [];
	/** Every read by ids: the address and the ids it asked for. */
	readonly byIds: { url: string; ids: string[] }[] = [];

	product(id: string): ShopRow {
		const row = this.products.find((one) => one.id === id);
		if (!row) throw new Error(`no product ${id}`);
		return row;
	}

	/** The body last sent to an address. */
	saved<T>(url: string): T {
		const body = this.sent.filter((row) => row.url === url).at(-1)?.body;
		if (!body) throw new Error(`nothing was sent to ${url}; sent: ${this.sent.map((row) => row.url).join(', ')}`);
		return body as T;
	}

	readonly intercept: HttpInterceptorFn = (req) => {
		const path = req.url.replace(/^.*\/(admin\/|(?=geo\/))/, '').replace(/\?.*$/, '');
		const reply = (body: unknown) =>
			of(new HttpResponse({ status: 200, body })).pipe(delay(this.late.get(path) ?? 0));
		const asked = req.method === 'GET' ? path : `${req.method} ${path}`;
		const reason = this.reasons.get(asked);
		const error = { error: { issues: reason ? [{ code: 'custom', message: reason }] : [] } };
		const refuse = (status: number) =>
			timer(0).pipe(switchMap(() => throwError(() => new HttpErrorResponse({ status, url: req.url, error }))));
		const refused = this.refuses.get(asked);
		if (req.method !== 'GET') {
			this.sent.push({ url: path, body: req.body });
			if (refused) return refuse(refused);
			return reply(
				this.answers.get(`${req.method} ${path}`) ?? { shared: [], rules: [], ...(req.body as object) },
			);
		}
		if (refused) return refuse(refused);
		const ids = req.params.get('ids')?.split(',');
		if (ids) {
			this.byIds.push({ url: path, ids });
			if (this.refusesIds) return refuse(403);
		}
		if (path === 'catalog/products') {
			const search = (req.params.get('search') ?? '').toLowerCase();
			const found = this.products.filter((row) =>
				ids ? ids.includes(row.id) : row.title.toLowerCase().includes(search),
			);
			return reply({ items: found.slice(0, Number(req.params.get('pageSize') ?? 20)), total: found.length });
		}
		const answer = this.answers.get(path);
		// One product read on its own, as the "Free with" rows do; one that was deleted isn't there.
		const one = /^catalog\/products\/(p\w+)$/.exec(path)?.[1];
		if (one && !answer) {
			const row = this.products.find((product) => product.id === one);
			if (row) return reply({ ...row, variants: [] });
			return refuse(404);
		}
		if (ids && Array.isArray(answer)) return reply(answer.filter((row: { id: string }) => ids.includes(row.id)));
		// Whatever else a form reads is empty, whether it expects a list or a page.
		return reply(answer ?? Object.assign([], { items: [], data: [], total: 0, mine: 0 }));
	};
}

/** What a form is opened with. */
export interface OpenWith {
	id?: string;
	/** The id's name in the address, when it isn't `id`. */
	param?: string;
	/** The other parts of the address, by name. */
	params?: Record<string, string>;
	/** What the route itself says: which of its lists a page shows. */
	data?: Record<string, unknown>;
	/** The address itself, for a form that reads its record from it. */
	url?: string;
	inputs?: Record<string, unknown>;
	query?: Record<string, string>;
	/** Which picker is meant: its place among the pickers drawn (the first), or what its host matches. */
	picker?: number | string;
	/** The text on the tab the picker stands on. */
	tab?: string;
	leaveOut?: unknown[];
	/** The picture fields are drawn too. */
	pictures?: boolean;
	/** The services the app itself chooses, for a form that asks for one by its abstract class. */
	providers?: Provider[];
}

/** Opens a form with its real picker, as a person has it in front of them. */
export async function openForm<T>(shop: ShopAnswers, type: Type<T>, options: OpenWith) {
	/** What drawing the page threw: the page itself goes on, as it does in a browser. */
	const errors: string[] = [];
	const params = { ...options.params, ...(options.id ? { [options.param ?? 'id']: options.id } : {}) };
	const data = options.data ?? {};
	const threw = (error: unknown) => void errors.push(String(error).split('\n')[0] as string);
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		rethrowApplicationErrors: false,
		imports: [
			type,
			TranslocoTestingModule.forRoot({
				langs: {
					en: {
						pb_change_hidden: '{{name}}: hidden',
						option_value_off_list: '{{name}}: no longer in Attributes',
					},
				},
				translocoConfig: {
					availableLangs: ['en'],
					defaultLang: 'en',
					missingHandler: { logMissingKey: false },
				},
				preloadLangs: true,
			}),
		],
		providers: [
			{ provide: ErrorHandler, useValue: { handleError: threw } },
			CurrencyPipe,
			provideRouter([{ path: '**', children: [] }]),
			provideHttpClient(withInterceptors([shop.intercept])),
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{
				provide: NotificationService,
				useValue: { showSuccess: vi.fn(), showError: vi.fn(), showWarning: vi.fn() },
			},
			{
				provide: ActivatedRoute,
				useValue: {
					params: of(params),
					paramMap: of(convertToParamMap(params)),
					queryParamMap: of(convertToParamMap(options.query ?? {})),
					data: of(data),
					snapshot: {
						params,
						data,
						paramMap: convertToParamMap(params),
						queryParams: options.query ?? {},
						queryParamMap: convertToParamMap(options.query ?? {}),
					},
				},
			},
			{
				provide: AuthStore,
				useValue: {
					permissions: () => [
						'price_zone.edit',
						'product.edit',
						'product.price',
						'product.publish',
						'setting.edit',
					],
				},
			},
			...(options.providers ?? []),
		],
	});
	TestBed.overrideComponent(type, {
		remove: { imports: [...(options.pictures ? [] : [ImageUpload]), ...((options.leaveOut ?? []) as [])] },
		add: { schemas: [CUSTOM_ELEMENTS_SCHEMA] },
	});
	if (options.url) {
		void TestBed.inject(Router).navigateByUrl(options.url);
		await vi.advanceTimersByTimeAsync(1);
	}
	const fixture = TestBed.createComponent(type);
	for (const [name, value] of Object.entries(options.inputs ?? {})) fixture.componentRef.setInput(name, value);
	const el = fixture.nativeElement as HTMLElement;
	const draw = () => {
		try {
			fixture.detectChanges();
		} catch (error) {
			threw(error);
		}
	};
	const settle = async (ms = 900) => {
		for (let step = 0; step < 9; step++) {
			draw();
			await vi.advanceTimersByTimeAsync(ms / 9);
		}
		draw();
	};
	await settle();
	if (options.tab) {
		const link = [...el.querySelectorAll<HTMLElement>('a[ngbnavlink], a.nav-link')].find((one) =>
			(one.textContent ?? '').includes(options.tab as string),
		);
		link?.click();
		await settle();
	}
	const wanted = options.picker ?? 0;
	const picker = () => {
		const all = fixture.debugElement.queryAll((node) => node.name === 'select2');
		const node =
			typeof wanted === 'number'
				? all[wanted]
				: all.find((one) => (one.nativeElement as HTMLElement).matches(wanted));
		if (!node) throw new Error(`no picker ${wanted}; drawn: ${all.map((one) => one.nativeElement.id).join(', ')}`);
		return { box: node.componentInstance as Select2, host: node.nativeElement as HTMLElement };
	};
	const chips = () => [...picker().host.querySelectorAll<HTMLElement>('.select2-selection__choice')];
	const nameOn = (chip: HTMLElement) => (chip.textContent ?? '').replace(/[×\s]+/g, ' ').trim();
	return {
		page: fixture.componentInstance,
		el,
		errors,
		settle,
		picker,
		chips: () => chips().map(nameOn),
		/** What the opened list offers. */
		offered: () => (picker().box.data() as Select2Option[]).map((row) => String(row.value)),
		/** A press on a row of the opened list. */
		pick: async (id: string) => {
			const { box } = picker();
			const row = (box.data() as Select2Option[]).find((one) => one.value === id);
			if (!row)
				throw new Error(
					`${id} is not in the list: ${(box.data() as Select2Option[]).map((one) => one.value).join(', ')}`,
				);
			try {
				box.select(row);
			} catch (error) {
				threw(error);
			}
			await settle();
		},
		/** A press on a chip's cross. */
		takeOff: async (name: string) => {
			const chip = chips().find((one) => nameOn(one) === name);
			const cross = chip?.querySelector<HTMLElement>('.select2-selection__choice__remove');
			if (!cross) throw new Error(`no chip ${name}: ${chips().map(nameOn).join(', ')}`);
			cross.click();
			await settle();
		},
		/** Letters typed into the picker's search box. */
		search: async (text: string) => {
			const { box } = picker();
			box.search.emit({
				component: box,
				value: null,
				search: text,
				data: [],
				filteredItemsCount: () => undefined,
			} as never);
			await settle();
		},
	};
}
