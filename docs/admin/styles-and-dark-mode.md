---
title: Admin styles and dark mode
wide: true
description: How the admin's global stylesheet is built, the named colours that keep every text at WCAG AA, how dark mode is split into a colour-only file that loads only in dark mode, how a dark choice is applied before the app starts, and the checks that keep both modes readable and the same layout.
status: implemented
audience: [beginner, frontend]
last_verified: '2027-01-02'
source_of_truth:
    - apps/admin/scripts/dark-theme.mjs
    - apps/admin/scripts/build-dark-theme.mjs
    - apps/admin/vite.config.ts
    - apps/admin/public/assets/js/theme-mode.js
    - apps/admin/public/assets/scss/utils/_admin-colours.scss
    - apps/admin/public/assets/scss/utils/_theme-color.scss
    - apps/admin/public/assets/scss/themes/_contrast.scss
    - apps/admin/public/assets/scss/themes/_dark-colours.scss
    - apps/admin/public/assets/scss/themes/_dark-contrast.scss
    - apps/admin/src/app/core/brand/theme-mode.ts
    - apps/admin/src/app/core/brand/theme-shades.ts
    - apps/admin/src/app/core/insights/chart-tokens.ts
    - apps/admin/src/app/layout/header/widgets/mode
    - docker/images/admin-nginx.conf
    - e2e/dark-mode.admin.spec.ts
    - e2e/colour-checks.ts
    - apps/admin/public/assets/scss/components/_choice-box.scss
    - apps/admin/public/assets/scss/components/_forms.scss
    - apps/admin/public/assets/scss/layout/_select2.scss
---

# Admin styles and dark mode

The admin keeps its template theme's look. Its global styles start in `src/styles.scss`, which imports the self-hosted fonts and `public/assets/scss/app.scss` (Bootstrap, the toast and carousel styles, Remix Icon and the theme). Vite compiles that file for `index.html`. Each component keeps its own styles.

