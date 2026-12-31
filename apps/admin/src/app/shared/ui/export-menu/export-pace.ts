import { REQUEST_LIMIT_HEADERS } from '@saha-textile/contracts/values';

import { MINUTE_MS, told, waitAsked, waited } from '@core/lists/too-many-calls';

import type { HttpHeaders } from '@angular/common/http';

/** Between two calls of a series whose answers don't say what is left: half of the 100 a minute the API takes by itself. */
const PAUSE_MS = MINUTE_MS / 50;

/**
 * How fast the files of a long export are asked for, one after another. The API counts the calls of one internet address,
 * and a whole office has one address: a series takes at most half of them, so that the colleagues can go on working.
 *
 * Each answer says how many calls are left and when the count begins anew. What is left above the half is spread over that
 * time. Once only the half is left, whoever used the other one, the series waits for the new count.
 */
export class ExportPace {
	/** When the next file of a series may be asked for. */
	private next = 0;

	/** An answer came to what was asked at that moment. */
	heard(askedAt: number, headers: HttpHeaders): void {
		const left = told(headers, REQUEST_LIMIT_HEADERS.left);
		const above = left - told(headers, REQUEST_LIMIT_HEADERS.limit) / 2;
		const endsIn = told(headers, REQUEST_LIMIT_HEADERS.endsIn) * 1000;
		const spread = above >= 1 ? endsIn / above : endsIn;
		this.next = askedAt + (endsIn > 0 ? spread : PAUSE_MS);
	}

	/** Whether that was the API's "too many calls" (429). The next one then waits as long as the answer says, else a minute. */
	refused(error: unknown): boolean {
		const wait = waitAsked(error);
		if (wait === null) return false;
		this.next = Date.now() + wait;
		return true;
	}

	/** Done when the next file may be asked for. */
	async turn(): Promise<void> {
		const wait = this.next - Date.now();
		if (wait > 0) await waited(wait);
	}
}
