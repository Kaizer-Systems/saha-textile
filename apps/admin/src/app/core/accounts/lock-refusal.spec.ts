import { afterEach, describe, expect, it } from 'vitest';

import { setDateLanguage } from '@core/i18n/date-language';

import { LOCK_REFUSALS, lockRefusal } from './lock-refusal';
import bn from '../../../../public/assets/i18n/bn.json';
import en from '../../../../public/assets/i18n/en.json';

import type { TranslocoService } from '@jsverse/transloco';

describe('why a month lock was not changed', () => {
	afterEach(() => setDateLanguage('en'));

	const words = { en, bn } as unknown as Record<string, Record<string, string>>;
	const transloco = (lang: string) =>
		({
			translate: (key: string, params: Record<string, unknown> = {}) =>
				(words[lang]?.[key] ?? key).replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(params[name])),
		}) as unknown as Pick<TranslocoService, 'translate'>;
	const refused = (code: string, params = {}) => ({
		error: { error: { message: code, issues: [{ code, message: code, params }] } },
	});

	it('names the month and the part in the reader’s language', () => {
		const error = refused('reopen_gst_filed', { month: '2026-04', part: 'purchases', year: '2026-27' });
		const said = lockRefusal(error, transloco('en'));
		expect(said).toContain('April 2026');
		expect(said).not.toMatch(/\{\{|undefined/);
		setDateLanguage('bn');
		const bengali = lockRefusal(error, transloco('bn'));
		expect(bengali).toContain('2026');
		expect(bengali).not.toMatch(/April|\{\{|undefined/);
	});

	it('has words for every refusal in both languages, and leaves the others to the page', () => {
		for (const lang of ['en', 'bn'])
			for (const key of Object.values(LOCK_REFUSALS)) expect(words[lang]?.[key], `${lang} ${key}`).toBeTruthy();
		expect(lockRefusal(refused('period_lock_changed'), transloco('en'))).toBe(en.accounts_period_lock_changed);
		expect(lockRefusal(refused('stale_version'), transloco('en'))).toBeNull();
		expect(lockRefusal(new Error('down'), transloco('en'))).toBeNull();
	});
});