Remix Icon is version 4.9.1, the same as the shop's. `public/assets/scss/vendor/remixicon/remixicon.scss` is the package's `remixicon.css` with only its `@font-face` changed, to the two formats browsers load: `public/assets/fonts/remixicon/remixicon.woff2` and `remixicon.woff`. [Styles, dark mode and fonts](../storefront/styles-and-fonts.md#version-files-and-licence) describes the files, the licence and how to move to a newer version.

Dark mode is a file of its own: light pages never download it, and it can only change colours.

## Named colours

Every admin text reaches WCAG AA against what is behind it (4.5 : 1, or 3 : 1 for large text) in both modes. The colours that make that true have names, so theme pieces and components use a name instead of typing a colour, and a colour is changed in one place.

| Name                   | Light                        | Dark                         | Used for                                                       |
| ---------------------- | ---------------------------- | ---------------------------- | -------------------------------------------------------------- |
| `--theme-strong`       | 75% theme colour + 25% black | same                         | Fills under white text: buttons, the active page, pills        |
| `--theme-strong-hover` | 65% theme colour + 35% black | same                         | Their hover, the second stop of the active tab                 |
| `--theme-ink`          | `--theme-strong`             | the theme colour             | The theme colour as text: links, outline buttons, active tabs  |
| `--theme-ink-on-tint`  | 66% theme colour + 34% black | 70% theme colour + 30% white | Theme-coloured text on the dashboard tiles' pale tints         |
| `--theme-deep`         | see below                    | same                         | The success toast's fill; toast links on the dark-mode card    |
| `--admin-ink-2`        | `#4a5568`                    | `#c3cad1`                    | Secondary text: dates, tile labels, the breadcrumb's last step |
| `--admin-muted`        | `#5f6b7a`                    | `#98a6ad`                    | Help lines, `.text-muted`, placeholders, empty states          |
| `--admin-ok`           | `#15803d`                    | `#4cc38a`                    | Done, in stock, approved; `.text-success`                      |
| `--admin-warn`         | `#8a5a00`                    | `#f2c66d`                    | Pending, draft; `.text-warning`                                |
| `--admin-bad`          | `#b42318`                    | `#ff9b93`                    | Failed, out of stock, cancelled; `.text-danger`                |
| `--admin-info`         | `#0369a1`                    | `#7dc4f0`                    | In progress; `.text-info`; blue outline buttons in dark mode   |
| `--admin-on-yellow`    | `#3d2a00`                    | same                         | Text on yellow badges                                          |
| `--admin-alert`        | `#d92d20`                    | same                         | The bell's unread count; the red buttons (`.btn-danger`)       |

Light values are in `utils/_admin-colours.scss`, part of the main stylesheet. Dark values are in `themes/_dark-colours.scss` under `body.dark-only`, so they ship in the dark file. The theme colour ones are worked out from `--theme-color`, so a Brand Kit colour change keeps them right. The bright theme colour itself stays for icons, lines and progress bars, which need only 3 : 1.

`--theme-deep` is the theme colour deep enough for white words at every strength the admin draws them, down to a toast's 80% "Who can fix it" line. The rule is in `core/brand/theme-shades.ts` (`deepShade`): the lightest mix of the theme colour with black, in whole-percent steps, on which white words at 80% strength still reach 4.5 : 1. A fixed ratio cannot promise that for every Brand Kit colour, so the app works the shade out and sets it beside `--theme-color` whenever the colour is set (`applyThemeColor`, `restoreThemeColor`). Until then the stylesheet's own value applies: 67% theme colour + 33% black, the rule's answer for the default `#0da487` (`#096e5a`).

In Sass, `tc-fill($color)` and `tc-ink($color)` (in `utils/_theme-color.scss`, beside `tc()`) return `var(--theme-strong)` and `var(--theme-ink)` for the theme colour and leave any other colour as it is. The theme's button loop uses them, except for the red buttons: Delete, Discard and Cancel order take `--admin-alert` as their fill, and as their words on white when pointed at (4.8 : 1).

Where the contrast rules live:

- **Theme rules** carry the named colours where they are written: buttons, pagination, badges, the active tab, the status pills, help text, empty states, the sign-in title and subtitle, the bell, and every rule that colours text with the theme colour. A dropdown menu's current choice (`.dropdown-item.active`, in `themes/_update.scss`) reads at full strength in `--theme-ink`, semibold, in both modes. The line under the cursor, or reached with the keyboard, is a filled `--theme-strong` bar with white text, the chosen line included; its icon turns white with it. The theme dropdown's open list follows the same two looks (`layout/_select2.scss`): the chosen option in `--theme-ink` on white, the option under the cursor a filled bar.
- **The side menu's gradient** (`$sidebar-gradient` in `utils/_admin-colours.scss`) keeps its slow movement in three deep shades of the theme colour, so its white text reaches 4.5 : 1 at every moment. Dark mode keeps the theme's dark menu.
- **A disabled field** looks disabled, whatever kind it is (`components/_forms.scss`, its dark twin in `themes/_dark-contrast.scss`). A text box, a browser's list and the theme dropdown have Bootstrap's ground for it (`$input-disabled-bg`, `#e9ecef`) in light mode and the card's own ground (`$dark-card-background`, `#1c2128`) in dark mode; their text keeps its colour and at least 4.5 : 1 on both. A tick box and a switch fade to half. A box that is only to read (`[readonly]`) has the same ground, because nobody can type in it either. Three kinds stay as they are, named once in `$box-only-to-read` (`utils/_variables.scss`): a date, whose box opens its calendar, a number that the minus and plus beside it change, and a link or code with a Copy button.
- **`themes/_contrast.scss`** (loaded last) holds what has no theme source: Bootstrap's `.text-muted`, `.text-success`, `.text-danger`, `.text-warning`, `.text-info`, `.help-text`, the breadcrumb's last step, select placeholders, yellow badges, and amber links on the warning banner.
- **`themes/_dark-contrast.scss`** holds the dark rules the theme's own dark mode lacks: light text in tables, popup titles, form labels, menus, select boxes (through ng-select2's `--select2-*-text-color` variables) and page numbers, the warning banner as dark amber instead of purple, the grey note box (`.alert-light`) as the grey surface of a table's header with light words instead of white on pale grey, rows marked red, amber or green (`.table-danger`, `.table-warning`, `.table-success`) on a dark ground of the same meaning, lines drawn in a colour (`.border-warning` and the others) in that colour instead of the grey of every other line, the words, links and outline buttons of a red box (`.alert-danger`) in white, a coloured letter on a badge that stays white (`.badge.bg-light`) in light mode's colour, and the same chosen and under-the-cursor looks for menus, the theme dropdown's list and the rich text editor's Paragraph and Table lists.

## Chart colours

