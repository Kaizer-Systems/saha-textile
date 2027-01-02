import { computed, inject, type Signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';

import { TranslocoService } from '@jsverse/transloco';

import type { Select2Option, Select2Value } from 'ng-select2-component';

/**
 * One option of a theme dropdown: words from the translation files (`key`), or words the caller already has in the
 * admin's language (`label`, e.g. a name typed by staff).
 */
export type TranslatedOption = {
	readonly value: Select2Value;
	/** Shown greyed, and never picked. */
	readonly disabled?: boolean;
} & (
	| {
			/** The translation key of the words shown. */
			readonly key: string;
			readonly params?: Record<string, unknown>;
			/** Words added after the translated ones, as they are (a count on the chosen option). */
			readonly suffix?: string;
	  }
	| { readonly label: string }
);

/**
 * A theme dropdown's options (select2 `[data]`, flat: no groups) in the admin's language, rebuilt when the language changes and its
 * words have loaded: the lists that were the browser's own `<option>{{ key | transloco }}</option>` keep following
 * the language once they are theme dropdowns (brief "Dropdowns, alerts and screen polish"). Call it where `inject`
 * works (a field of a component).
 */
export function translatedOptions(options: () => readonly TranslatedOption[]): Signal<Select2Option[]> {
	const transloco = inject(TranslocoService);
	const words = toSignal(transloco.selectTranslation(), { initialValue: null });
	return computed(() => {
		words();
		return options().map((o) => ({
			value: o.value,
			label: 'label' in o ? o.label : transloco.translate(o.key, o.params) + (o.suffix ?? ''),
			...(o.disabled && { disabled: true }),
		}));
	});
}
