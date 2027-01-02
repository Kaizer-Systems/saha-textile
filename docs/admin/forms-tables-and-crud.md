---
title: Admin forms, tables, and CRUD
wide: true
description: Conventions for operator forms, data tables, validation and actions.
status: implemented
audience: [beginner, frontend, operator]
last_verified: '2027-01-02'
source_of_truth:
    - apps/admin/src/app/shared/ui/table
    - apps/admin/src/app/data-access/interfaces/table.interface.ts
    - apps/admin/src/app/shared/directives/cell-words.directive.ts
    - apps/admin/src/app/shared/ui/form-fields
    - apps/admin/src/app/shared/ui/image-upload
    - apps/admin/src/app/shared/ui/record-missing
    - apps/admin/src/app/shared/ui/read-failed
    - apps/admin/src/app/core/disabled/disabled-stays.ts
    - apps/admin/src/app/core/state/opened-record.ts
    - apps/admin/src/app/core/media/saved-pictures.ts
    - apps/admin/src/app/shared/ui/tool-row
    - apps/admin/src/app/features/product/form-product
    - apps/admin/src/app/shared/ui/toast
    - apps/admin/src/app/shared/utils/reveal-opened.ts
    - apps/admin/src/app/features
---

# Admin forms, tables, and CRUD

The admin application builds its screens from shared tables, forms, dropdowns, toolbars and toasts. This page describes each of them, the rules a feature follows when it uses them, and the rules the product, banner and customer forms apply. Use these components before building another.

## Shared table responsibilities

The shared table coordinates:

- debounced search;
- page size and page number;
- sort field and direction;
- optional date-range filters;
- checkbox selection that stays through search, page, sort and page-size changes (a tick belongs to the row; with `selectionKey` it is also kept for the browser tab), the selection bar, chips and picked list, and `bulkActions` buttons shown while anything is ticked and the operator holds each button's permission (see [Product list bulk actions and drafts](./product-bulk-actions-and-drafts.md));
- row-action output;
- rating/date/currency presentation;
- loading-state resets;
- permission-shaped action visibility; and
- confirmation/delete modal hooks.

A feature component provides the table configuration and turns the table's emitted parameters into a query. It keeps no pagination or search state of its own unless its workflow differs.

## Row actions and table inputs

A feature declares row actions in `tableConfig.rowActions` (`ITableAction`, `apps/admin/src/app/data-access/interfaces/table.interface.ts`):

| Field             | Type               | Meaning                                                                                        |
| ----------------- | ------------------ | ---------------------------------------------------------------------------------------------- |
| `label`           | string             | Translation key; shown as the icon's hover name and screen-reader name                         |
| `actionToPerform` | string             | Emitted in the `action` output. `delete` always opens the delete modal first                   |
| `icon`            | string             | Remix icon class                                                                               |
| `permission`      | string or string[] | Hides the action without the permission. UX only: the API enforces the permission              |
| `deletedRows`     | boolean            | Show only on rows whose `status` is `deleted`. Without it, an action is hidden on deleted rows |
| `confirm`         | boolean            | Open the shared confirmation modal before emitting                                             |
| `rowStatuses`     | string[]           | Show only on rows whose `status` is one of these values                                        |

Table inputs beyond `tableConfig`: `hasCheckbox`, `hasDuplicate`, `topbar`, `pagination`, `loading`, `dateRange`, `searchPlaceholder` (a translation key saying what the search box looks for), `reading` (the query its rows come from), `selectionKey` and `deleteMessage`. `deleteMessage` is a translation key that replaces the delete modal's default "deleted permanently" text. Use it where a delete is a soft delete, as the customer list does with `customer_deleted_message`.

Pass `tableConfig` as a signal and replace it with `tableConfig.set({ ...base, data, total })` from the query effect. An effect runs while the page is being drawn, so rows it writes into `tableConfig.data` ask for no further drawing, and the table keeps showing the previous ones after a refetch.

## Table configuration

`ITableConfig` carries these fields beside `columns`, `rowActions`, `data` and `total`:

