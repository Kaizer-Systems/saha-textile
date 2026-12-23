/**
 * The name a message greets someone by, "Hello Ananya": the first word of the stored name, trimmed. A name whose first
 * word is somehow empty falls back to the whole name, and no name greets with nothing. Used where a template's note asks
 * for the first name (customer_activation, order_payment_link); a template that asks for a name or business name gets
 * it whole.
 */
export function greetingName(name: string | null | undefined): string {
	const whole = (name ?? '').trim();
	return whole.split(/\s+/)[0] || whole;
}
