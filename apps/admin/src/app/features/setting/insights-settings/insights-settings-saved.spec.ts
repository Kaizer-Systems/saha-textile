import { readFileSync } from 'node:fs';

import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { expect, it } from 'vitest';

import { ShortDateTimePipe } from '@core/purchasing/purchasing-format';

/** The line under the Insights settings, taken from the page's own template: when they were last saved is India time. */
const page = readFileSync('src/app/features/setting/insights-settings/insights-settings.html', 'utf8');
const saved = page.slice(page.indexOf('<p class="ins-mini text-end">'));

@Component({
	selector: 'app-last-saved-line',
	template: saved.slice(0, saved.indexOf('</p>') + 4),
	imports: [TranslocoTestingModule, ShortDateTimePipe],
})
class LastSavedLine {
	readonly settings = { updatedBy: 'Asha', updatedAt: '2027-03-31T20:00:00.000Z' };
}

it('says when the settings were last saved by the day and time in India', () => {
	const words = { ins_settings_last_saved: 'Last saved by {{who}} at {{when}}' };
	TestBed.configureTestingModule({
		imports: [
			TranslocoTestingModule.forRoot({
				langs: { en: words },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
	});
	const fixture = TestBed.createComponent(LastSavedLine);
	fixture.detectChanges();
	expect((fixture.nativeElement as HTMLElement).textContent?.trim()).toBe(
		'Last saved by Asha at 1 Apr 2027, 1:30 am',
	);
});
