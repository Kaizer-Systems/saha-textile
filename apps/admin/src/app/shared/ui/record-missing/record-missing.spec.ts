import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { describe, expect, it } from 'vitest';

import { RecordMissing } from './record-missing';

describe('RecordMissing', () => {
	it('says that nobody has the record, or what its page says instead', () => {
		TestBed.configureTestingModule({
			imports: [
				TranslocoTestingModule.forRoot({
					langs: { en: { answer_not_found: 'It may have been deleted.', ur_role_missing: 'No such role.' } },
					translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
					preloadLangs: true,
				}),
			],
		});
		const fixture = TestBed.createComponent(RecordMissing);
		fixture.detectChanges();
		const box = (fixture.nativeElement as HTMLElement).querySelector('.alert.alert-warning[role="status"]');
		expect(box?.textContent?.trim()).toBe('It may have been deleted.');
		fixture.componentRef.setInput('words', 'ur_role_missing');
		fixture.detectChanges();
		expect(box?.textContent?.trim()).toBe('No such role.');
	});
});
