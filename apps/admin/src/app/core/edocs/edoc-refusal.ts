type Translate = (key: string, params?: Record<string, unknown>) => string;

/** Our own check's answer: the codes of what it found before anything was sent (`hsn_digits, doc_date_too_old`). */
const OWN_CHECK = /^[a-z_]+(, [a-z_]+)*$/;

/**
 * Why an e-invoice or e-way bill was refused, in words. The invoice is checked by us before it is sent, and the answer
 * is then the codes of what is wrong; a refusal by the government's system is its own code and sentence, kept as it
 * says them (`2150: Duplicate IRN`).
 */
export function edocRefusal(kind: 'eInvoice' | 'eWayBill', message: string, t: Translate): string {
	if (OWN_CHECK.test(message))
		return t('edoc_not_sent', {
			why: message
				.split(', ')
				.map((code) => t(`edoc_check_${code}`))
				.join(' '),
		});
	return t(kind === 'eInvoice' ? 'edoc_problem_refused' : 'ewb_problem_refused', { message });
}