| Field         | Meaning                                                                                                                                                                                                                                             |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bulkActions` | Buttons shown while rows are ticked (`ITableBulkAction`: `label`, `actionToPerform`, `icon`, `permission`, `more`, `danger`, `direct`). A bulk action asks through the confirmation modal unless it is `direct`, and `more` lists it under **More** |
| `pickView`    | How a ticked row shows in the chips and the picked list (`title`, `image`, `detail`, `status`, `statusClass`)                                                                                                                                       |
| `maxPicks`    | The most rows one bulk action takes; past it the bar asks to act in two goes                                                                                                                                                                        |
| `bulkDelete`  | False hides the table's own bulk Delete, for a page whose bulk actions include it                                                                                                                                                                   |
| `compact`     | Narrower gaps between the columns (Bootstrap's `table-sm`), for a list that shares its row with something else. A list of nine columns or more is narrower by itself                                                                                |

A page's own filters go in the `tableFilters` slot beside **Show**; on a phone they drop under it at the screen's width, and a dropdown with a long name in it shrinks to the card. Columns accept `align: 'end'` for numbers, `action` to make the cell a link that emits that action with the row instead of opening the row ("6 products" on a tag), and for a `switch` column `labelField`, `labelClassField` and `lockField`. A row may carry `rowTone: 'danger'` to draw it red.

**A cell shows its words exactly as they were typed**, a `<` or an `&` among them too, so a page passes a name or a note to the list as it is. A column whose cells the page builds as markup (a status pill, a name over its SKU, a second line under a number) says `html: true`. The page escapes the words in it with `pill`, `nameLines`, `itemCell` or `escapeHtml` (`core/purchasing/purchasing-format.ts`), and the list cleans the markup before it shows it (`shared/directives/cell-words.directive.ts`). `shared/ui/table/table-html.spec.ts` reads every page and fails when a column of markup leaves out its mark, which would show the tags to the operator.

## Column widths

Every column is as wide as what it holds, between a least and a most. Each column names its kind: a list's column with `holds` (`TableColumnKind`, required on `ITableColumn`), a hand-written table with the class `holds-<kind>` on the `<th>`. The cells below follow their heading, and the widths are set once in `apps/admin/public/assets/scss/components/_table.scss`. A rule there finds a heading from the `thead` (`> thead:has(> tr > th…) ~ tbody`), never from the table (`.theme-table:has(> thead …)`): the browser would look through every row again for each cell, and a list of 400 rows would take seconds to draw. Nor does a rule ask a table what one of its rows holds (`.theme-table:has(app-order-parcel-challans)`): the browser would style the whole table again at each row added to it. The most width stands on the table's body as `--column-<place>-most`, and every cell reads it there, so a cell is matched against one rule instead of one for each kind.

| Kind      | What it holds                                | Width in pixels | Lines                         |
| --------- | -------------------------------------------- | --------------- | ----------------------------- |
| `pick`    | A tick box                                   | from 44         | One                           |
| `picture` | A photo or a logo by itself                  | from 64         | One                           |
| `actions` | A row's icons or buttons                     | from 60         | One                           |
| `count`   | Pieces, days, a percentage                   | from 44         | One                           |
| `entry`   | A box for a figure, a time or a day          | 112 to 180      | As the box needs              |
| `date`    | A day or a month                             | from 72         | One                           |
| `moment`  | A day with its time                          | 112 to 200      | The time may go under its day |
| `money`   | Rupees                                       | from 64         | One                           |
| `number`  | A document number, SKU, GSTIN, PAN or phone  | from 72         | One                           |
| `pill`    | A status or a switch, with words under it    | 72 to 260       | Each pill on one              |
| `label`   | A few fixed words: a method, a kind, a State | 64 to 200       | Breaks between words          |
| `name`    | A product, a business, an account, a thing   | 150 to 360      | Two at most                   |
| `person`  | A customer, an employee, who did something   | 110 to 260      | Two at most                   |
| `text`    | A sentence: a reason, a note, a list         | 100 to 320      | Breaks between words          |
| `choice`  | A dropdown or a box for words                | 160 to 340      | As the box needs              |

- **Names take two lines at most.** The shared list holds a plain name to two lines by itself and shows the whole of it on hover. A cell with markup of its own builds its name with `nameLines()` (`core/purchasing/purchasing-format.ts`); a template puts the class `name-lines` and the whole name as `title` on the element that holds the name.
- **A thumbnail stands beside its name**, in a flex row, never over or under it.
- **A document number, a reference, an SKU, a day or a time stays in one piece** inside a sentence too: a browser would break "TI/26-27/000006" at its hyphen, "26 Dec 2026" before its year and "9:57 pm" before its pm. The shared list does it for every cell. A template binds a sentence that may hold one with `[innerHTML]="words | wholeNumbers"` (`shared/pipes/whole-numbers.pipe.ts`, which escapes the words), and gives an element that holds only the number `text-nowrap`.
- **A figure's box** shows the whole of its figure: room for four digits at least, and for eight in an `entry` column, beside its ₹ too.
- **Nine columns or more** stand closer together, ten or more closer still, and eleven or more use a size of words one pixel smaller. Accounts' own lists of eleven (the day book, the refund vouchers) also let a name, a person, a reason and the row's buttons go below their least width, so that a long status such as "Waiting for the gateway" keeps its one line.
- **Below desktop width (1200 pixels)** the shared list draws each row as a card (`NarrowScreen`, `shared/util/narrow-screen.ts`): the picture and the name on top, the row actions in the corner, every other column a label with its value, and the page's tick box and the sorting links above the cards. A table written in a page's own template and wider than its frame does the same by itself (`RowCards`, `shared/util/row-cards.ts`, started once by the app): its markup stays a table, and each cell shows its column's heading above it. A table that fits stays a table. Three kinds never turn into cards and scroll inside their frame: one that keeps its first column in place (`table-sticky-first`: a month of attendance, a payroll run), a calendar, and one with the class `stays-table` (a financial statement, whose figures are read down a column).

`e2e/table-columns.admin.spec.ts` opens every page of the menu with the shop's records, then with the longest names and crores in English and in Bengali, at 1440, 820 and 390 pixels. It fails when anything runs past its cell or breaks inside a word or a figure, when a tablet's page scrolls sideways, when a name takes a third line, when a thumbnail stands between words, or when a table is wider than its place on a desktop screen. `shared/ui/table/table-columns.spec.ts` fails when a heading names no kind.

## Table request lifecycle

```mermaid
flowchart LR
    Input["Search, sort, page, date"] --> Table["Shared table state"]
    Table --> Event["tableChanged params"]
    Event --> Feature["Feature params signal"]
    Feature --> Query["TanStack query key"]
    Query --> Result["Rows + paging metadata"]
    Result --> Table
