import { CurrencyPipe } from '@angular/common';
import { HTTP_INTERCEPTORS, provideHttpClient, withFetch, withInterceptorsFromDi } from '@angular/common/http';
import { ApplicationConfig, isDevMode, provideZoneChangeDetection } from '@angular/core';
import { provideAnimations } from '@angular/platform-browser/animations';
import { provideRouter, withInMemoryScrolling } from '@angular/router';

import { provideToastr } from '@damjantonkli/ngx-toastr';
import { provideTransloco } from '@jsverse/transloco';
import { NgbCalendar } from '@ng-bootstrap/ng-bootstrap';
import { provideEffects } from '@ngrx/effects';
import { provideStore } from '@ngrx/store';
import { provideTanStackQuery, QueryClient } from '@tanstack/angular-query-experimental';

import { AdminCommunicationsGateway } from '@core/admin-communications/admin-communications.gateway';
import { HttpAdminCommunicationsGateway } from '@core/admin-communications/http-admin-communications.gateway';
import { AdminCustomersGateway } from '@core/admin-customers/admin-customers.gateway';
import { HttpAdminCustomersGateway } from '@core/admin-customers/http-admin-customers.gateway';
import { AdminLanguagesGateway } from '@core/admin-languages/admin-languages.gateway';
import { HttpAdminLanguagesGateway } from '@core/admin-languages/http-admin-languages.gateway';
import { AdminNotificationsGateway } from '@core/admin-notifications/admin-notifications.gateway';
import { HttpAdminNotificationsGateway } from '@core/admin-notifications/http-admin-notifications.gateway';
import { AdminRolesGateway } from '@core/admin-roles/admin-roles.gateway';
import { HttpAdminRolesGateway } from '@core/admin-roles/http-admin-roles.gateway';
import { AdminUsersGateway } from '@core/admin-users/admin-users.gateway';
import { HttpAdminUsersGateway } from '@core/admin-users/http-admin-users.gateway';
import { AdminAuthGateway } from '@core/auth/auth-gateway';
import { HttpAdminAuthGateway } from '@core/auth/http-auth.gateway';
import { provideAdminSessionBootstrap } from '@core/auth/session-bootstrap';
import { provideRuntimeConfig } from '@core/config/runtime-config';
import { CountriesNotOfferedGateway } from '@core/countries-not-offered/countries-not-offered.gateway';
import { HttpCountriesNotOfferedGateway } from '@core/countries-not-offered/http-countries-not-offered.gateway';
import { provideDisabledStays } from '@core/disabled/disabled-stays';
import { provideActiveLanguages, savedLanguages } from '@core/i18n/active-languages';
import { AuthInterceptor } from '@core/interceptors/auth.interceptor';
import { CashSheetReasonInterceptor } from '@core/interceptors/cash-sheet-reason.interceptor';
import { ClientBuildInterceptor } from '@core/interceptors/client-build.interceptor';
import { GlobalErrorHandlerInterceptor } from '@core/interceptors/global-error-handler.interceptor';
import { LoaderInterceptor } from '@core/interceptors/loader.interceptor';
import { LostAnswerInterceptor } from '@core/interceptors/lost-answer.interceptor';
import { OnceKeyInterceptor } from '@core/interceptors/once-key.interceptor';
import { RefusalBodyInterceptor } from '@core/interceptors/refusal-body.interceptor';
import { HttpMediaLibraryGateway } from '@core/media-library/http-media-library.gateway';
import { MediaLibraryGateway } from '@core/media-library/media-library.gateway';
import { HttpMediaProfilesGateway } from '@core/media-profiles/http-media-profiles.gateway';
import { MediaProfilesGateway } from '@core/media-profiles/media-profiles.gateway';
import { CartEffects } from '@core/state/cart/cart.effects';
import { cartReducer } from '@core/state/cart/cart.reducer';
import { IndiaCalendar } from '@shared/ui/date-box/india-calendar';
import { provideSearchThreshold } from '@shared/ui/select/search-threshold';
import { AdminToast } from '@shared/ui/toast/admin-toast';

import { routes } from './app.routes';
import { TranslocoHttpLoader } from './core/i18n/transloco-loader';

