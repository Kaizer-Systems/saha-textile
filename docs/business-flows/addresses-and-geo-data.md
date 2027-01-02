---
title: Addresses and country data
description: How saved addresses are checked with each country's State list, phone code and postal code, where the country data comes from, and how it is refreshed.
status: scaffolded
audience: [beginner, backend, frontend, operator]
last_verified: '2026-12-31'
source_of_truth:
    - packages/contracts/src/address-book.ts
    - packages/core-domain/src/orders/address-rules.ts
    - packages/core-domain/src/catalog/title-case.ts
    - packages/core-domain/src/countries
    - apps/api/src/addresses/address-book.controller.ts
    - apps/api/src/addresses/address-book.service.ts
    - apps/api/src/storefront/storefront-addresses.controller.ts
    - apps/api/src/admin/admin-customers.controller.ts
    - packages/adapters-db-mongo/src/mappers.ts
    - packages/adapters-db-mongo/src/repositories/customer.repository.ts
    - apps/api/src/geo/geo.controller.ts
    - apps/api/src/countries/country-list.service.ts
    - packages/adapters-geo/src/geo-data.adapter.ts
    - scripts/geo/build.mjs
    - scripts/geo/pin-state.mjs
    - scripts/geo/pin-state-fixes.json
    - scripts/geo/upload.mjs
    - apps/api/src/geo/geo.module.ts
    - .github/workflows/geo-refresh.yml
---

# Addresses and country data

Every address form (the shop account, the admin customer page and both checkouts) checks an address against its country: the chosen country limits the State list and sets the phone code, which can still be changed for the phone only. A mobile number is required, 10 digits in India and the country's own lengths abroad. In India the PIN code fills the city and State and the State must match it when the PIN directory is loaded. Names and address lines start each word with a capital when the field is left (see [Capitals in names and addresses](#capitals-in-names-and-addresses)).

## The one country list

Every country and phone-code dropdown of the shop and the admin reads `GET /geo/countries`: the shop's country data minus the countries on Settings › Countries we don't offer, with the list's version. [Countries we don't offer](../admin/countries-not-offered.md) has the rules and what the API refuses.

| Where                                                                                                                            | What it lists                                                    |
| -------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Shop: sign-up, profile, address popup, checkout address, gift card recipient                                                     | The offered countries, or one line for each of their phone codes |
| Shop: sign-in and forgot password                                                                                                | Every phone code, so that no customer is locked out              |
| Admin: customer form, Add customer and Add address in an order, postal address form, supplier's country, shipping rule countries | The offered countries, or one line for each of their phone codes |

A form that opens a saved record shows the record's own country and code, offered or not. A dropdown that has no answer yet shows the line of the value it holds and fills in when the answer comes.

## Capitals in names and addresses

When a person leaves a field, the form fixes the capitals of what was typed. Nothing else is rewritten: no full stop is added and no word is changed.

| Field                                                      | Rule                                                                                                               | Typed                                              | Kept                                               |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------- | -------------------------------------------------- |
| A person's or a business's name                            | Each word starts with a capital; the rest of the word stays as typed (`titleCaseWords`).                           | `moulik patra`, `ronald mcDonald`                  | `Moulik Patra`, `Ronald McDonald`                  |
| An address line: building and street, area, landmark, city | The same, except the linking words, which are written small anywhere in the line, even first (`addressCaseWords`). | `near city centre mall`, `Next To The post office` | `near City Centre Mall`, `next to the Post Office` |
| Email, PIN code, GSTIN, phone                              | None.                                                                                                              | `asha.roy@x.test`                                  | `asha.roy@x.test`                                  |

The linking words are near, opposite, opp, beside, behind, next to, in front of, of, the, and, at, by, on, in, to, from, via, after and before (`ADDRESS_LINKING_WORDS`); "next to" and "in front of" count only with spaces between their words. A word typed all in capitals (SBI, ATM, GPO), a number and Bengali or any other script stay as typed. The rule cannot tell a short form typed in small letters from an ordinary word, so `opp sbi atm` becomes `opp Sbi Atm`; typed as `opp SBI ATM`, it stays.

