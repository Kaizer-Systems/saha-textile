import type { PhoneCodeChoice } from '@saha-textile/core-domain/countries';
import type { Select2Option } from 'ng-select2-component';

/** A phone-code dropdown's lines as the theme draws them: the flag's class and the code with its `+`. */
export const phoneCodeOptions = (choices: readonly PhoneCodeChoice[]): Select2Option[] =>
	choices.map(({ phoneCode, country }) => ({
		value: phoneCode,
		label: `+${phoneCode}`,
		data: { class: country?.toLowerCase() ?? '', code: `+${phoneCode}` },
	}));