```

## Forms

Large forms such as product editing combine:

- reactive `FormGroup`, `FormControl`, and `FormArray` structures;
- route-derived create/edit mode;
- query-backed dropdowns;
- category, tag, attribute, and tax data;
- rich-text editing;
- date ranges;
- image selection, where the media modal uploads directly to Spaces and shows the preview once the worker finishes (the uploader's `oneOnly` mode hides its add button while a picture is set);
- a YouTube video field that validates the link through the API before the form can submit;
- product-type and variation logic; and
- tab/accordion presentation.

**Save waits for the record.** A form opened for a record by the id in its address keeps Save off, and sends nothing,
until that record is read (`OpenedRecord` and `openedByQuery`, `core/state/opened-record.ts`). When the reading failed,
Save stays off and `<app-read-failed>` stands in place of the form (`opened.failed`); its **Try again** is
`opened.again()`, or the query's `refetch()`. When nobody has the record (`404`, or an id that is not in the
list it is read from), `<app-record-missing>` (`shared/ui/record-missing`) stands in place of the form. So an address
with an id never adds a record, and an empty form never writes over a saved one. Until then the page isn't headed as a
new record either, and says nothing about it in plain words; a copy waits the same way for the coupon it copies. The Brand Kit, which is saved whole,
follows the same rule, and the Page Builder's **Go Live** and **Add section** wait for the layout.
A saved draft counts as such a record: posting a voucher removes the draft it was finished from, so neither **Post** nor
**Save draft** works before that draft is in the form, and an expense bill, a self-invoice or a purchase return entered
over an unread draft would be entered twice. A record that Save has just made is read back the same way
(`opened.read(...)`), so a second press never makes another. What a form reads beside its record (categories, pick lists,
the person's drafts) takes nothing off the record while it isn't there. In tests, `savesOnlyWhatWasRead` checks a form in one entry: nothing is sent while its
record can't be read or is on its way, and what is sent afterwards is that record.

**A page that can't be read ends its waiting.** `<app-read-failed>` (`shared/ui/read-failed`), an amber line with
**Try again**, stands in place of "Please wait..." on Shipping › Overview, Payment method, Currencies and the shipping
and commission rule builders; the two builders show `<app-record-missing>` for a rule set nobody has. An employee's calendar says that the person
is gone, that attendance is closed to the reader, or that something went wrong, as the server answered.

Three pop-ups follow the same rule: choosing a set in a new order, what is left to write in a language, and the Page
Builder's **History**. A set that nobody has or that has nothing left to sell, and a layout that is gone, show
`<app-record-missing>` with their own words.

**"None" is an answer.** A list says that it is empty only after the API has said so. While it is being read it says
nothing, and when it can't be read `<app-read-failed>` stands in place of the rows: "No payments yet" on a bill whose
payments can't be read would be false, and somebody could pay the bill twice. In a table a page draws itself, the
sentence stands behind the query's `data()`; one made of several readings asks `unreadOf`. The shared table does the rest for a page that hands it the query,
`[reading]="query"`; rows already read stay when reading them once more fails. The lists of payments, books, stock,
attendance, payroll and orders all follow it. In the same way the page of an order, a business, a supplier, a purchase, a
location or an item of the stock says "not found" only when the API answers that nobody has it (`nobodyHasIt`). In tests,
`saysNoneOnlyWhenRead` and `saysGoneOnlyWhenGone` (`read-failed.testing.ts`) check a list or a record in one entry each.

**A nought is an answer too.** A balance, a total or a count shows "₹0.00" or "0" only after the API has said so. Until
then the figure is the page's own dash (—), and a chip shows no count. "₹0.00 owed, the whole limit free" on a business
whose balance can't be read would be false, and more goods could go out on credit. What is worked out from several
readings is a dash as long as one of them is missing: the yearly cost of an increment waits for every person chosen, and
the counter offers no money back for an exchange before the new items have their price. A true nought stays a nought: an
empty bill is ₹0, and a period without a credit note has none. The value itself is `null` or `undefined` until it is
read, never `?? 0`, so an export, a warning or a button can't act on it. Where the price of a bill or a cart is a dash
because the server refused it, the reason stands above the totals; without a reason it is `<app-read-failed>`. An **Export** of figures that aren't there is
off, and so is the **Save** of a form that could not be filled (**Cash boxes**, the gift cards' settings). In tests,
`showsFiguresOnlyWhenRead` checks a figure, a count or a button in one entry.

**Saved pictures and files stay by their ids.** `showSavedPictures` (`core/media/saved-pictures.ts`) puts every saved
picture in its tile at once, in its order and with the version it was chosen with; the picture itself follows. One that
can't be read keeps a placeholder tile until someone takes it off, so a save never drops a picture unseen. A banner's
picture that was chosen or taken off while the saved one was still being read stays as the person left it. A category
sends its picture or icon only when someone changed it. `<app-attachments-box>` lists the files its document holds
(`filesOf`), also while their links are being read.

Keep the parts of such a form separate. The form component coordinates the form; mapping, validation, variant generation and mutation payload construction move into small typed helpers once they can be tested on their own.

## Dropdowns

A list of choices is the theme dropdown, `<select2 class="custom-select">` from `ng-select2-component`, not the
browser's own `<select>`. The same component shows a search box once its list is long enough.

- **Search box from 10 options.** `provideSearchThreshold()` in `app.config.ts`
  (`shared/ui/select/search-threshold.ts`) makes 10 the number for every theme dropdown that sets none. A field sets
  its own with `[minCountForSearch]`: `0` always shows the search box (customers, countries, States, calling codes),
  a large number never shows it.
- **A value has to be in the list first.** The dropdown empties a form control when it is given a value its list doesn't
  hold. A saved value that joins the list together with the record (a customer's own phone code) is set again in
  `afterNextRender`, once the list is drawn with it.
- **Options in the template.** A list that reads and writes a field of the page or of a row, without a form control,
  keeps its options beside it, as a browser's list does. `[value]` shows the choice and `(update)` takes the new one:

    ```html
    <label id="bank_kind_label">{{ 'bank_kind' | transloco }}</label>
    <select2
    	class="custom-select keep-case"
    	id="bank_kind"
    	ariaLabelledby="bank_kind_label"
    	[value]="kind()"
    	(update)="setKind($any($event.value))"
    >
    	@for (kind of kinds; track kind) {
    	<ng-option
    		[value]="kind"
    		[label]="'bank_kind_' + kind | transloco"
    	/>
    	}
    </select2>
    ```

    The words follow the language, and a value whose options arrive later shows once they are there. The component imports
    `Select2` and `Select2OptionDirective`. "Nothing chosen" is the empty text `''`, never `null`. A list that only adds
    something (a column, a member) starts again with `$event.component.writeValue('')`.

- **In a table that scrolls, the browser's list.** `.table-responsive` hides what reaches past its edge, at every width,
  so a theme dropdown's list is cut off under the last rows. A list in such a table is a
  `<select class="form-select">`, unless the rows below always leave room for it (a penalty rule's steps, the rent
  city in an employee's tax details).
- **Its width.** The box and its open list take the width of their place. In a line (a filter bar, a sentence with a list
  in it) that is the chosen word alone, and longer options are cut: add `min-w-cls` (220 px at least), or `w-100` beside
  another field of the same line. A value longer than the box stops before the arrow and is shown whole on hover.
- **Disabled.** `[disabled]` on a list without a form control, `control.disable()` on one bound to its form. Either way
  it is drawn grey, a screen reader hears it, and nothing can be picked in it (`shared/ui/select/disabled-state.ts`).
- **Esc shuts the open list alone.** A pop-up around it stays, with what was typed there, and hears of the next Esc
  (`shared/ui/select/own-escape.ts`).
- **Its name for a screen reader.** `ariaLabelledby` names the label's `id`. A `<label for>` doesn't reach the
  component. A list without a label on the screen has a translated `[title]`.
- **Words that follow the language.** `translatedOptions(() => [...])` (`shared/ui/select/translated-options.ts`)
  builds a list's options from translation keys (`{ value, key, params?, suffix? }`), or from words the screen
  holds (`{ value, label }`, such as a name staff typed). It rebuilds when the admin's language changes. It is the way for
  a form control and for a list with several choices (`[data]`). Add
  `keep-case` to the class so the words keep their own capitals; without it the theme capitalises every word.
- **Under the cursor and chosen.** The option under the cursor, or reached with the arrow keys, is a filled
  theme-colour bar with white text. The chosen option is theme-colour text on white. The menus built on
  ng-bootstrap's dropdown (locations, Export, More, bulk actions, Upload, the language switch), the header's profile
  and language menus, and the rich-text editor's Paragraph and Table lists follow the same two looks, in light and
  dark mode (`layout/_select2.scss`, `themes/_update.scss`, `components/_dropdown.scss`, `layout/_sidebar.scss`,
  dark twins in `themes/_dark-contrast.scss`).
- **Categories and product tags.** `<app-advanced-dropdown>` picks from a list with rows under rows, such as categories.
  It shows the saved choice in its own order and tells the page only what someone presses. `<app-tag-box>`
  (`features/tag/tag-box`) picks product tags wherever staff choose them; with `adds`, someone who holds `tag.create`
  types a new name and presses Enter to add it.
- **Products, customers and businesses.** `<app-pick-box>` (`shared/ui/pick-box`) picks them by search and keeps their
  ids: sale and launch products, a product's related, upsell, cross-sell and free products, a coupon's products,
  customers and businesses, the products of a question, a search word and a zone rule. Everything saved stays in the box
  until someone takes it out, also a product that is out of stock, hidden, live, or not among what the search finds.
  The page provides `PickNames` (`core/picks/pick-names.ts`), which reads the names of all its saved ids together
  (`ids=`, up to 50 a request). A deleted one says so on its chip. When the names could not be read, the box says that
  and is closed, and the ids stay as they were.
- The custom menus (More, bulk actions, Export, the header menus, the date-range picker's panel) stay menus; only
  lists of values are theme dropdowns.

## Validation layers

| Layer               | Responsibility                                            |
| ------------------- | --------------------------------------------------------- |
| Angular form        | Immediate operator guidance and interaction state         |
| Shared zod contract | Trust boundary for outgoing command and incoming response |
| API use case        | Business invariants and authorization                     |
| Persistence adapter | Storage mapping and database constraints                  |

Client validation improves the experience. It never replaces API validation.

### A disabled field

A disabled field is grey, takes no typing and doesn't open by mouse, key or touch. It also stays disabled when somebody
opens the browser's developer tools and takes `disabled` out of the page's HTML:

- `provideDisabledStays()` (`core/disabled/disabled-stays.ts`, one line in `app.config.ts`) notes what the admin itself
  disables and opens, for every box, list, row of a list, tick, button and group of fields, also in pop-ups and in rows
  drawn later. What anything else opens is disabled again before it can be used, and a value that a script sends in the
  same moment never reaches the form. A box that is only to read (`[readonly]`) is held in the same way and can still be
  clicked, as a date box is to open its calendar.
- The theme dropdown keeps its state in its code and not in the page. While it is disabled it takes no click on a row of
  its hidden list, no key and no clear (`shared/ui/select/disabled-state.ts`).

No form does anything for it: `[disabled]` or `control.disable()` is enough, and a field the admin opens works at once.

**This is a convenience, not a protection.** Anybody can send a request without the page. So for every field that can be
disabled the API decides by itself: it refuses a changed value in plain words (the State that a GSTIN doesn't have), or
works the value out again and ignores the one that was sent (the PAN from a GSTIN), or keeps the saved one (a credit
limit without the permission for it). A new disabled field comes with an API test that sends the
changed value, as `apps/api/test/disabled-fields-replica-set.test.ts` does.

## CRUD state model

A screen that writes through the API makes each of these states explicit:

1. **Idle** — safe to edit or invoke.
2. **Submitting** — duplicate submission prevented.
3. **Succeeded** — cache and navigation updated intentionally.
4. **Field validation failed** — errors mapped to controls where possible.
5. **Conflict** — stale version, duplicate slug/SKU, or changed inventory explained.
6. **Forbidden** — action rejected without leaking restricted data.
7. **Unexpected failure** — recovery and retry are clear.

## Bulk actions

The blog list's **Go Live** and **Take off shop** buttons follow this pattern, and the product list's seven actions follow it end to end ([Product list bulk actions and drafts](./product-bulk-actions-and-drafts.md)). Bulk delete, approval, publish and status actions need more than an array of selected ids:

- explicit scope and item count;
- confirmation for destructive operations;
- authorization for every target;
- partial-failure semantics;
- progress and completion feedback;
- cache invalidation; and
- an audit trail where required.

## Toolbars on one line

`<app-tool-row>` (`shared/ui/tool-row`) is a row of tools that stays one line at every width, as Payroll › Attendance
and My attendance use it. Each part carries `toolItem` with its key; parts go on the left, or on the right with
`toolEnd`. When the row is short of room, parts give way one step at a time, lowest number first:

| Input             | What it does                                                                                                   |
| ----------------- | -------------------------------------------------------------------------------------------------------------- |
| `toolFold`        | When the part moves into the **More** button at the row's end. Parts with the same number move together.       |
| `toolCompact`     | When the part shows its narrow form: its `[toolNarrow]` children (which start with `d-none`) for `[toolWide]`. |
| `toolNarrowClass` | Classes the part takes in its narrow form, such as `px-3` for a button shown as its icon alone.                |
| `toolHeading`     | The translation key of the part's heading in More; none for a single line such as Apply leave.                 |
| `toolEntries`     | The part's lines in More (`ToolEntry`: id, a translation key or words as they are, icon, current, off, hover). |

More is the theme's outline button with a chevron and an ng-bootstrap dropdown, each folded part under its own heading
with the current choice marked. A row given `[moreInto]` (a title row) has no More of its own: its folded parts are
listed first in that row's More. `<app-tool-choice>` is a choice made with one button that shows the current choice,
such as Days · Calendar · Penalties folded to "Days". The row measures its parts with their margins, again whenever its
width changes (ResizeObserver) or its words change (MutationObserver), before the browser paints, so it never wraps or
jumps. Use it for any toolbar that must stay one line; a part that never gives way needs no number.

Storybook › Admin › Layout › Tool Row shows the attendance toolbar with the admin's own words, in English and বাংলা: on
a wide card with every part on the row, then narrower, on a tablet and on a phone with More open. Its width control
narrows the card to watch the parts fold and come back.

## Toasts

Every toast in the admin is `AdminToast` (`shared/ui/toast/admin-toast.ts`), set once in `app.config.ts`. Call
`NotificationService.showSuccess` or `showError`; pass a second argument for a title line, a fix link and who can do
the fix:

```ts
this.notifier.showError(text, { title, fix: { label, link: '/setting/cash-boxes' }, who });
```

- Every toast has a visible × with a translated hover name. A click anywhere else on it also closes it, unless it
  carries an action.
- A toast closes after 5 seconds. The clock stops while the pointer is on it and goes on from where it stopped when
  the pointer leaves.
- A toast with a fix link or an action has no timer. Only its × or its action closes it. Following the fix link
  closes the toast and opens the page. A timed action, such as Undo before a mail goes, keeps its timer
  (`payload.timed`), so the toast never offers an action that has stopped working.
- Moving to another page closes every toast on screen. A toast raised by the step that opens the next page, such as
  "Saved" before the list opens, stays. A filter change in the address is not another page.
- The same words are not shown twice: a repeated message restarts the clock of the one on screen. A failed read that
  is retried three times shows one toast.
- Light mode draws a filled box per kind with its icon: the theme colour's deep shade (`--theme-deep`, `#096e5a` for
  the default theme), amber with dark text, red `#b92323`, and info in the admin's blue made 2% deeper. Dark mode draws
  a white card with a coloured left edge, and its links use `--theme-deep`. The styles live in `base/_reset.scss`. The
  dark twins change colours only, so both modes keep the same box.
