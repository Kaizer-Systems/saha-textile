import { CurrencyPipe } from '@angular/common';
import {
	HTTP_INTERCEPTORS,
	provideHttpClient,
	withFetch,
	withInterceptorsFromDi,
	ɵHTTP_FETCH_MAX_RESPONSE_SIZE,
} from '@angular/common/http';
import { ApplicationConfig, importProvidersFrom, isDevMode, provideZoneChangeDetection } from '@angular/core';
import {
	BrowserModule,
	provideClientHydration,
	withEventReplay,
	withHttpTransferCacheOptions,
	withIncrementalHydration,
} from '@angular/platform-browser';
import { BrowserAnimationsModule } from '@angular/platform-browser/animations';
import { withInMemoryScrolling } from '@angular/router';

import { provideFileRouter } from '@analogjs/router';
import { provideToastr } from '@damjantonkli/ngx-toastr';
import { provideTransloco } from '@jsverse/transloco';
import { provideEffects } from '@ngrx/effects';
import { provideState, provideStore } from '@ngrx/store';
import { provideTanStackQuery } from '@tanstack/angular-query-experimental';

import { CartEffects } from '@core/state/cart/cart.effects';
import { CART_FEATURE_KEY } from '@core/state/cart/cart.models';
import { cartPersistenceMetaReducer } from '@core/state/cart/cart.persistence';
import { cartReducer } from '@core/state/cart/cart.reducer';
import { ErrorService } from '@data-access/services/error.service';
import { NotificationService } from '@data-access/services/notification.service';
import { ShopToast } from '@shared/ui/toast/shop-toast';

import { provideCarouselInert } from './core/a11y/carousel-inert';
import { StorefrontAuthGateway } from './core/auth/auth-gateway';
import { HttpStorefrontAuthGateway } from './core/auth/http-auth.gateway';
import { provideSessionBootstrap } from './core/auth/session-bootstrap';
import { provideRuntimeConfig } from './core/config/runtime-config';
import { DEFAULT_LOCALE } from './core/i18n/locale';
import { provideLocaleRouting } from './core/i18n/locale-routing';
import { TranslocoHttpLoader } from './core/i18n/transloco-loader';
import { AuthInterceptor } from './core/interceptors/auth.interceptor';
import { CatalogLocaleInterceptor } from './core/interceptors/catalog-locale.interceptor';
import { ClientBuildInterceptor } from './core/interceptors/client-build.interceptor';
import { GlobalErrorHandlerInterceptor } from './core/interceptors/global-error-handler.interceptor';
import { LoaderInterceptor } from './core/interceptors/loader.interceptor';
import { LostAnswerInterceptor } from './core/interceptors/lost-answer.interceptor';
import { OnceKeyInterceptor } from './core/interceptors/once-key.interceptor';
import { provideAppUpdate } from './core/pwa/app-update';
import { QUERY_CLIENT, isPublicRequest } from './core/query/query-client';
import { provideInstallApp } from './shared/ui/modal/install-help-modal/install-app';

