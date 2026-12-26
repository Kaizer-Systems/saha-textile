---
title: Countries we don't offer
wide: true
description: The list of countries left out of every country and phone-code list of the shop and the admin, how staff change it, what the API refuses, and what stays as it is for customers already in one.
status: implemented
audience: [beginner, frontend, backend, operator]
last_verified: '2026-12-26'
source_of_truth:
    - packages/contracts/src/countries-not-offered.ts
    - packages/core-domain/src/countries
    - packages/core-domain/src/ports/countries-not-offered.port.ts
    - packages/adapters-db-mongo/src/repositories/country-not-offered.repository.ts
    - apps/api/src/countries
    - apps/api/src/geo/geo.controller.ts
    - apps/admin/src/app/features/setting/countries-not-offered
---

# Countries we don't offer

Settings › Countries we don't offer (`/setting/countries-not-offered`) holds the countries that are left out of every country list and every phone-code list, in the shop and in the admin. It started with the 19 countries that MSG91's allowed SMS list has no row for, so that nobody picks a country no SMS can reach.

Reading the page needs **See Settings pages** (`setting.index`); changing it needs **Change Settings** (`setting.edit`). Someone who can only read sees no **Add a country**, no pencils and no bins.

## The list

| Column       | Meaning                                                                                                                                       |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Country      | Its name, in the admin's language.                                                                                                            |
| ISO code     | The two letters of ISO 3166-1. They are the row's key: a country is on the list once.                                                         |
| Calling code | From the country data. Several countries can share one (+7 is Russia and Kazakhstan); the list works by country, so the code itself can stay. |
| Note         | Why it isn't offered. Up to 200 characters, optional.                                                                                         |
| Actions      | The pencil and the bin.                                                                                                                       |

The line above the list says how many countries it holds and what uses them today: saved addresses, accounts (by the country of their mobile number) and orders (by their delivery or billing address). The figures are counted from the database each time the page opens.

## Changing the list

| Action | What happens                                                                                                                                                                                                                     |
| ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Add    | Pick a country from the shop's country data. The ISO code and calling code fill themselves. Countries already on the list are shown but can't be picked.                                                                         |
| Edit   | Changes the note, or the country: the old one is offered again and the new one is not, in one save. The dialog says what uses the country today.                                                                                 |
| Remove | Asks first, then offers the country again everywhere. The row stays in the database with who removed it and when, so release step `0109-countries-not-offered` never brings it back. Adding the country again uses the same row. |

India can't be listed, and neither can any country the shop itself is in: its locations, GST registrations and own address are all in the shop's home country, and the save is refused with that reason. The home country comes from the shipping settings (`homeCountryOf`), never from the code.

Each change is written to the Audit trail in the same transaction: `country.not_offered.add`, `country.not_offered.change` and `country.not_offered.remove`, with the country's name of that day.

The name and calling code are copies from the shop's country data. The timed job `countries-not-offered-names` compares them every six hours and writes what the data now says differently, so a republished country name shows here without anybody typing it.

## One list for every dropdown

`GET /geo/countries` answers:

- `countries`: the shop's country data without the countries on this page, each with the phone code its dropdown line shows (`1268` for Antigua and Barbuda, `91` for India);
- `notOffered`: the countries on this page, so that a form can still show a saved one;
- `version`: a hash of the two lists. The browser asks again on each page load and gets a 304 while nothing changed, so a change shows on the next page load.

The shop and the admin both read it through their `GeoGateway` and build their choices with `@saha-textile/core-domain/countries`:

| Helper                              | What it gives                                                                                                                           |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `countriesFor(lists, saved)`        | The offered countries, plus any country the record already has, each once and by name.                                                  |
| `phoneCodesFor(lists, saved)`       | One line for each offered country's phone code, plus the line of a saved number's code.                                                 |
| `everyCountry(lists)`               | Every country, listed or not: the sign-in and forgot-password pages, and the picker on this settings page.                              |
| `splitPhone(phone, lists)`          | A stored number as its code and digits, so a form opens on the right line.                                                              |
| `phoneNumberFrom(typed, normalise)` | A phone typed as one text as its code and digits, or null when it can't be read; the counter uses it, with the forms' `normalisePhone`. |

A picker that opens before the answer arrives, or without one, still holds the line of the value it already has. The answer fills in the rest when it comes.

## What the API refuses

The dropdowns are a convenience; the API checks every write. A listed country, or a phone number of one, is refused with the code `country_not_offered` and the words "We don't offer San Marino." on the box that names it.

| Write                                                                  | Checked                                                                   |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Sign-up: the mobile number typed, changed, or asking for its code      | The number's country, before any code is sent                             |
| Profile: a new mobile number                                           | The number's country                                                      |
| Add customer, and a customer's new mobile number                       | The number's country, unless the customer's saved number is there already |
| Saved addresses of customers and businesses, in the shop and the admin | The country and both numbers, also when an address saved there is edited  |
| Shop checkout, and an order made in the admin                          | Every address, a saved one included                                       |
| An order's invoice address, changed on the order                       | The country and both numbers, unless the order's address has them already |
| Gift card recipient                                                    | The number's country                                                      |
| A supplier's or a business's country abroad                            | The country, unless it is saved already                                   |

The phone of a counter bill's buyer isn't checked against the list; see [Counter sales](/accounts/counter).

A number is matched by its own digits where countries share a code: a +7 number that starts with 6 or 7 is Kazakhstan's, any other is Russia's. A number whose country can't be told is refused only when every country of its code is on the list.

## Customers already in a listed country

Listing a country changes no saved record.

- A saved address, account, supplier or order there opens as before and shows its country.
- An account, supplier or business there still saves its other fields. To save an edited address, or to make it the default, an offered country and phone code are picked; until then it stays as it is.
- Its orders still get their invoice, refund and emails.
- The customer still signs in and resets a password: both pages list every phone code, because a code left out there would lock that customer out.
- An SMS to a number there is not sent. The message log says "country not offered", and the email of the same message still goes. See [Notifications](../backend/notifications.md).
- A new order needs a delivery and billing address in a country the shop offers.

## Any number of copies

`CountryOffer` (`apps/api/src/countries/country-offer.ts`) keeps the listed countries in memory for the API's checks and every SMS. A change raises the change record `countries-not-offered` and every API copy reads the list again; the worker, which follows no change records, reads it again within 30 seconds. See [Any number of copies](../maintenance/any-number-of-copies.md).
