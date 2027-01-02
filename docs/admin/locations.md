---
title: Locations
description: Warehouses, stores and offices as the software keeps them, the Settings › Locations screens, the default stock location, Works here and Can only look, the header pill, the place mark every admin route carries with its guard and test, and how the admin greys what a person can only look at.
status: implemented
audience: [backend, frontend, operator]
last_verified: '2027-01-02'
search_keywords: location warehouse store office short code ships online courier pickup stores page GST registration default stock location works here can only look header pill place mark place guard AtPlace PlaceNamed WithinReach EveryPlaceOnly NotPlaceBound location_out_of_scope location_needed appActsAt appRecordAt look only reach
source_of_truth:
    - packages/contracts/src/locations.ts
    - packages/core-domain/src/locations/location-rules.ts
    - packages/core-domain/src/locations/opening-hours.ts
    - packages/core-domain/src/locations/stock-location.ts
    - apps/api/src/locations/locations.controller.ts
    - apps/api/src/locations/locations.service.ts
    - apps/api/src/locations/place.decorator.ts
    - apps/api/src/locations/place-resolvers.ts
    - apps/api/src/locations/location-reach.guard.ts
    - apps/api/test/place-marks.test.ts
    - apps/admin/src/app/features/setting/locations
    - apps/admin/src/app/shared/util/location-reach.ts
    - apps/admin/src/app/shared/directives/acts-at.directive.ts
    - apps/admin/src/app/shared/components/location-chip/location-chip.ts
---

# Locations

A location is a place the business works from: a warehouse, a store or an office. Stock is held at a location, an order ships from one, a tax invoice is issued under its GST registration, and every posting in the books carries one. A person in the admin sees and changes only the records of the locations marked on their own card. This page covers the Settings › Locations screens, the rules a location follows, and the mechanism that ties every admin route and every admin button to a person's locations.

## What a location is

| Property                       | Field                                                                  | Meaning                                                                                                                                                                                                                                                                |
| ------------------------------ | ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Name and short code            | `name`, `shortCode`                                                    | The short code is 2 to 6 capitals or digits, unique across locations, and shows on lists. A new name also goes to the [ledgers of its cash boxes](../accounts/cash.md), in the same save; one typed for a day to come goes to them [on that day](./detail-changes.md). |
| Warehouse                      | `warehouse`                                                            | Holds stock.                                                                                                                                                                                                                                                           |
| Store                          | `store`                                                                | Sells at a counter. A store is always a warehouse too: switching Store on switches Warehouse on.                                                                                                                                                                       |
| Office                         | `office`                                                               | Holds no stock. It cannot be combined with Warehouse or Store.                                                                                                                                                                                                         |
| Courier pickup point           | `courierPickup`                                                        | A courier collects parcels here.                                                                                                                                                                                                                                       |
| Ships online orders            | `shipsOnline`                                                          | Online orders can be sent from here, and its free stock counts on the website and on Create order.                                                                                                                                                                     |
| Show on the shop's Stores page | `showOnStoresPage`, `storeLocationId`                                  | Only a store. The location links to the Stores entry the shop's Contact page shows.                                                                                                                                                                                    |
| Address and contact            | `address`, `pin`, `city`, `stateCode`, `phone`                         | A store, and a location on the Stores page, needs its address and PIN code.                                                                                                                                                                                            |
| GST registration               | `gstRegistrationId`                                                    | The registration its sales are billed under. It must be in the location's State.                                                                                                                                                                                       |
| Name on its documents          | `invoiceIdentity`                                                      | The company's name as registered, or the location's own name under the company's.                                                                                                                                                                                      |
| Email, jurisdiction, signature | `email`, `jurisdiction`, `signatureId`                                 | What its documents print. Blank email: the company's. Jurisdiction prints as "Subject to Kolkata jurisdiction". No signature picked: the company's.                                                                                                                    |
| Days, hours and shifts         | `hours`, `shifts`                                                      | The days it is open with their hours (closed days are its weekly offs for attendance), and its named shifts.                                                                                                                                                           |
| Cash                           | `counterCashBox`, `pettyCashFloatINR`, `cashLimitINR`, `cashLimitTell` | A counter cash box, the petty cash float, and the cash limit above which "Deposit to bank" goes on the worklist.                                                                                                                                                       |
| Biometric report columns       | `biometricColumns`                                                     | How the attendance machine's report at this location is read.                                                                                                                                                                                                          |
| Active                         | `active`                                                               | A location is never deleted once used. It is switched off.                                                                                                                                                                                                             |

