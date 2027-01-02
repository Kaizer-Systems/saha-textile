import '@angular/compiler';
import '@analogjs/vitest-angular/setup-snapshots';
import '@analogjs/vitest-angular/setup-serializers';
import { setupTestBed } from '@analogjs/vitest-angular/setup-testbed';

import { setCompanyYear } from '@core/accounts/company-year';

setupTestBed();

// No spec reaches a server, whatever runs on this computer: a request it gave no answer to fails at once, as with no
// network. Otherwise a page's own reading is answered by an API that happens to run here, and refused on GitHub. A spec
// that needs an answer gives one: its gateway's, `provideHttpClientTesting()`, or a `fetch` of its own.
globalThis.fetch = () => Promise.reject(new TypeError('No spec reaches a server'));
// A spec of the server's own environment (`*.server.spec.ts`) has no XMLHttpRequest to stop.
if (typeof XMLHttpRequest !== 'undefined')
	XMLHttpRequest.prototype.send = function (this: XMLHttpRequest) {
		queueMicrotask(() => this.dispatchEvent(new ProgressEvent('error')));
	};

// The shop's languages, as `GET /storefront/languages` answers locally. `ActiveLanguages` starts
// from this browser copy, so specs build English and Bengali fields without calling the API.
beforeEach(() => {
	if (typeof localStorage !== 'undefined') localStorage.setItem('st_admin_languages', JSON.stringify(['en', 'bn']));
});

// The company's books year, as `/auth/admin/me` answers before Settings › Company is saved (the setting's own default,
// April). The session store sets it before any page is drawn; specs of other years set their own.
beforeEach(() => {
	setCompanyYear({ startMonth: 4, current: { from: '2026-04-01', to: '2027-03-31', label: '2026-27' } });
});