export const appConfig: ApplicationConfig = {
	providers: [
		CurrencyPipe,
		// Public runtime config: fetches /config.json before the app starts and
		// fills the mutable environment (no fileReplacements for deploy URLs).
		provideRuntimeConfig(),
		provideActiveLanguages(),
		// The one binding that decides how this app talks to the auth API. Components,
		// guards and stores depend on the abstract gateway, so swapping the transport (or
		// faking it in a test) is this line, not a search across features.
		{ provide: AdminAuthGateway, useClass: HttpAdminAuthGateway },
		// Admin user management gateway binding.
		{ provide: AdminUsersGateway, useClass: HttpAdminUsersGateway },
		// Admin customer CRM gateway binding (`DEC-ACCOUNT-SEPARATION` D3).
		{ provide: AdminCustomersGateway, useClass: HttpAdminCustomersGateway },
		// Non-secret notification Settings (MSG91 Authkey stays in API env).
		{ provide: AdminNotificationsGateway, useClass: HttpAdminNotificationsGateway },
		{ provide: AdminCommunicationsGateway, useClass: HttpAdminCommunicationsGateway },
		{ provide: MediaProfilesGateway, useClass: HttpMediaProfilesGateway },
		{ provide: AdminLanguagesGateway, useClass: HttpAdminLanguagesGateway },
		{ provide: CountriesNotOfferedGateway, useClass: HttpCountriesNotOfferedGateway },
		{ provide: MediaLibraryGateway, useClass: HttpMediaLibraryGateway },
		// Admin roles + permission registry gateway (auth pass 5c.3 UI wiring).
		{ provide: AdminRolesGateway, useClass: HttpAdminRolesGateway },
		// Resolves the admin cookie session before routing, so the guard protecting the
		// whole back office never runs against an undetermined session.
		provideAdminSessionBootstrap(),
		provideRouter(
			routes,
			withInMemoryScrolling({
				anchorScrolling: 'enabled',
				scrollPositionRestoration: 'enabled',
			}),
		),
		// First, so whatever an interceptor below sends again (a renewed session, a reason given) carries the same key.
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
			useClass: CashSheetReasonInterceptor,
			multi: true,
		},
		{
			provide: HTTP_INTERCEPTORS,
			useClass: LoaderInterceptor,
			multi: true,
		},
		// Above the next one, which reads the reason of a refused download: only what it leaves without one got no answer.
		{
			provide: HTTP_INTERCEPTORS,
			useClass: LostAnswerInterceptor,
			multi: true,
		},
		// Last, so nearest the API: a refused download's reason is read before anyone above looks for it.
		{
			provide: HTTP_INTERCEPTORS,
			useClass: RefusalBodyInterceptor,
			multi: true,
		},
		// Transloco — the locked i18n lib (ngx-translate fully removed). Loads
		// assets/i18n/<lang>.json via TranslocoHttpLoader; the language switcher drives
		// it through TranslocoService.setActiveLang.
		provideTransloco({
			config: {
				// The API's list replaces this once it arrives (`ActiveLanguages`).
				availableLangs: [...savedLanguages()],
				defaultLang: 'en',
				fallbackLang: 'en',
				reRenderOnLangChange: true,
				prodMode: !isDevMode(),
				missingHandler: { useFallbackTranslation: true },
			},
			loader: TranslocoHttpLoader,
		}),
		provideZoneChangeDetection({ eventCoalescing: true }),
		provideAnimations(),
		// A field the admin disabled stays so when somebody takes `disabled` out of the page in the browser's tools.
		provideDisabledStays(),
		provideStore({ cart: cartReducer }),
		provideEffects(CartEffects),
		provideTanStackQuery(new QueryClient()),
		provideHttpClient(withInterceptorsFromDi(), withFetch()),
		// Every calendar's own today is India's, whatever day this computer's zone is on.
		{ provide: NgbCalendar, useClass: IndiaCalendar },
		// Every theme dropdown shows its search box from 10 options; a field may set its own [minCountForSearch].
		provideSearchThreshold(),
		// The admin's one toast (brief "Dropdowns, alerts and screen polish", N4–N6): a × on every toast, 5 seconds
		// paused while the pointer is on it, no timer when it carries an action, closed when you move to another page.
		// A message already on screen is not shown again (a failed read is retried three times): its clock restarts.
		provideToastr({
			positionClass: 'toast-top-center',
			toastComponent: AdminToast,
			timeOut: 5000,
			closeButton: true,
			preventDuplicates: true,
			includeTitleDuplicates: true,
			resetTimeoutOnDuplicate: true,
		}),
	],
};
