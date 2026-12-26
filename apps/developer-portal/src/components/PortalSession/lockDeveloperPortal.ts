/** Opens the sign-in in place of this page, which the PIN brings back. A page keeps what it has not saved first. */
export function openSignIn(): void {
	const { pathname, search, hash } = window.location;
	window.dispatchEvent(new Event('portal:leaving'));
	window.location.replace(`/__portal/login?next=${pathname}${search}${hash}`);
}

/** The lock button: ends this browser's session, then opens the sign-in, which comes back to this page. */
export async function lockDeveloperPortal(): Promise<void> {
	const response = await fetch('/__portal/lock', {
		method: 'POST',
		headers: { 'Content-Type': 'application/json', 'X-Portal-Request': 'identity-loom' },
		body: '{}',
	});

	if (!response.ok) throw new Error(`Portal lock returned ${response.status}`);
	openSignIn();
}