- Every line of every kind reaches 4.5 : 1 in both modes: the title, the words, the fix link or action, the 80% "Who
  can fix it" line and the ×. `shared/ui/toast/toast-colours.spec.ts` reads the colours from the stylesheet and
  measures each line, for the default theme colour and for a sweep of Brand Kit colours.

## Things that open out of sight

A button that opens a form, a reply box or a list away from itself brings it into view with
`revealOpened(document, idOrSelector, options)` (`shared/utils/reveal-opened.ts`). The helper waits for the opened
part to be drawn, scrolls it into view and puts the cursor in its first editor or field. It never waits on a timer: it
looks in the frame after the button's own (the admin draws a click's changes in the next frame at the latest), then
in every frame for up to a second, for a part drawn after a load. The cursor moves only if it is still where it was
when the button was pressed, so someone who has already clicked or typed somewhere else keeps their place. Options:

- `block: 'start'` puts it at the top of its scroll box. The default, `nearest`, moves it only as far as needed.
- `ring: true` outlines it for a moment in the theme colour. The Inbox reply uses it.
- `focus: false` only scrolls, for a list or a table.

It is used by the Inbox's Reply, Reply all and Forward, the mailbox filter form, Cash › claim Reject, Stock ›
transfer Reject and Cancel, the bundle builder's product search, bundle price numbers, the product form's go-live
links and invalid fields, Accounts › Ledgers, the delivery-bills unbilled list, Settings › Payment methods,
GST registrations, E-documents keys, the accounts template, report and rule builders, location shifts, buyer zone
rules, payroll rules (leave types, leave and penalty rules, holidays, minimum wages, shifts), My attendance › My
days, the shared YouTube field, the shipping Try it test cart and the order checkout's new addresses. Give the
opened part an `id` when it has none.

