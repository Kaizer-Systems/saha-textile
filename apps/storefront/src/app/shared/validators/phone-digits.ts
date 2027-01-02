import { Validators } from '@angular/forms';

/**
 * "Numbers only" for a phone box: digits, Bengali ones too, and what a pasted number comes with (spaces, a +, dashes,
 * dots and brackets). It fails as `pattern`, so each form keeps its own words for it.
 */
export const phoneDigits = Validators.pattern(/^[+\d\u09E6-\u09EF\s().-]*$/);