export const appConfig: ApplicationConfig = {
	providers: [
		CurrencyPipe,
		ErrorService,
		NotificationService,
		// Public runtime config: fetches /config.json before the app starts and
		// fills the mutable environment (no fileReplacements for deploy URLs).
		provideRuntimeConfig(),
		// The one binding that decides how this app talks to the auth API. Components,
		// guards and stores depend on the abstract gateway, so swapping the transport
		// (or faking it in a test) is this line, not a search across features.
		{ provide: StorefrontAuthGateway, useClass: HttpStorefrontAuthGateway },
		// Resolves the cookie session from /me before routing, so guards never run
		// against an undetermined session. Must come after provideRuntimeConfig().
		provideSessionBootstrap(),
		// Analog file-based routing (pages under src/app/pages). `/` is the custom
		// home (pages/index.page.ts → features/home). Replaces the old
		// provideRouter + app.routes.ts / feature *.routes.ts config.
		// Every route is served under its locale (`/en/…`, `/bn/…`) as the router's base —
		// see provideLocaleRouting; the pages themselves stay locale-free.
		provideFileRouter(
			// Scrolling after navigation is ScrollMemory's job (core/navigation/scroll-memory.ts): the
			// router's own waits for a stable app, which this shop with its timers may never reach.
			withInMemoryScrolling({
				anchorScrolling: 'disabled',
				scrollPositionRestoration: 'disabled',
			}),
		),
		// First, so that whatever an interceptor below sends again carries the same once-only key.
		{
			provide: HTTP_INTERCEPTORS,
			useClass: OnceKeyInterceptor,
			multi: true,
		},
		{
			provide: HTTP_INTERCEPTORS,
			useClass: AuthInterceptor,
			multi: true,
		},
		{
			provide: HTTP_INTERCEPTORS,
			useClass: CatalogLocaleInterceptor,
			multi: true,
		},
		{
			provide: HTTP_INTERCEPTORS,
			useClass: ClientBuildInterceptor,
			multi: true,
		},
		{
			provide: HTTP_INTERCEPTORS,
			useClass: GlobalErrorHandlerInterceptor,
			multi: true,
		},
		{
			provide: HTTP_INTERCEPTORS,
			useClass: LoaderInterceptor,
			multi: true,
		},
		// Last, so nearest the API (a server render's time limit alone is nearer): everyone above finds beside the failure
		// that no answer came.
		{
			provide: HTTP_INTERCEPTORS,
			useClass: LostAnswerInterceptor,
			multi: true,
		},
		importProvidersFrom(BrowserModule, BrowserAnimationsModule),
		provideHttpClient(withInterceptorsFromDi(), withFetch()),
		// Angular 22 caps an SSR fetch body at 1MB. The theme catalogue fixture is larger,
		// and a capped read fails the render before the page can paint.
		{ provide: ɵHTTP_FETCH_MAX_RESPONSE_SIZE, useValue: 8 * 1024 * 1024 },
		// Transloco — the locked i18n lib (ngx-translate fully removed). Loads
		// assets/i18n/<lang>.json via TranslocoHttpLoader. The active language comes from
		// the URL prefix (provideLocaleRouting), never from storage; the switcher changes
		// it by navigating to the other prefix.
		provideLocaleRouting(),
		provideTransloco({
			config: {
				// English until the API's list arrives; `provideLocaleRouting` sets the rest.
				availableLangs: [DEFAULT_LOCALE],
				defaultLang: DEFAULT_LOCALE,
				fallbackLang: DEFAULT_LOCALE,
				reRenderOnLangChange: true,
				prodMode: !isDevMode(),
				missingHandler: { useFallbackTranslation: true },
			},
			loader: TranslocoHttpLoader,
		}),
		// Classic NgRx (@ngrx/store + effects) — cart is heavily client-mutated with
		// optimistic updates, so it moves here rather than to TanStack/SignalStore.
		provideStore(),
		provideState(CART_FEATURE_KEY, cartReducer, { metaReducers: [cartPersistenceMetaReducer] }),
		provideEffects(CartEffects),
		// TanStack Query — server-state (lists/details/dropdowns) migrated off NGXS
		// feature states, one feature at a time (queries in data-access/queries/).
		provideTanStackQuery(QUERY_CLIENT),
		// The browser adopts the server's DOM instead of re-rendering it. Only public GETs
		// are replayed from the server; clicks made before hydration are replayed too.
		provideClientHydration(
			withHttpTransferCacheOptions({ filter: isPublicRequest }),
			withEventReplay(),
			// `@defer (hydrate …)` blocks render on the server and wake up later, so a below-the-fold
			// rail's links are in the page source without loading its code up front.
			withIncrementalHydration(),
		),
		provideZoneChangeDetection({ eventCoalescing: true }),
		provideAppUpdate(),
		provideCarouselInert(),
		provideInstallApp(),
		// The shop's one toast, with the admin's look and rules (developer, 2 Jan 2027): a × on every toast, 5 seconds
		// paused while the pointer is on it, closed when the shopper opens another page. Words already on screen are
		// not shown a second time: their clock starts again.
		provideToastr({
			positionClass: 'toast-top-center',
			toastComponent: ShopToast,
			timeOut: 5000,
			preventDuplicates: true,
			resetTimeoutOnDuplicate: true,
		}),
	],
};
