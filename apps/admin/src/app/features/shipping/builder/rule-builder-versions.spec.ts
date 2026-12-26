import { readFileSync } from 'node:fs';

import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { expect, it } from 'vitest';

import { ShortDateTimePipe } from '@core/purchasing/purchasing-format';

/** The rule set's list of versions, taken from the page's own template: when each went live is India time. */
const page = readFileSync('src/app/features/shipping/builder/rule-builder.html', 'utf8');
const versions = page.slice(page.indexOf('<ul class="list-unstyled mb-0">', page.indexOf('#versionsPopup')));

@Component({
	selector: 'app-versions-list',
	template: versions.slice(0, versions.indexOf('</ul>') + 5),
	imports: [TranslocoTestingModule, ShortDateTimePipe],
})
class VersionsList {
	readonly detail = signal({
		ruleSet: { activeVersion: 2 },
		versions: [{ version: 2, activatedAt: '2027-03-31T20:00:00.000Z' }],
	});
}

it('says when a version went live by the day and time in India', () => {
	TestBed.configureTestingModule({ imports: [TranslocoTestingModule.forRoot({ langs: { en: {} } })] });
	const fixture = TestBed.createComponent(VersionsList);
	fixture.detectChanges();
	expect((fixture.nativeElement as HTMLElement).querySelector('.text-muted')?.textContent).toBe(
		'· 1 Apr 2027, 1:30 am',
	);
});
