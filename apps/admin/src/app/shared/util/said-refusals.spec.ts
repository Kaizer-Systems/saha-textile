import { describe, expect, it, vi } from 'vitest';

import { SAID_NAMED, SAID_REFUSALS, refusedField, refusedParts, saidRefusal, saidRefusalKey } from './said-refusals';
import bn from '../../../../public/assets/i18n/bn.json';
import en from '../../../../public/assets/i18n/en.json';

const refused = (code: string) => ({ error: { error: { issues: [{ code, message: 'In English' }] } } });

describe('the refusals every page says the same way', () => {
	it('finds the words by the code of the first issue', () => {
		expect(saidRefusalKey(refused('category_not_found'))).toBe('refused_category_not_found');
	});

	it('finds the words of a request check, which sends its code as the message', () => {
		const checked = { error: { error: { issues: [{ path: ['pinCode'], message: 'store_pin_code_wrong' }] } } };
		expect(saidRefusalKey(checked)).toBe('refused_store_pin_code_wrong');
	});

	it('says that someone else saved first when a form was made from an older copy', () => {
		const older = { code: 'stale_revision', message: 'In English', path: ['expectedUpdatedAt'] };
		expect(saidRefusalKey({ error: { error: { issues: [older] } } })).toBe('ship_err_stale_revision');
		// A page that sends a revision number keeps its own words.
		expect(saidRefusalKey({ error: { error: { issues: [{ ...older, path: ['revision'] }] } } })).toBeNull();
		expect(saidRefusalKey({ error: { issues: [older] } })).toBeNull();
		expect([en, bn].every((words) => words.ship_err_stale_revision.length > 0)).toBe(true);
	});

	it('names the field or the part of a form that was refused, and none for any other failure', () => {
		const at = (...path: unknown[]) => ({ error: { error: { issues: [{ code: 'person_above_you', path }] } } });
		expect([at('role'), at('places', 0), at(), new Error('down')].map(refusedField)).toEqual([
			'role',
			'places',
			'',
			'',
		]);
	});

	it('names every part of a form that was refused, with its reason and what the words need', () => {
		const params = { countryCode: 'GB' };
		const issues = [
			{ path: ['addresses', 1, 'countryCode'], code: 'country_not_offered', message: 'In English', params },
			{ path: ['addresses', 0, 'line1'], message: 'english_letters_only' },
			{ path: 'request', code: 'body_invalid' },
			{},
		];
		expect(refusedParts({ error: { error: { issues } } })).toEqual([
			{ path: ['addresses', '1', 'countryCode'], code: 'country_not_offered', params },
			{ path: ['addresses', '0', 'line1'], code: 'english_letters_only', params: {} },
			{ path: [], code: 'body_invalid', params: {} },
			{ path: [], code: '', params: {} },
		]);
		expect([null, new Error('down')].map(refusedParts)).toEqual([[], []]);
	});

	it('leaves any other failure to its own words', () => {
		expect(saidRefusalKey(refused('stale_revision'))).toBeNull();
		expect(saidRefusalKey(new Error('down'))).toBeNull();
	});

	it('finds the refusals whose words stand under another key', () => {
		expect(saidRefusalKey(refused('pin_unknown'))).toBe('ord_pin_unknown');
		expect(saidRefusalKey(refused('size_needed'))).toBe('refused_choices_needed');
	});

	it('gives the sentence with the figures that came with the refusal, and nothing for any other failure', () => {
		const say = vi.fn((key: string) => key);
		const short = { code: 'password_too_short', message: 'In English', path: ['password'], params: { least: 12 } };
		expect(saidRefusal({ error: { error: { issues: [short] } } }, { translate: say as never })).toBe(
			'refused_password_too_short',
		);
		expect(say).toHaveBeenCalledWith('refused_password_too_short', { least: 12 });
		expect(saidRefusal(new Error('down'), { translate: say as never })).toBeNull();
	});

	it('has words for each of them in both languages', () => {
		const words: Record<string, string>[] = [en, bn];
		for (const code of SAID_REFUSALS)
			for (const language of words) expect(language[`refused_${code}`], code).toBeTruthy();
		for (const key of Object.values(SAID_NAMED))
			for (const language of words) expect(language[key], key).toBeTruthy();
	});
});