On a phone, name and address-line fields also ask the keyboard to start each word with a capital (`autocapitalize="words"`); the address mode then puts the linking words back in small letters when the field is left.

Both rules live in `packages/core-domain/src/catalog/title-case.ts`, a browser-safe module the shop and the admin import from `@saha-textile/core-domain/title-case`. The admin's `appTitleCase` directive (`appTitleCase="address"` for an address line) and the shop's copy of it run them on leaving a field; the shop's address form and checkout call them from their own blur handlers.

## Saved addresses

`AddressBookService` (`apps/api/src/addresses`) holds the checks. Every write runs the same rules, and a failed check answers 400 with one issue per field (`path` is the field, under the address's place in the list where several are sent, as in `addresses.1.postalCode`; `code` is the problem, for example `pin_state_mismatch` or `mobile_india_ten_digits`; the full list is `AddressProblem` in `packages/contracts/src/address-book.ts`). The admin has a sentence for each of them in both languages (`apps/admin/src/app/shared/util/address-refusal.ts`): under the box in the address form, and with the box's name where the form isn't on the page. The State's name and GST code come from the country data, never from the form.

| Route                                                      | Who                                                | What                                                                                    |
| ---------------------------------------------------------- | -------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `POST /storefront/account/address-book`                    | The signed-in customer                             | Saves a named address (`label`, `isDefault`).                                           |
| `PUT /storefront/account/address-book/:addressId`          | The signed-in customer                             | Replaces every field of one saved address, checked again.                               |
| `GET`, `DELETE /storefront/account/addresses[/:addressId]` | The signed-in customer                             | Lists and removes saved addresses.                                                      |
| `POST /storefront/account/addresses`                       | The signed-in customer                             | Saves a named address, with the same checks.                                            |
| `PATCH /storefront/account/addresses/:addressId`           | The signed-in customer                             | Changes some fields; the whole address is checked again.                                |
| `POST /admin/customers`                                    | Staff with `customer.create` and `customer.update` | Adds a customer with the addresses typed (`addresses`): all of it is saved, or nothing. |
| `POST /admin/customers/:customerId/address-book`           | Staff with `customer.update`                       | Adds an address to a customer, with the same checks.                                    |
| `PUT /admin/customers/:customerId/address-book/:addressId` | Staff with `customer.update`                       | Replaces one, unless that customer was saved since.                                     |
| `POST /admin/customers/:customerId/addresses`              | Staff with `customer.update`                       | Adds an address to a customer, with the same checks.                                    |
| `PATCH /admin/customers/:customerId/addresses/:addressId`  | Staff with `customer.update`                       | Changes some fields; the whole address is checked again.                                |
| `DELETE /admin/customers/:customerId/addresses/:addressId` | Staff with `customer.update`                       | Removes one of a customer's addresses.                                                  |

There is no customer id in the shop routes: the session names the account, so a caller cannot reach another customer's addresses.

A `PATCH` (`SavedAddressPatch`) carries only the fields it changes, for example `{ "isDefault": true }` from the admin's **Default** button. The API lays them over the saved address and checks the whole result as `SavedAddressWrite`, then writes it as `PUT` does. A saved address with no country code, mobile or name is refused with the fields it lacks, and is corrected through the address form. Checkout checks a saved address again when it is used and refuses one the checks would not accept (`saved_address_incomplete`).

A refusal names what is wrong by its code: the mobile number (`mobile_india_ten_digits`, `mobile_invalid`), the second number (`alt_mobile_invalid`), the PIN or postal code (`postal_code_required`, `postal_code_shape`, `pin_unknown`, `pin_state_mismatch`), the State (`state_required`, `state_not_in_country`) or the country (`unknown_country`). The shop's address pop-up and checkout, the admin's customer, business and order pages all say it in the same sentence of their app, in the reader's language, on the line that showed their general message before; the first problem is said.

An address in a [country we don't offer](../admin/countries-not-offered.md), or with a phone number of one, is refused with `country_not_offered` on every write, also when it was saved there earlier: `PATCH` and `PUT` need an offered country. The saved row stays as it is until then. Only an order placed before its country was listed keeps it, when staff correct its invoice address.

An address typed for an order with **Save to my addresses** ticked (in the admin, **Save to the customer's addresses**) is saved in the order's own step (`AddressBookService.keepFromOrder`), so both are there or neither, and a second press adds neither. The order's check is the only one, and the address book never stops an order: an address the customer has already, under any name, is left out, and so is one of a customer deleted at that moment. When staff place the order, the edit log says who added the address.

A part an address doesn't have (a second line, a landmark, a State's name) is left out of the stored row, never kept as null, and `savedAddressOf` (`packages/adapters-db-mongo/src/mappers.ts`) leaves such a null out when it reads one. Only `altMobile` is stored as null: no second number.

## Where the data comes from

The data is stored in each environment's Spaces bucket and served by the API's `/geo` routes. A form never downloads it all: it asks for the country list once per page load (a 304 while nothing changed), then only the chosen country's States (`/geo/countries/IN`, a few kilobytes), then one PIN at a time (`/geo/pin/700029`, which answers the PIN's city, district and State with its GST code).

The API keeps the data as small files, one per question:

- `countries.json`: every country with its phone code and address labels (about 60 KB); the API leaves out the countries we don't offer when it answers;
- `subdivisions/<country code>.json`: one country's States or regions (India's is about 2.5 KB);
- `pins/<first 3 digits>.json`: one slice of the PIN directory (about 4 KB, at most 17 KB).

