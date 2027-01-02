---
title: Stores
wide: true
description: The shop's physical stores as shoppers see them on Contact Us, with the Stores list and form, what a store needs before it is shown, its opening hours and photos, the routes and the public read.
status: implemented
audience: [beginner, frontend, backend, operator]
last_verified: '2027-01-02'
search_keywords: stores store location contact us address landmark pincode google maps link phone opening hours photos active drag reorder
source_of_truth:
    - apps/admin/src/app/features/setting/stores
    - apps/api/src/stores
    - packages/contracts/src/store-location.ts
    - packages/core-domain/src/stores/store-location-rules.ts
    - packages/adapters-db-mongo/src/models/store-location.model.ts
    - apps/storefront/src/app/data-access/queries/store-location.queries.ts
---

# Stores

**Settings › Stores** (`/setting/stores`) holds the shop's physical stores as shoppers see them: one card each on the shop's Contact Us page, with the address, a map link, the phone number, the opening hours and photos. This page is for staff who keep those cards and for developers who work on the screen or its API.

A store here is public content only. The places where stock is kept, orders are packed and books are written are **Settings › Locations**, a separate list with its own rules. Adding a store does not create a location, and a location does not appear on Contact Us.

Reading needs `setting.index` (See Settings pages). Adding, editing, reordering, switching and deleting need `setting.edit` (Change Settings).

## The list

| Column        | Shows                                                                                                                        |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| **Order**     | A drag handle, and up and down arrows for phones and the keyboard. Each move saves at once and sets the order on Contact Us. |
| **Photo**     | The cover photo.                                                                                                             |
| **Name**      | The English name.                                                                                                            |
| **Pincode**   | The six-digit PIN code.                                                                                                      |
| **Phone**     | As a card shows it (`+91 98366 63137`), or a dash while none is known.                                                       |
| **Languages** | **Complete**, or how many things are still to fill before the store can be shown.                                            |
| **Active**    | The switch that shows the store on Contact Us.                                                                               |
| **Actions**   | Edit and Delete.                                                                                                             |