## Coding rules

- Replace permissive `any` and unchecked casts when you move code onto shared contracts.
- Do not copy assignments embedded in conditions into new features.
- Do not use table configuration as an authorization mechanism.
- Keep destructive actions recoverable or explicitly confirmed.
- Do not show a success message for a method with no backend.
- Give every icon-only action a translated hover name: `[title]="'edit' | transloco"` on the button, link or click target. Use the same key for `aria-label` when one is set. `pnpm check:icon-titles` fails the lint on a missing one.
- Write table `rowActions` and `bulkActions` labels as translation keys (`edit`, `delete`, `view`, `go_live`). The shared table shows the row-action label as the icon's hover name and screen-reader name.

## Product form rules

The product form, described field by field on [Products](./products.md), writes through `POST /admin/catalog/products/:idOrSlug`. Its Go Live button and the product list both call `POST /admin/catalog/products/:idOrSlug/go-live`, which lists what stops the product going live. **Save and next** saves, then opens the next product from the list the form was opened from, or the list after the last one. Saving needs `product.edit`; a save that would change a price also needs `product.price`, and one that would change the status or Show on shop needs `product.publish` (refused with `product_price_not_allowed` or `product_publish_not_allowed`). Go Live needs `product.publish`.

- Product status is `live` or `disabled` here. Discontinuing is a separate action that writes a `410`, or a `301` when a live replacement is named. In the same transaction it disables every related, upsell and cross-sell relation that points to the product. Disabling a product leaves its relations alone, because public reads skip targets that are not live.
- A product that has ever been live keeps its SKUs.
- Tags are saved as a change (`tagChange`: the tags put on and the tags taken off), so a form left open never undoes a tag somebody else put on or took off.
- Changing the address writes a redirect from the old one.
- A made-to-order product must be live and needs a lead time.
- A badge cannot be both pinned and hidden.
- A selling price cannot exceed the MRP.
- Related, upsell and cross-sell lists hold up to 12 products.
- A live FAQ entry needs both English and Bengali text.

