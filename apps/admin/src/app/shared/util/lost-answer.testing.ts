import { HttpErrorResponse } from '@angular/common/http';

import { refusedByCode } from '@core/accounts/refused-screen.testing';

import type { LostCode } from '@saha-textile/http-transport';

/** For specs only: a call that got no answer, as the page is handed it (`LostAnswerInterceptor`). */
export const noAnswer = (lostCode: LostCode = 'no_answer_save'): HttpErrorResponse =>
	Object.assign(new HttpErrorResponse({ status: 0, error: new TypeError('Failed to fetch') }), { lostCode });

/** For specs only: a save refused because its record has changed since, after an earlier press that got no answer. */
export const changedSince = (code: string): HttpErrorResponse =>
	Object.assign(new HttpErrorResponse({ status: 409, ...refusedByCode(code) }), {
		lostCode: 'changed_after_no_answer' as const,
	});

/** For specs only: what the admin says for each, in English and Bengali. */
export const LOST_SENTENCES: Readonly<Record<LostCode, Record<'en' | 'bn', string>>> = {
	no_answer_once: {
		en: 'No answer came. Press Save again: nothing is added twice.',
		bn: 'কোনো উত্তর আসেনি। আবার “সেভ করুন” চাপুন: কিছুই দু’বার যোগ হবে না।',
	},
	no_answer_save: {
		en: 'No answer came. What you typed is still here. Press Save again.',
		bn: 'কোনো উত্তর আসেনি। আপনি যা লিখেছেন তা এখানেই আছে। আবার “সেভ করুন” চাপুন।',
	},
	no_answer_again: {
		en: 'No answer came. Try again.',
		bn: 'কোনো উত্তর আসেনি। আবার চেষ্টা করুন।',
	},
	no_answer_sent: {
		en: 'No answer came, so it may have been sent. Look in your mail before you send it again.',
		bn: 'কোনো উত্তর আসেনি, তাই মেলটি হয়তো পাঠানো হয়ে গেছে। আবার পাঠানোর আগে আপনার মেল দেখে নিন।',
	},
	changed_after_no_answer: {
		en: 'This has changed since you opened it, perhaps by your own save that got no answer. Reload to see what is saved now.',
		bn: 'আপনি এটি খোলার পরে এটি বদলেছে, হয়তো আপনার নিজের সেভেই, যার উত্তর আসেনি। এখন কী সেভ আছে দেখতে আবার লোড করুন।',
	},
};