Switching **Active** on runs the checks under [What a store needs to be shown](#what-a-store-needs-to-be-shown). When something is missing the switch stays off and a notice lists what is still needed. Opened from Settings › Languages for one language, the list shows only the stores that still lack text in that language.

## The form

**Add Store** opens `/setting/stores/create`; Edit opens `/setting/stores/edit/:id`. The Language switch at the top changes the language of the name, the address and the landmark, with the English text shown as a guide.

| Field                | Rule                                                                                                                                                                                                                                                                      |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Name**             | Required in English. Per language, up to 80 characters.                                                                                                                                                                                                                   |
| **Address**          | Required in English. Per language, up to 300 characters.                                                                                                                                                                                                                  |
| **Landmark**         | Optional. Per language, up to 120 characters. Once English has one, every language needs one before the store is shown.                                                                                                                                                   |
| **Pincode**          | Six digits. Bengali digits are turned into English digits.                                                                                                                                                                                                                |
| **Google Maps link** | Required. Only a Google Maps address is accepted: the share link (`maps.app.goo.gl`), `goo.gl/maps`, `maps.google.com` or a `google.com/maps` address, always `https`.                                                                                                    |
| **Phone**            | Optional to save. A ten-digit Indian number gains `+91`; a leading `0` or `91` is folded in; spaces, dashes and brackets are dropped. Stored in international form.                                                                                                       |
| **Opening hours**    | Seven rows, Monday to Sunday. An open day needs an opening and a closing time on the 24-hour clock, and the closing time must be later. Hours that run past midnight are not supported. **Copy Monday to every day** fills the week.                                      |
| **Photos**           | Up to 8, chosen from the Media Library. The first is the cover. Each keeps the version chosen for it. A saved photo that can't be shown keeps its place with a placeholder tile; one that was deleted from the library has to be taken off before the store can be saved. |
| **Active**           | Shows the store on Contact Us.                                                                                                                                                                                                                                            |

Under the hours the form shows the line a shopper will read, after **Shown as:**. Neighbouring days with the same hours join into a range and closed days are named: "Mon–Sat 10:00–20:30, Sun closed". One pattern for the whole week reads "Every day 10:00–21:00". The line is written in the shopper's language, with weekday names in Bengali on Bengali pages.

A new store goes last in the order.

## What a store needs to be shown

A store is shown only while it is active, and it can be made active only with all of these:

| Needed                           | In             |
| -------------------------------- | -------------- |
| A name                           | Every language |
| An address                       | Every language |
| A landmark, once English has one | Every language |
| A phone number                   |                |
| At least one open day            |                |

"Every language" means every language the shop shows; see [Language settings](./languages.md). A save that asks for Active while something is missing still stores everything else and leaves the store off, and answers with the gaps. So a store whose phone or hours are not known can be entered and wait.

## On the shop

The Contact Us page lists the active stores in the order set in the list. Each card shows the name, the address and landmark in the page's language (English when a language has none), the PIN code, the phone as a link to call, the hours line, a link to Google Maps, and the photos that have finished processing. The page reads `GET /catalog/store-locations?locale=`, which never returns a store that is switched off.

## API

| Method   | Path                                | Permission      | What it does                                                                                   |
| -------- | ----------------------------------- | --------------- | ---------------------------------------------------------------------------------------------- |
| `GET`    | `/admin/store-locations`            | `setting.index` | Every store in display order, active or not, with its gaps                                     |
| `GET`    | `/admin/store-locations/:id`        | `setting.index` | One store with every language                                                                  |
| `POST`   | `/admin/store-locations`            | `setting.edit`  | Adds a store, last in the order                                                                |
| `POST`   | `/admin/store-locations/:id`        | `setting.edit`  | Saves the form                                                                                 |
| `POST`   | `/admin/store-locations/order`      | `setting.edit`  | Saves the order: every store id, in order, with the order they stood in before (`expectedIds`) |
| `POST`   | `/admin/store-locations/:id/active` | `setting.edit`  | The list's switch                                                                              |
| `DELETE` | `/admin/store-locations/:id`        | `setting.edit`  | Deletes the store; its photos stay in the Media Library                                        |
| `GET`    | `/catalog/store-locations`          | Public          | The active stores for one language                                                             |

A save and the switch both answer `id`, `active` and `gaps`. The save of a stored one names the copy its form was filled from (`expectedUpdatedAt`). The shapes are `StoreLocation`, `StoreLocationWrite`, `StoreLocationUpdate`, `StoreLocationSaveResult` and `PublicStoreLocation` in `packages/contracts/src/store-location.ts`.

| Refusal                        | Cause                                                                                                |
| ------------------------------ | ---------------------------------------------------------------------------------------------------- |
| `400 english_name_needed`      | An empty English name                                                                                |
| `400 english_address_needed`   | An empty English address                                                                             |
| `400 picked_picture_not_found` | A photo that was deleted or is not an image                                                          |
| `400`, in general              | The same store twice in a new order; the page never sends it                                         |
| `400 store_list_changed`       | An id that is not a store any more                                                                   |
| `404 store_not_found`          | An id that does not exist                                                                            |
| `409 stale_revision`           | Somebody else saved the store since its form was filled, or moved the stores since the list was read |

Stores the order request leaves out keep their relative order after the ones it names. A store's place is read in the step that saves it: two stores added at the same moment get a place each, and a store saved while the list is put in another order keeps its new place. Every change writes an audit line: `store_location.create`, `store_location.update`, `store_location.activate`, `store_location.deactivate`, `store_location.reorder` or `store_location.delete`.

Stores live in the `storeLocations` collection. Their photos are made in the `store_photo` sizes by the image worker.

## Limitations

- A store has an optional map position (`geo`, latitude and longitude) for the page's structured data. The form has no field for it. A save that does not name the position keeps the stored one; a save that sends `geo: null` clears it.
