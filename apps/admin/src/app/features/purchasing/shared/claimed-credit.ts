import { firstValueFrom } from 'rxjs';

import { rupees } from '@core/purchasing/purchasing-format';
import { monthLabel } from '@features/payroll/payroll-format';

import type { GstReturnsGateway } from '@core/accounts/gst-returns.gateway';

/**
 * The words a cancel pop-up adds when a GSTR-3B already claimed the bill's input tax: the return's month and the tax,
 * which the next return gives back. Null when none did, or when it can't be read now: cancelling says the rest.
 */
export async function claimedCredit(
	gst: Pick<GstReturnsGateway, 'claimedOn'>,
	kind: 'purchase-entry' | 'expense-bill',
	id: string,
	lang: string,
): Promise<{ month: string; tax: string } | null> {
	const claimed = await firstValueFrom(gst.claimedOn(kind, id)).catch(() => null);
	return claimed?.claimedIn ? { month: monthLabel(claimed.claimedIn, lang), tax: rupees(claimed.taxINR) } : null;
}
