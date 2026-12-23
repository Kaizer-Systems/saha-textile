import { Select2 } from 'ng-select2-component';

/**
 * Keeps every letter typed into a theme dropdown's search box (the Create order buyer box turned "Priya" into "Pia").
 *
 * The cause is in ng-select2: its search box is drawn as `[value]="searchText"`, and `searchText` follows the box only
 * on keyup. The admin runs change detection after an event on the next frame (`eventCoalescing`), so the order of
 * things for a quick typist is: key 1 up (searchText = "P"), key 2 down (the box now reads "Pr"), then the frame, which
 * writes the older "P" back into the box. Key 2 is gone, and its own keyup then reads "P" from the box. Every dropdown
 * with a search box has the fault; a custom-search one shows it most, because its list is asked for while typing.
 *
 * The fix makes the library's own text follow the box at each `input` event, in the same turn as the key that changed
 * it, so no later paint ever holds a value older than the box. The search itself still starts on keyup, as before.
 * The box only exists while the dropdown is open and the library gives no hook for it, so the listener is added from
 * the box's own keydown, which the library's handler receives before the first letter goes in. A typeahead field (its
 * visible input is the search box) is left as the library has it: its keyup compares against the text before the key.
 */
interface SearchHost {
	searchText: string;
}
type KeyDown = (this: Select2, event: KeyboardEvent, create?: boolean) => void;

/** Search boxes already followed, so each gets one listener. */
const followed = new WeakSet<HTMLInputElement>();
/** The library's own handler, kept so the adjustment is made once however often it is asked for. */
let libraryKeyDown: KeyDown | null = null;

/** The dropdown's own search box (not a typeahead field, not the selection). */
const searchBox = (target: EventTarget | null): HTMLInputElement | null =>
	target instanceof HTMLInputElement && target.classList.contains('select2-search__field') ? target : null;

export function applyTypedLetters(): void {
	const library = Select2.prototype as unknown as { keyDown: KeyDown };
	const original = (libraryKeyDown ??= library.keyDown);
	library.keyDown = function keyDown(this: Select2, event: KeyboardEvent, create?: boolean): void {
		const box = searchBox(event?.target ?? null);
		if (box && !followed.has(box)) {
			followed.add(box);
			const host = this as unknown as SearchHost;
			box.addEventListener('input', () => {
				host.searchText = box.value;
			});
		}
		original.call(this, event, create);
	};
}