Each file is stored once under its own content hash, `geo/<sha256>.json`, and is private: only the API reads it, with its bucket key. The index that names every file's hash is in the bucket too, as `geo/manifest.json`; every index ever published stays under `geo/manifests/<version>.json`. The API reads the index on first use and again in the background every six hours, keeping the one it has if a re-read fails; it reads a file the first time it is asked for, checks it against the index's hash, and keeps it in memory. A file that can't be read or doesn't match is refused, and the next request tries again. At start-up the API reads the country list once and logs a warning when this environment's bucket doesn't have it. `GEO_DATA_DIR` reads a local folder (with its own `manifest.json`) instead of Spaces.

| Data                                          | Source                                                                                                                                                           | Licence                              |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| Phone calling codes and mobile number lengths | [libphonenumber-js](https://gitlab.com/catamphetamine/libphonenumber-js) (pinned version in `packages/adapters-geo/package.json`)                                | MIT                                  |
| States, provinces, regions and UK counties    | [countries-states-cities-database](https://github.com/dr5hn/countries-states-cities-database) by Darshan Gada (dr5hn), pinned release in `scripts/geo/build.mjs` | Open Database Licence (ODbL)         |
| India's GST State codes                       | The GST State list in `packages/contracts/src/gst.ts`                                                                                                            | Ours                                 |
| PIN code to city, district and State          | India Post's All India Pincode Directory on [data.gov.in](https://data.gov.in)                                                                                   | Government Open Data Licence – India |

Credit: country subdivision data © dr5hn and contributors, available under the Open Database Licence. PIN code data: India Post, published on the Open Government Data Platform India under the Government Open Data Licence – India.

## Refreshing the data

`node scripts/geo/build.mjs` rebuilds the files and their index from the pinned sources into a local working folder (`.geo-data/`, not committed), comparing them with the index published last (`node --env-file=<environment file> scripts/geo/upload.mjs --pull-previous` saves it locally). `node --env-file=<environment file> scripts/geo/upload.mjs` then publishes to that environment's bucket: it uploads the files the bucket lacks, runs the safety checks, and only then makes the new index current. `--check` reports whether the bucket has every file its index names; `--rollback <version>` makes an earlier index current again. Each environment has its own bucket and key, so publish once per environment.

The PIN directory (about 19,600 PIN codes, in about 400 slices) keeps, for each PIN, the district (which is also what fills the city box), and the State with its GST code. India Post lists one row per post office, so for a PIN served by several post offices `scripts/geo/pin-state.mjs` takes the State most of its offices name (a tie goes to the State most PINs with the same first three digits have), and the district of the first office of that State that names one. A PIN whose State no other PIN of its slice has takes the slice's State when one of its own offices names it; otherwise it keeps its own and the build lists it to be checked by hand. A PIN the directory gets wrong is set in `scripts/geo/pin-state-fixes.json`, each with its reason, and that file has the last word. The few rows India Post leaves without a district or State keep those empty, and such a PIN is still known. The PIN step runs only when `DATA_GOV_IN_API_KEY` is set. It reads one page every 1.5 seconds and waits and retries a few times when data.gov.in answers that it is busy; a refusal stops the run with data.gov.in's own words, never the key. Without the key the PIN files already named in the manifest are kept; with no PIN data at all, the lookup answers "not loaded" and address checks skip the PIN checks.

A GitHub Actions job (`.github/workflows/geo-refresh.yml`) runs the same scripts on the 2nd of each month on GitHub's machines. When the data changed, it publishes it to every environment whose Spaces keys GitHub holds and lists any it skipped; with no change it ends quietly. There is no pull request, code change or release: the API picks up the new index within six hours. The safety checks refuse to publish when the countries drop below 200 or by more than 5%, when India has fewer than 30 States and Union Territories or one without its GST code, or when the PIN codes drop by more than 10%.

## Map files for the order globe

The order globe in Insights draws from map files of its own, built from free public data by `scripts/geo/build-order-atlas.mjs` (mapshaper, pinned in the root `package.json`):

- **Outlines**: Natural Earth 1:10m countries in India's point of view and 1:10m States and provinces (public domain), from the `natural-earth-vector` repository at a pinned tag, each checked against its SHA-256. India is drawn to its official outline: its 36 States and Union Territories come from Natural Earth, and what of the India-view outline they leave uncovered is added to them (the area west of the line of control to Jammu and Kashmir; Gilgit-Baltistan and Aksai Chin to Ladakh). China's and Pakistan's provinces are trimmed to that outline. Countries with more than 60 divisions use their larger regions (the UK's, France's).
- **Places**: GeoNames' towns of 15,000 people or more and its postal-code positions (CC BY 4.0, credited under the globe), and India Post's PIN directory on data.gov.in (Government Open Data Licence), read with `DATA_GOV_IN_API_KEY`: a PIN's position is the middle of its post offices' recorded positions, else GeoNames'. Each place is matched to the State on the map it lies in.
- **Output** in `.geo-atlas/out/` (not committed): `continents.topo.json`, `countries.topo.json`, `admin1/<ADM0_A3>.topo.json` (each shape with `lx`/`ly`, a point well inside it for its number), `postal-places.ndjson.gz` and `manifest.json` (a version made from every file's hash).

`node --env-file=apps/api/.env scripts/geo/upload-order-atlas.mjs` stores a build in that environment's bucket under `maps/order-atlas/<version>/`, gzip-compressed with `Content-Encoding: gzip`: the map files public (the admin reads them from the CDN), the places file private. Then `maps/order-atlas/manifest.json` names the new version; `--check` confirms every file is there. `pnpm --filter @saha-textile/api postal-places:load` loads the places file into `postalPlaces` on a developer's machine, one country at a time (`--countries IN,GB` for some, `--file` for another copy); then rebuild the daily summaries once (Settings › Insights) so orders already summarised are placed too. On a server, the deploy's release steps load it from the environment's own bucket once per map version (see [Release steps](../deployment/release-steps.md#postal-places)); the admin there reads the map files from that bucket's CDN. The world files are about 0.35 MB before compression and a country's States a few kilobytes to 90 kB. Run the build again once a year.