Business Insights charts (see [Business insights](./insights)) read their colours from `--ins-*` custom properties, declared beside the named admin colours: in `utils/_admin-colours.scss` for light and in `themes/_dark-colours.scss` for dark. `core/insights/chart-tokens.ts` (`readChartTokens`) reads them from the page at draw time and falls back to the light values, so a chart redraws in the right colours when the mode changes. `ChartTokensStore` in the same file also holds the **Colours + patterns** choice: on unless the person turned it off, and kept for each signed-in person in this browser.

| Name                                                          | Light                                      | Dark                                     | Used for                                                                                                 |
| ------------------------------------------------------------- | ------------------------------------------ | ---------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `--ins-s1` to `--ins-s8`                                      | Eight series colours                       | Eight matching colours for the dark card | One colour per kind of series, fixed and never re-ordered, chosen to stay apart for colour-blind readers |
| `--ins-q1` to `--ins-q7`                                      | A one-hue blue ramp, faint to strong       | The same ramp reversed                   | Sequential values such as heat maps                                                                      |
| `--ins-ghost`                                                 | `#9aa9ad`                                  | `#5d6f74`                                | The comparison series drawn behind the current one                                                       |
| `--ins-grid`, `--ins-axis`                                    | `#e7eeec`, `#b9c6c3`                       | `#233034`, `#3a4b50`                     | Grid lines and axes, kept quiet                                                                          |
| `--ins-surface`                                               | `#ffffff`                                  | `#1c2128`                                | The chart's own background                                                                               |
| `--ins-band`                                                  | `rgba(237, 161, 0, 0.12)`                  | `rgba(241, 180, 101, 0.12)`              | Highlighted bands, such as a festival window                                                             |
| `--ins-good`, `--ins-warn`, `--ins-serious`, `--ins-critical` | `#0ca30c`, `#fab219`, `#ec835a`, `#d03b3b` | Same                                     | Status marks on health figures                                                                           |

The chart's text uses the named admin colours (`--admin-ink-2`, `--admin-muted`, `--admin-ok`, `--admin-bad`), so it meets the same contrast rules as the rest of the admin.

## Choice boxes

A box picked with its radio (a saved address, a payment method at checkout) carries `is-chosen` when it is the choice: `components/_choice-box.scss` draws a 2 px ring in the theme colour as an outline, so nothing moves or resizes when the choice changes. A line needs only 3 : 1, so the same ring serves both modes and has no dark twin. Use the class on any new picked box rather than writing another border.

## Plain buttons

A button with no colour class of its own, such as the × that removes a filter row (`btn btn-sm p-0`), takes the text colour around it in dark mode: `themes/_dark.scss` sets Bootstrap's `--bs-btn-color` to `currentColor` for every `.btn` without a colour class. Without the rule such a button keeps Bootstrap's near-black on the dark card (1.05 : 1); with it the button reads like the labels beside it (6.6 : 1). The rule changes nothing in light mode. Buttons with a colour class (theme, outline, Bootstrap's colours, link, close, and the theme's own such as `btn-animation`) keep their own colours; a new button colour class joins the list in that rule. `scripts/dark-theme.spec.ts` checks the rule reaches the dark file.

## Buttons reached with the Tab key

A button reached with the Tab key keeps its fill and its words and wears the ring the charts wear: 2 px in `--theme-ink`, 2 px away from it, in both modes; white in a coloured box of dark mode. The rule stands once, on `.btn` in `components/_buttons.scss`; the mouse never shows the ring. Bootstrap draws such a button in its `hover` colours (`--bs-btn-hover-bg`, `--bs-btn-hover-color`, `--bs-btn-hover-border-color`), so a filled kind that names none loses its fill there. The kinds of the theme's colour loop name them; a new filled kind does the same, or repeats its fill in a `:focus-visible:not(:hover)` rule as `btn-animation` does.

## Picked buttons and open menus

The picked button of a group (`btn btn-outline active`) and an outline button whose menu is open (`show`) wear a pale tint, 12% of the theme's colour, with words and frame in `--theme-ink-on-tint`, the shade made for that tint: 5.5 : 1 in light mode, 6.1 : 1 in dark mode. The rule stands once, in `components/_buttons.scss`, and holds in both modes and for a button reached with the Tab key; under the cursor they are filled like every outline button. The theme's own rule (`.btn.active`, `.btn.show`) fills them with its colour, on which the green words were lost. Media's two views are icons only, so the picked one keeps that full fill with a white icon. A pressed key of the PIN pad keeps its own grey wash, with its digit in `--admin-ink-2`.

