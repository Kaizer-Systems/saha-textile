import { SIGNAL, signalSetFn } from '@angular/core/primitives/signals';

import { Select2 } from 'ng-select2-component';

/**
 * A theme dropdown that its form disabled shows it.
 *
 * ng-select2 keeps that state twice: the form's control tells it through `setDisabledState`, which only keeps the list
 * shut, while its class, what a screen reader hears and its clear button follow the `[disabled]` input alone. So a list
 * disabled by `control.disable()` couldn't be opened and looked as if it could. Here the input follows the control, and
 * there is one state. A control tells its list again whenever it is enabled or disabled.
 */
type SetDisabledState = (this: Select2, disabled: boolean) => void;

/** The library's own handler, kept so the adjustment is made once however often it is asked for. */
let own: SetDisabledState | null = null;

export function applyDisabledState(): void {
	const tell = (own ??= Select2.prototype.setDisabledState);
	Select2.prototype.setDisabledState = function showsIt(this: Select2, disabled: boolean): void {
		tell.call(this, disabled);
		signalSetFn(this.disabled[SIGNAL], disabled);
	};
}
