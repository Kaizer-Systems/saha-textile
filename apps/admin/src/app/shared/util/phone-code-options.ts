import type { PhoneCodeChoice } from '@saha-textile/core-domain/countries';
import type { Select2Option } from 'ng-select2-component';

/** A phone-code dropdown's lines as the theme draws them (`.country`, `.flag-box`, `.iti-flag`, `.dial-code`). */
export const phoneCodeOptions = (choices: readonly PhoneCodeChoice[]): Select2Option[] =>
	choices.map(({ phoneCode, country }) => {
		const flag = country?.toLowerCase() ?? '';
		return {
			value: phoneCode,
			label: `<div class="country"><div class="flag-box"><div class="iti-flag ${flag}"></div></div><span class="dial-code">+${phoneCode}</span></div>`,
			data: { class: flag, code: `+${phoneCode}` },
		};
	});
