/** For specs only: what the API finds wrong in an address, as the admin says it in English and in Bengali. */
export const ADDRESS_SENTENCES: [code: string, en: string, bn: string][] = [
	['mobile_india_ten_digits', 'Type a 10-digit Indian mobile number.', '10 সংখ্যার ভারতীয় মোবাইল নম্বর লিখুন।'],
	[
		'mobile_invalid',
		'Check the mobile number: it doesn’t fit its country code.',
		'মোবাইল নম্বরটা দেখে নিন: দেশের কোডের সঙ্গে মিলছে না।',
	],
	['alt_mobile_invalid', 'Check the second number, or leave it empty.', 'দ্বিতীয় নম্বরটা দেখে নিন, বা খালি রাখুন।'],
	['postal_code_required', 'Type the PIN or postal code.', 'পিন বা পোস্টাল কোড লিখুন।'],
	[
		'postal_code_shape',
		'Check the PIN or postal code: it doesn’t fit that country.',
		'পিন বা পোস্টাল কোডটা দেখে নিন: ওই দেশের সঙ্গে মিলছে না।',
	],
	['pin_unknown', 'India Post doesn’t list this PIN code.', 'ইন্ডিয়া পোস্টের তালিকায় এই পিন কোড নেই।'],
	[
		'pin_state_mismatch',
		'This PIN code is in another State. Change the PIN code or the State.',
		'এই পিন কোড অন্য রাজ্যের। পিন কোড বা রাজ্য বদলান।',
	],
	['state_required', 'Choose the State or region.', 'রাজ্য বা অঞ্চল বেছে নিন।'],
	[
		'state_not_in_country',
		'Choose the State or region again: it isn’t in that country.',
		'রাজ্য বা অঞ্চল আবার বেছে নিন: সেটা ওই দেশে নেই।',
	],
	['unknown_country', 'Choose the country again.', 'দেশটা আবার বেছে নিন।'],
];