## Form labels and placeholders

Form labels and placeholders read exactly as their words are written, in sentence case ("Leave type", "Why (optional)"). The theme's own rules capitalise every word of them, so these rules set `text-transform: none`:

| Rule                                                                         | File                     |
| ---------------------------------------------------------------------------- | ------------------------ |
| `.form-label-title` (labels of `app-form-fields` and most form pages)        | `components/_forms.scss` |
| `.theme-form` inputs' and text areas' placeholders                           | `components/_forms.scss` |
| `.theme-form .select2-selection__placeholder`                                | `components/_forms.scss` |
| The Roles page's permission switches (`.roles-form ul li`)                   | `components/_forms.scss` |
| A `select2`'s placeholder inside `.custom-select` (it inherits the capitals) | `layout/_select2.scss`   |

So a word carries its own capitals in `en.json`: write "PAN", "GSTIN", "ID" and "URL" in capitals and start a label or placeholder with a capital letter. A label that is only a unit elsewhere (`pn_days`, "days") gets a word of its own for the label (`pnc_days`, "Days"). Bengali is unaffected; the Latin words it keeps ("alt", "px", the clause letter "b") are written as they should read.

Everything else keeps the theme's capitals: page titles, card headers, table headers, badges, the sidebar, and a `select2`'s chosen value and option list (names in person pickers stay capitalised). The `keep-case` modifier keeps an email's case in a `select2`; on inputs its placeholder rule has nothing to undo.