## Banner rules

Each banner has one record per position and slot, keyed as `{ownerType}:{ownerId}:{position}:{slot}`. The home hero has four layouts, chosen in one setting: `hero_full`, `hero_main_side`, `hero_main_stack` and `hero_center_sides`. Each layout sets its own slots: `hero_full` is a carousel of `main`, `slide_2` and `slide_3`. The two promo banners under the hero use `promo_wide`, with `item_1` and `item_2`. Every image must be a processed banner upload, and an active banner needs alt text in every active locale.

A slot takes a desktop image, with optional tablet and phone images. Phone applies below 768 px, tablet from 768 to 1199 px, and desktop from 1200 px. Images are not cropped. When the art contains text, the live-text fields are ignored and the alt text must repeat the words. A wide slot with text in its art needs a phone image.

## Customer screens

Customer list, create and edit (`/customer`, `/customer/create`, `/customer/edit/:id`) and the customer ledger read `/admin/customers/**`. The create page asks for `customer.create` and the edit page for `customer.update`. A soft delete hides a customer from the default list. Operators holding `customer.restore` get a Live and Deleted filter in the header. The Deleted view offers only Restore, behind the confirmation modal. If another customer holds the email or phone, the toast says which one, in the admin's language.

## Names and addresses

Put `appTitleCase` on the `input` or `textarea` of a person's or a business's name and the field starts each word with a capital when it loses focus. On an address line (building and street, area, landmark, city) write `appTitleCase="address"`: the linking words (near, opposite, opp, next to, the, of…) stay small, so `near city centre mall` becomes `near City Centre Mall`. Both ask a phone's keyboard to start each word with a capital. Leave it off PIN code, email, GSTIN and phone fields. The rules are described in [Addresses and country data](../business-flows/addresses-and-geo-data.md#capitals-in-names-and-addresses).

The names rule is on the customer, business, supplier, employee, company profile, GST registration, shop details, bank account (holder), petty cash (supplier), courier and transporter, signature and counter sale names, and on the admin's own name (My account and the invitation page). The address mode is on the address form, the customer, business and supplier addresses, the shop details, locations and stores addresses, the counter sale's address and the order's invoice address.

In the shared address form (`shared/ui/postal-address-form`), the calling code beside a phone number is a theme dropdown with one line per country (flag, code and name) that always shows its search box. A browser `select` inside an input group keeps Bootstrap's room for its arrow (`.theme-form-2 .input-group > select.form-select`), so the arrow does not cover the value.

## Phone dial selects

Phone dial selects take their lines from the server's one country list (`GeoGateway.countries()`), without the countries on [Settings › Countries we don't offer](./countries-not-offered.md). `phoneCodeOptions` (`shared/util/phone-code-options.ts`) turns `phoneCodesFor(lists, [saved code])` into select2 lines with the HTML labels and the local sprite `/assets/images/flags/flags.png`, with `flags@2x.png`. Use the shared `.country` and `.iti-flag` markup.
