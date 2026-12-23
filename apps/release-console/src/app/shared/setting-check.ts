import { Injectable, inject } from '@angular/core';

import { type ConfirmRequest, ConfirmDialog } from './confirm-dialog';
import { ConsoleApi, type SettingCheck } from '../data/console-api';

/** Said in the dialog on the console's server, after what the setting does. */
export const SETTING_WORDS =
	'On the console’s server a project setting decides where later changes land, so it takes your device check.';

/** How long the console's mode is taken as read, before it is asked again. */
const MODE_MS = 60_000;

/**
 * Owner msg 66 ("Then yes, require it."): on the console's server, changing key links, vendor slots, repositories,
 * environments, domains or a project takes the device check, asked in the console's own confirm dialog with its PIN
 * boxes (the device's passkey where it has one). On the Mac nothing changes. The API refuses such a change on the
 * server without it, so a mode that cannot be read asks nothing and lets the API say so.
 */
@Injectable({ providedIn: 'root' })
export class SettingsCheck {
	private readonly api = inject(ConsoleApi);
	private readonly dialog = inject(ConfirmDialog);
	private mode: { at: number; server: Promise<boolean> } | null = null;

	private onServer(): Promise<boolean> {
		const now = Date.now();
		if (!this.mode || now - this.mode.at > MODE_MS) {
			const server = (async () => {
				try {
					return (await this.api.consoleMode()).mode === 'server';
				} catch {
					return false;
				}
			})();
			this.mode = { at: now, server };
		}
		return this.mode.server;
	}

	/** A setting saved without a question on the Mac: on the server, the device check. Null when it was closed. */
	async check(request: ConfirmRequest): Promise<SettingCheck | null> {
		if (!(await this.onServer())) return {};
		return this.withCheck(request);
	}

	/** A setting that asks "Are you sure?" on the Mac: on the server the same question takes the device check. */
	async confirm(request: ConfirmRequest): Promise<SettingCheck | null> {
		if (!(await this.onServer())) return (await this.dialog.ask(request)) ? {} : null;
		return this.withCheck(request);
	}

	private async withCheck(request: ConfirmRequest): Promise<SettingCheck | null> {
		const pin = await this.dialog.askCheck({ ...request, body: `${request.body} ${SETTING_WORDS}`.trim() });
		return pin === null ? null : { pin };
	}
}