What people type is a different matter: names and address lines get their capitals when the field is left, through the `appTitleCase` directive, not through CSS (see [Addresses and country data](../business-flows/addresses-and-geo-data.md#capitals-in-names-and-addresses)).

## Selects inside an input group

`.theme-form-2` gives every select a 10 px padding on both sides, which leaves no room for Bootstrap's arrow when the select is only as wide as its text. A select inside an `.input-group` (the calling code beside a phone number in the address form) keeps Bootstrap's own arrow room, `$form-select-indicator-padding` (`.theme-form-2 .input-group > select.form-select` in `components/_forms.scss`), so the arrow does not cover "+91". Other selects keep the theme's padding.

## Where the dark rules come from

The theme writes dark mode by hand as rules under `body.dark-only`, mostly in `themes/_dark.scss`, with small parts in `layout/_rtl.scss` and `pages/_login.scss`. They stay there, and are edited like any other theme rule. The build splits them out of the compiled CSS in two places, both using `scripts/dark-theme.mjs`:

| Step                                         | What it does                                                                                                                                                             |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `stripDarkRules` (PostCSS, `vite.config.ts`) | Removes every selector containing the `.dark-only` class from the main stylesheet. In a mixed list such as `.badge, body.dark-only .badge`, only the dark half goes.     |
| `styles` script                              | Sass compiles `app.scss` to `public/assets/scss/app.gen.css`; `scripts/build-dark-theme.mjs` then writes the dark rules alone to `public/assets/css/theme-dark.gen.css`. |

`stripDarkRules` only touches `src/styles.scss`. A component's own `:host-context(body.dark-only)` styles (the sidebar's dark logo, the inbox) are small, scoped and stay with the component.

`styles` runs before `dev` and `build` (`predev`, `prebuild`). Both outputs are generated and ignored by git. After changing a theme file while a dev server runs, run `pnpm --filter @saha-textile/admin styles` to refresh the dark file.

## Colours only

`darkRulesOnly` keeps a declaration only when it cannot move or resize anything:

- colours, backgrounds, shadows, `fill` and `stroke`, and custom properties;
- border and outline colours. A shorthand such as `border: 1px solid #1d3436` becomes `border-color: #1d3436`, and `border-bottom: none` (the theme hiding a line in dark mode) becomes `border-bottom-color: transparent`, so the line keeps the light theme's width;
- paint-only effects: `filter` (the theme inverts some icons), `opacity`, blend modes, and `animation: none` (the dark sidebar stops the moving gradient).

Everything else is left out, for example padding, sizes, `display`, `font-weight` and border radius. The script prints how many declarations it kept and left out; `DARK_THEME_VERBOSE=1` lists every one.

## When it applies

| Piece                                         | Role                                                                                                                                                                                                                                     |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `public/assets/js/theme-mode.js`              | A small classic script in `<head>`, before the app loads. When this browser chose dark, it links the dark stylesheet, paints the page background dark until the file arrives, and adds `dark-only` to `<body>` as the parser creates it. |
| `ThemeModeStore` (`core/brand/theme-mode.ts`) | Created by `App` on every screen, sign-in included. Holds the mode, applies it with `applyThemeMode`, and saves the choice.                                                                                                              |
| `app-mode` (`layout/header/widgets/mode`)     | The header's moon/sun switch. Its translated hover name says "Switch to dark" or "Switch to light". Enter and Space work as well as a click.                                                                                             |

The choice is per browser: `localStorage` key `st_admin_theme`, `dark` or `light`, beside the theme colour's `st_admin_theme_color`. Without a choice the admin is light. Other open admin tabs follow a switch at once through the `storage` event. When storage is refused (some private windows), the switch still works for the visit.

`applyThemeMode` links the stylesheet first and adds the class once the file has arrived, so the page never shows the light theme with dark-mode component colours in between. Switching back to light removes both.

### No flash

A page that starts dark is dark from its first paint:

- the stylesheet link carries `blocking="render"`, so browsers that support it wait for the file before painting;
- until it arrives, the script sets the dark page colour (`#0b141d`, the dark stylesheet's own `body.dark-only` background) on `<html>`, so other browsers paint dark too, then removes it;
- `<body>` gets its class from a mutation observer, whose callback runs before the browser next draws.

The script and the store must agree on the key, the file, the link id and the class. A unit test reads the script and checks each one, and checks the stand-in colour against the built stylesheet.

### Caching

The production admin container (`docker/images/admin-nginx.conf`) marks hashed build files as immutable for a year. The dark stylesheet and the boot script keep their names from release to release, because the script must know the file's address before the app runs, so they are served with `Cache-Control: no-cache` and browsers check them on every visit.

### Dark pictures

`ThemeModeStore.pick(light, dark)` returns the Brand Kit's dark picture in dark mode when one is set, otherwise the light one. The sign-in page uses it for its logo. The sidebar switches with its own component styles (see [Brand Kit](./brand-kit.md)).

## Checks

| Check                  | Where                                   | What it proves                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ---------------------- | --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Split and filter       | `scripts/dark-theme.spec.ts`            | Dark selectors leave the main stylesheet, mixed lists keep their light half, only paint survives, hidden borders become transparent. The grey note box's words, help lines and links reach 4.5 : 1, and so does everything in a marked row, on a page and in a popup, everything in a red box and a coloured letter on a white badge; coloured lines keep their colour. The hint in the header's search box is as light as in the other search boxes. A button reached with the Tab key keeps its fill and its words, and its ring reaches 3 : 1. A picked button, one whose menu is open and a pressed PIN key can be read. |
| Store and boot script  | `src/app/core/brand/theme-mode.spec.ts` | Saved choice, toggling, refused storage, other tabs, `pick`, and the boot script's behaviour and agreement with the app.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Downloads and no flash | `e2e/dark-mode.admin.spec.ts`           | Light pages request no dark file; the switch loads it and is remembered; a reload is dark before Angular runs; the main stylesheet has no dark rules.                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Parity                 | `e2e/dark-mode.admin.spec.ts`           | On every admin screen and on sign-in, every visible element on the first screen has the same position, size, padding, margin and font in both modes. A signed-in screen is opened once and switched in place with the header's switch, so both modes show the same data; sign-in is opened once in each mode.                                                                                                                                                                                                                                                                                                                |
| Contrast               | `e2e/dark-mode.admin.spec.ts`           | Every visible text on every admin screen (the whole page), six screens at phone size, and the delete question, header menus, an open select list, the media upload popup and the search suggestions, in both modes.                                                                                                                                                                                                                                                                                                                                                                                                          |
| Keyboard               | `e2e/dark-mode.admin.spec.ts`           | "Add Tag" reached with the real Tab key keeps its fill and its words in both modes, and its ring reaches 3 : 1.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

`e2e/colour-checks.ts` holds the page functions both apps' dark-mode specs use: `firstScreen` for parity, `lowContrast` for WCAG AA text contrast and `buttonLook` for a button's words, fill and ring. The admin runs `lowContrast` with see-through layers blended as the eye sees them and with text under a popup's backdrop skipped; the shop's spec runs it with both switched off.
