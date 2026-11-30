import type { TranslocoService } from '@jsverse/transloco';

/**
 * A location's refusal in words, for the form (K2) and the location's page (K3): `location_problem:<what>`, brief 26
 * B8's `location_problem:in_use:<reason>=<n>,…` listing everything still open or held there, and `shift_in_use`
 * naming who still works a removed shift. Anything else gets the screen's own fallback.
 */
export function locationProblemText(transloco: TranslocoService, error: unknown, fallback: string): string {
	const code = (error as { error?: { error?: { message?: string } } }).error?.error?.message ?? '';
	if (!code.startsWith('location_problem:')) return transloco.translate(fallback);
	const [, what, list = ''] = code.split(':');
	if (what === 'shift_in_use') {
		const [shift, people = ''] = list.split('=');
		return transloco.translate('location_problem_shift_in_use', { shift, people: people.split(';').join(', ') });
	}
	if (what !== 'in_use') return transloco.translate(`location_problem_${what}`);
	const items = list
		.split(',')
		.map((pair) => pair.split('='))
		.map(([reason, count]) => transloco.translate(`location_in_use_${reason}`, { count }));
	return transloco.translate('location_problem_in_use', { list: items.join(', ') });
}
