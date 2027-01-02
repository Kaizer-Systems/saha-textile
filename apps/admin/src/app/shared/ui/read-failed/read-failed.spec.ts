import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { describe, expect, it, vi } from 'vitest';

import { ReadFailed } from './read-failed';

describe('ReadFailed', () => {
	it('says that the reading failed, or what its page says instead, and asks for it again', () => {
		TestBed.configureTestingModule({
			imports: [
				TranslocoTestingModule.forRoot({
					langs: {
						en: {
							something_went_wrong_please_try_again: 'Something went wrong.',
							routing_read_failed: 'Couldn’t read the settings.',
							try_again: 'Try again',
						},
					},
					translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
					preloadLangs: true,
				}),
			],
		});
		const fixture = TestBed.createComponent(ReadFailed);
		const again = vi.fn();
		fixture.componentInstance.again.subscribe(again);
		fixture.detectChanges();
		const box = (fixture.nativeElement as HTMLElement).querySelector('.alert.alert-warning[role="status"]');
		expect(box?.querySelector('span')?.textContent).toBe('Something went wrong.');
		const button = box?.querySelector('button');
		expect(button?.textContent?.trim()).toBe('Try again');
		button?.click();
		expect(again).toHaveBeenCalledOnce();
		fixture.componentRef.setInput('words', 'routing_read_failed');
		fixture.detectChanges();
		expect(box?.querySelector('span')?.textContent).toBe('Couldn’t read the settings.');
	});
});
