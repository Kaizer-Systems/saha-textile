import { HttpErrorResponse } from '@angular/common/http';

import type { LostCode } from '@saha-textile/http-transport';

/** For specs only: a call that got no answer, as the page is handed it (`LostAnswerInterceptor`). */
export const noAnswer = (lostCode: LostCode = 'no_answer_again', status = 0): HttpErrorResponse =>
	Object.assign(new HttpErrorResponse({ status, error: new TypeError('Failed to fetch') }), { lostCode });

/** For specs only: what the shop says for each, in English and Bengali. */
export const LOST_SENTENCES = {
	no_answer_once: {
		en: 'No answer came. Try again: nothing is added twice.',
		bn: 'কোনো উত্তর আসেনি। আবার চেষ্টা করুন: কিছুই দু’বার যোগ হবে না।',
	},
	no_answer_save: {
		en: 'No answer came. What you typed is still here. Try again.',
		bn: 'কোনো উত্তর আসেনি। আপনি যা লিখেছেন তা এখানেই আছে। আবার চেষ্টা করুন।',
	},
	no_answer_again: {
		en: 'No answer came. Try again.',
		bn: 'কোনো উত্তর আসেনি। আবার চেষ্টা করুন।',
	},
} as const;