The contract is `Location` in `packages/contracts/src/locations.ts`. The rules are pure functions in `packages/core-domain/src/locations/location-rules.ts`; the API checks a save with them and the form shows the same problems.

The first read of the locations makes the first location from the shop's details when none exists and they hold a GSTIN and an address of their own: "City warehouse", holding stock, a courier pickup point, shipping online orders, in the State of the shop's GSTIN. Two API copies that start together end with one, because the short code is unique.

## Settings › Locations

**Settings › Locations** (`/setting/locations`, permission `setting.index`) lists the locations. The list's own read (`GET /admin/locations`) also opens for `accounts.index`, `payroll.index` and `cash.settings`, because the forms of the books, of payroll and of the cash boxes that name a location read it.

- **Chips** with counts: **All**, **Warehouses**, **Stores** and **Inactive**. Warehouses and Stores count active locations only.
- **Search** by name, code or city.
- **Each row**: the name (a link to the location's page) with its short code and, on the default stock location, "default for online orders"; its kinds in words ("Warehouse · Courier pickup · Ships online", "Store (and warehouse) · On the shop's Stores page", "Office (no stock)"); the city, State and PIN code; the GSTIN; **Stock value**, the stock held there at cost (only for someone who holds `stock.cost`, See stock cost); the number of people who work there; and its status. A store, or a location with an active cash box, that has no active bank account linked shows **Needs a bank account**.
- **The eye** opens the location's page. **The printer** prints the location's stock as a PDF: every item at cost for someone who holds `stock.cost`, quantities only for anyone else.
- **Add location** needs `location.edit`.

What a person sees follows their own card: the locations they work at, the ones they can only look at (each with a **Can only look** badge), and every inactive location. Stock value shows only for an active warehouse the person works at, and only to someone who holds `stock.cost`, as cost does everywhere else. Without that permission the column is not drawn and the server leaves the figure out of each row.

### A location's page

The name opens `/setting/locations/:id/page`, for every location the list shows: one the person works at, one they can only look at, or an inactive one. At a location the person can only look at, **Stock at cost** and the Stock tab's value column are empty, because cost follows where a person works. Someone without `stock.cost` sees neither: the figure and the column are not drawn, and the page's and the Stock tab's reads leave the cost out. The **Cash** tab is listed only with `cash.index` and the **P&L** tab only with `accounts.index`, the permissions their reads ask. Under the name it shows the short code, the kinds and the GSTIN, then its figures: **Stock at cost** (with `stock.cost`), **Pieces**, **Open orders** and **Today's cash sheet** ("Open since 10:05", "Closed" or "Not opened"). **People here** lists the admin users who work there with their roles. **Edit** opens the form; **Deactivate** or **Activate** switches the location off or on.

| Tab           | Shows                                                                                                                                                                          |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Stock**     | Each item held there: on hand, held (held pieces and pieces kept for orders together), free to sell and, with `stock.cost`, value. 25 to a page, with a search by item or SKU. |
| **Orders**    | The open orders that ship from it, newest first (at most 50).                                                                                                                  |
| **Transfers** | Transfers to or from it (at most 50).                                                                                                                                          |
| **Cash**      | This month's cash sheets at its boxes.                                                                                                                                         |
| **Users**     | The people who work there, with email and roles.                                                                                                                               |
| **P&L**       | Its own column of Reports › P&L by location for the financial year so far.                                                                                                     |

The page and its Stock tab open for a person who works at the location, and for anyone when the location is inactive. Anyone else gets "This location can't be found, or isn't one you work at." (`location_not_found`).

### Add or edit a location

The form (`/setting/locations/new`, `/setting/locations/:id`) has two tabs. Saving needs `location.edit`; without it every field is read-only.

**Details**

| Card                    | Fields                                                                                                                                                                                                                                                                                                                                                                     |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **What it is**          | **Name**, **Short code**, and the switches **Warehouse: holds stock**, **Store: sells at a counter**, **Office: no stock**, **Courier pickup point**, **Ships online orders**, **Show on the shop's Stores page** (offered only for a store).                                                                                                                              |
| **Address and contact** | **Address**, **PIN code**, **City**, **State**, **Phone**, **Opening hours**, **Shops and Establishments number**, then what its documents print: **Email on its documents**, **Jurisdiction**, **Signs its documents** and **Name on its documents**.                                                                                                                     |
| **Billing and books**   | **GST registration** (only registrations in the location's State are offered), **Cost centre** (the location's own name, read-only: every posting carries its location, so each location has its own profit and loss), **Counter cash box**, **Petty cash box, float**, **Cash limit**, **Who is told**, and **Bank accounts used here** for someone with `accounts.edit`. |

A new location starts in the company's home State. Bank deposits and cash moves from a location go only to a bank account ticked under **Bank accounts used here**. Save sends the location and the ticks changed there in one request (`banks` with `ticked` and `unticked`, on a new and on a changed location) and saves them in one step: when an account is refused, the location isn't saved either, and what was typed stays on the form. The ticks are greyed, with the reason as their hover name, for someone who doesn't work at the location; on a new one, only someone who works at every location can tick. An account somebody else added or took off meanwhile stays as they left it. Each account turned has its line in the edit log (`bank.account.locations`). Turning one needs `accounts.edit` and working at the location (`location_out_of_scope`), so somebody who works at some locations only adds a new one without ticking an account.

**Days and hours**

- **Open**: for each day of the week, whether the location is open and its hours from and to, picked in steps of 15 minutes. **To** offers only times after **From**. Closed days are its weekly offs for attendance.
- **Shifts here**: named shifts with start, end, the hours of a full day and the grace minutes. Each employee at the location works the first shift unless their own form picks another or gives their own times. With no shift saved, the payroll rules' store shift applies.

### What a save checks

The server normalises the kinds first (Store switches Warehouse on; Warehouse or Store switches Office off) and refuses the first problem it finds. The admin says each code below in words, in English and Bengali (`pageProblem` with `LOCATIONS_PAGES`).

| Code                             | Meaning                                                                                                                                 |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `kind_needed`                    | None of Warehouse, Store or Office is ticked.                                                                                           |
| `office_holds_no_stock`          | Office together with Warehouse or Store.                                                                                                |
| `short_code_taken`               | Another location uses the short code, or took it in the same moment.                                                                    |
| `gstin_other_state`              | The GST registration picked is in another State.                                                                                        |
| `gst_registration_unknown`       | The GST registration picked does not exist.                                                                                             |
| `stores_page_needs_store`        | Show on the shop's Stores page without Store.                                                                                           |
| `address_needed`                 | A store, or a location on the Stores page, without its address or PIN code.                                                             |
| `closes_too_early`               | A day it is open on closes no later than it opens. A row saved that way before is judged once it is changed.                            |
| `used_cannot_stop_holding_stock` | Warehouse is being switched off on a location that still holds stock. The pieces held there are read when the save would switch it off. |
| `bank_account_not_found`         | A bank account ticked on the form doesn't exist any more.                                                                               |
| `shift_in_use`                   | A named shift was removed while employees at the location still work it. The refusal carries the `shift` and the `people`.              |
| `in_use`                         | The location is being switched off while something is open or held there. The refusal carries each reason with its count (see below).   |

A save names the copy it read (`expectedUpdatedAt`) and is refused when someone else saved first. Every save keeps a version of the location (`locationVersions`), and the name, the address, the State and the registration are kept with the day they held from (`places`), so a document printed later shows those of its own day. A save that changes one of them asks which kind of change it is once papers carry it, and takes the answer as `change` ([When a detail changes](./detail-changes.md)). A move can be told ahead: the new address takes over by itself on its day.

### Switching a location off

**Deactivate**, or unticking Active on a save, is refused while any of these is above zero. The refusal lists each with its count.

| Reason            | Counted                                  |
| ----------------- | ---------------------------------------- |
| `open_cash_sheet` | Cash sheets still open at its boxes.     |
| `stock_held`      | Pieces of stock held there.              |
| `staff_there`     | Employees working there.                 |
| `open_transfers`  | Transfers to or from it still under way. |
| `open_orders`     | Orders still to ship from it.            |

A location switched off drops out of every person's reach. Its records stay readable to people who see every location.

## The default stock location and website stock

Two rules in `packages/core-domain/src/locations/stock-location.ts` decide where stock counts when nothing names a location.

- **The default stock location** (`defaultStockLocation`) is the first active warehouse that ships online orders, by the day it was made, else the first active warehouse. A stock move whose document names no location goes there, cost layers that carry no location count as its stock, and an order that waits for a manager keeps its pieces there. The list marks it "default for online orders".
- **Stock for the website** (`stockShowsOnWebsite`): a location's free stock counts on the website, and on Create order for an online order, only while the location is active, holds stock and has **Ships online orders** on. What the website may sell of an item is on hand less held pieces, less pieces kept for orders, less the free pieces at locations that stay off the website, never below zero (`websiteFreeToSell`).

Saving a location keeps both in step:

- every API copy works out the default stock location again at once, through the change topic `default-stock-location`;
- when the save changes whether the location's stock shows on the website, each item's stock kept off the website is counted again from its split by location, and the products that changed are queued for the search index and their sets refreshed.

How an order's location is chosen is in [Order routing](./order-routing.md).

## Works here and Can only look

Each location on a person's card carries one of two marks. Anything else is no access.

| Mark              | Stored as | The person may                                       |
| ----------------- | --------- | ---------------------------------------------------- |
| **Works here**    | `worksAt` | See the location's records and change them.          |
| **Can only look** | `looksAt` | See the location's records. Every change is refused. |

One more choice has three answers (`everyPlace`): only the locations chosen, **Looks at every location**, or **Works at every location**. Both "every" answers include locations added later. A person holding the Administrator role sees and acts everywhere without any mark.

`placeReach` turns the marks into a reach with two sets, `see` and `act`; `see` always holds every location of `act`. Only active locations count. A set is either "every location" or an exact list, and an empty list means nothing, never everything.

One rule judges a record against a reach, `placeVerdict(reach, locations, need)`:

| Need       | Asked by                                                 | Holds when                                               |
| ---------- | -------------------------------------------------------- | -------------------------------------------------------- |
| `see`      | A read of the record.                                    | The person may see any one of the record's locations.    |
| `act`      | A change to the record, or to one location's part of it. | The person works at one of the record's locations.       |
| `actEvery` | A change to every location's part at once.               | The person works at every one of the record's locations. |

Most records have one location. An order split between two places has two, and so does a transfer (the sender and the receiver). A record with no location, such as an order nobody has assigned, is seen by anyone with at least one location and changed only by someone who works somewhere. The verdict is `ok`, `look_only` (the record opens and the change is refused) or `none` (the record is answered as if it did not exist).

The marks are set on the **Locations** card of Add User and Edit User. Setting them is a grant: a person gives only what they hold. The card and its rules are in [Users, roles and the audit trail](./users-roles-and-audit.md#locations).

## The header pill

The pill in the admin's header shows the location the person is looking at. It lists **All my locations** first (**All locations** for someone who has every one), then the locations the person works at with their Home marked, then the ones they can only look at, each with an eye. Every other active location is listed greyed with a lock and cannot be picked. Past ten locations the menu has a search box, which looks through names and short codes; "All" stays above what it finds. The list shows about eight locations at a time and scrolls, with a line under it that says how many there are. Below desktop width the pill is a pin with the location's short code.

The pill narrows what the screens show and gives a form its starting location. It never decides what the server allows: a record is judged by its own locations. Picking a look-only location puts the eye on the pill, and its hover says nothing can be changed there.

`GET /admin/me/location` answers the pill for every signed-in admin user: `current`, `choices` (Works here), `lookOnly`, `elsewhere` (no access), `maySwitch`, `maySeeAll` and `homeLocationId`. `PUT /admin/me/location` moves it to one of the person's locations or to all (`locationId: null`); a location that is not theirs is refused with `location_switch_refused`. Only the pill's choice is written, never the person's marks.

## The place mark on every admin route

Every route of the admin API says, in a decorator on the handler or on its controller, how it stands to locations. One guard reads the marks, one resolver per record kind answers a record's locations, and `placeVerdict` decides. Whether a route looks or acts is said by its mark, never guessed from the HTTP method: a quote is sent as a `POST` and only reads.

### The five marks

The decorators are in `apps/api/src/locations/place.decorator.ts`.

| Mark                                            | Use it when                                                                                                         | The guard checks                                                                                                                                                                                           |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@AtPlace(kind, need, param?, from?)`           | The route works on one record whose id is in the path (`:id` unless named), or in a field of the query or the body. | The record's own locations against `need` (`see`, `act` or `actEvery`).                                                                                                                                    |
| `@PlaceNamed(need, from, field?, { required })` | The request names the location itself: a new record's location, a list of one location.                             | Each id in the field against `see` or `act`. With `act` the field is required unless said otherwise, and a request without it is refused with `location_needed`. The server never picks a location itself. |
| `@WithinReach(need)`                            | The handler limits a list, or a step over several records, to the person's reach.                                   | With `act`, that the person works somewhere. The handler does the limiting, with `@Reach()` or `seeList`.                                                                                                  |
| `@EveryPlaceOnly(need)`                         | The figure is the whole company's: the trial balance, a GST return, a company-wide setting of the books.            | That the person's reach is every location: said on their card, or true because they have each active location.                                                                                             |
| `@NotPlaceBound(reason)`                        | The route has nothing to do with a location.                                                                        | Nothing. The reason is at least 20 characters and says why.                                                                                                                                                |

A route may carry several marks, and every one must hold. A route cannot be marked not place-bound and place-bound together.

### Record kinds

`PLACE_KINDS` is a closed list. `PlaceResolvers` (`place-resolvers.ts`) holds one resolver for each, and it is the only code that knows which field holds a record's location. A kind added to the list without a resolver does not compile.

| Kind                                                    | The record's locations                                                                                |
| ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `order`                                                 | Every place the order goes from: its ships-from location and each line's own on a split order.        |
| `stockOutNote`                                          | The note's location. A note of another order is not found.                                            |
| `taxInvoice`, `creditNote`, `debitNote`                 | The document's location.                                                                              |
| `orderReturn`                                           | Its tax invoice's location, else its order's locations; and the location its pieces were received at. |
| `refundVoucher`, `paymentDispute`                       | The record's location.                                                                                |
| `eDocument`                                             | Its document's location; a transfer's e-document belongs to both ends; else its order's locations.    |
| `purchaseOrder`                                         | The deliver-to location.                                                                              |
| `purchaseEntry`, `purchaseReturn`, `adjustmentRequest`  | The record's location.                                                                                |
| `stockCount`                                            | Its location; a count with none counts every location and belongs to all active ones.                 |
| `transfer`                                              | The sending and the receiving location.                                                               |
| `expenseBill`, `paymentVoucher`, `selfInvoice`          | The record's location.                                                                                |
| `fixedAsset`, `govCorrection`, `employee`, `settlement` | The record's location.                                                                                |
| `cashBox`, `cashSheet`, `cashClaim`                     | The record's location.                                                                                |
| `cashMove`                                              | The location that sent the cash and the one that takes it in.                                         |
| `bankAccount`                                           | The locations it is used at; an account linked to none is the whole company's.                        |
| `voucher`                                               | Every location one of its lines is booked at.                                                         |
| `fileImport`                                            | The location of the record the file is brought in for, such as the expense bill of a list of parcels. |

### How the guard answers

`LocationReachGuard` (`location-reach.guard.ts`) runs for every admin request, after the session guard. Routes for shoppers and public routes carry no marks and pass.

| Situation                                                            | Answer                                                                                                                                          |
| -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| The record is outside the person's reach, or does not exist.         | `404` with the kind's own not-found body. Both cases get the same body, so the answer never tells whether another location holds such a record. |
| The person may look at the record and the route changes it.          | `403 location_out_of_scope`: "You do not work at this location, so you can look and cannot change anything here."                               |
| A whole-company figure, and the person does not have every location. | `403 location_out_of_scope` with `every: 1`: "This covers every location, so it opens only for people who have every location."                 |
| A write names no location.                                           | `400 location_needed`: "Choose the location this is for."                                                                                       |

The guard leaves the person's reach on the request (`principal.reach`). Handlers and services that limit a result themselves read it there:

| Helper                                   | Use                                                                                                                          |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `@Reach()`                               | The reach as a handler parameter. On a route with no place mark it is no location at all, so a forgotten mark shows nothing. |
| `seeList(principal)`                     | The locations a list shows: `null` for every location, else exactly these.                                                   |
| `actList(principal)`                     | The same for the locations the person may change something at.                                                               |
| `seesPlace(principal, id)`               | Whether the person may see one location.                                                                                     |
| `seenRows(principal, rows, locationsOf)` | The rows of a list at locations the person may see; a row with no location shows to anyone who has one.                      |
| `mustWorkAt(principal, ids)`             | Refuses a write that names, deeper than the mark can read (a line of a bill), a location the person does not work at.        |

A step that touches one location's part of a shared record checks that part itself. A stock-out note's steps check the note's own location, and a parcel takes pieces only from locations the person works at.

### The route test

`apps/api/test/place-marks.test.ts` imports every controller under `apps/api/src`, reads the same metadata the guard reads, and fails when:

- an admin route (the admin audience, or a path under `/admin`, and not public) has no mark;
- a `@NotPlaceBound` gives no reason;
- an `@AtPlace` names an unknown kind, or a path parameter the route does not have;
- a `@PlaceNamed` reads a path parameter the route does not have;
- a route is marked both not place-bound and place-bound.

It starts no server and touches no database. It runs with the API's tests, or on its own: `pnpm --filter @saha-textile/api exec vitest run test/place-marks.test.ts`. Set `PLACE_MARKS_DUMP` to a file path to write every admin route with its permissions and marks as JSON.

### Marking a route

1. Decide what the route touches.
    - One record that belongs to a location: `@AtPlace('order', 'see')` for a read, `'act'` for a change, `'actEvery'` for a change to every location's part (cancelling a whole order).
    - A new record: `@PlaceNamed('act', 'body', 'locationId')`. The form sends the location; the server refuses a request without one.
    - A list: `@WithinReach('see')`, and pass `seeList(principal)` to the query.
    - A whole-company figure: `@EveryPlaceOnly('see')`.
    - None of these: `@NotPlaceBound('…')` with the reason in a full sentence.
2. For a record kind that has no resolver, add the kind to `PLACE_KINDS` and its resolver to `PlaceResolvers`: from the id to the record's locations, and the not-found body its routes already answer.
3. When the route changes one location's part of a record with several, check that part's location in the service as well.
4. Run the route test.

```ts
@AtPlace('stockOutNote', 'act', 'noteId')
@Post(':noteId/invoice')
@RequirePermissions('order.invoice')
invoice(@Param('id') id: string, @Param('noteId') noteId: string /* … */) {}
```

## Look-only in the admin

The admin keeps one shared way to follow a person's locations, so a change the server would refuse is not offered. It holds no rule of its own: it reads the pill's answer.

- `injectLocationReach()` (`shared/util/location-reach.ts`) gives a screen `worksAt`, `looksAt`, the pill's `current` location, `startAt` (the location a new record starts at: the pill's when the person works there, else their only Works here location), `mustPick` (the person works at two or more, so a form must ask) and `lookOnly(at, need)`.
- `[appActsAt]` (`shared/directives/acts-at.directive.ts`) goes on a button, a link or the element that holds a row of them, with the record's location or locations. While the person can only look, the element is dimmed, says `aria-disabled`, shows the reason on hover ("You don't work at this location, so you can look here and can't change anything.") and a press does nothing. `actsAtNeed="actEvery"` is for a change to every location's part.
- `[appRecordAt]` on a page says the record's locations once; every `appActsAt` inside it can then be written without a value. A pop-up opens outside the page, so an action inside one names its record itself.
- `orderLocations(order)` gives an order's own locations, the same list the server judges it by.
- `placeRefusalKey(error)` gives the words for the guard's two refusals.

```html
<div [appRecordAt]="places()">
	<button
		type="button"
		appActsAt
		(click)="save()"
	>
		Save
	</button>
</div>
```

A form that makes a record at a location offers only the locations the person works at. The server still decides every change.

## API

| Method and path                      | Permission                                                            | Place mark                | Behaviour                                                                                                                                  |
| ------------------------------------ | --------------------------------------------------------------------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /admin/locations`               | `setting.index`, `accounts.index`, `payroll.index` or `cash.settings` | Not place-bound           | The locations the person may see, each with `people`, `needsBank`, `stockValuePaise` (only with `stock.cost`), `isDefault` and `lookOnly`. |
| `GET /admin/locations/:id/page`      | `setting.index`                                                       | Named, `see`              | The location's page: its figures, people, open orders and transfers. `stockValuePaise` only with `stock.cost`.                             |
| `GET /admin/locations/:id/stock`     | `setting.index`                                                       | Named, `see`              | The items held there, a page at a time (`search`, `page`, `pageSize` up to 100); each `valuePaise` only with `stock.cost`.                 |
| `POST /admin/locations`              | `location.edit`                                                       | Within reach, `see`       | Add a location, with the bank accounts ticked (`banks`).                                                                                   |
| `PUT /admin/locations/:id`           | `location.edit`                                                       | Within reach, `see`       | Save a location over the copy read, with the bank accounts turned (`banks`).                                                               |
| `POST /admin/locations/:id/active`   | `location.edit`                                                       | Not place-bound           | Switch it off or on.                                                                                                                       |
| `GET /admin/locations/users/:userId` | `setting.index`                                                       | Not place-bound           | Where an admin user works.                                                                                                                 |
| `PUT /admin/locations/users/:userId` | `location.edit`                                                       | Not place-bound (a grant) | Set where an admin user works and where they can only look; audited. It carries the copy it was filled from, and an older one is refused.  |
| `GET /admin/me/location`             | Signed in                                                             | Not place-bound           | The header pill.                                                                                                                           |
| `PUT /admin/me/location`             | Signed in                                                             | Not place-bound           | Move the pill.                                                                                                                             |

Adding and editing locations are settings of the whole company, so they stand behind the permission alone. Only the bank accounts on the form ask where the person works, which is why these two routes read the person's reach.

## Collections

`locations` (short code unique), `locationVersions` (a location as saved at a moment), `adminUserLocations` (one row per admin user: the marks, Home and the pill's choice), `locationStock` (each item's stock split by location).

## Related pages

- [Order routing](./order-routing.md): how an order gets its ships-from location.
- [Users, roles and the audit trail](./users-roles-and-audit.md): the Locations card on a person and the grant rules.
- [Security, sessions, and authorization](../backend/security-and-identity.md): where the place guard sits among the other guards.
- [Stock transfers](../accounts/transfers.md): moving stock between locations.
- [Cash](../accounts/cash.md): cash boxes, the cash limit and bank accounts by location.
