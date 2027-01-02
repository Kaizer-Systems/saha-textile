---
title: GST returns
description: How each GSTIN's returns are prepared from the books, approved, filed and locked, for monthly, quarterly (QRMP), composition and input service distributor registrations.
status: implemented
audience: [backend, frontend, operator]
last_verified: '2026-12-31'
search_keywords: gst returns gstr-1 gstr-3b gstr-2b gstr-9 iff pmt-06 qrmp quarterly composition cmp-08 gstr-4 bill of supply isd input service distributor gstr-6 gstr-6a due dates set-off challan cash ledger lock arn rule 37 rule 37a tds table 4b 4d reclaim amendment b2ba cdnra ims give back opening credit first gstr-3b table 5 exempt nil non-gst negative liability branch invoice location gstin
source_of_truth:
    - packages/contracts/src/gst-returns.ts
    - packages/core-domain/src/gst
    - apps/api/src/gst
    - apps/admin/src/app/features/accounts/gst
---

# GST returns

Every return belongs to one GSTIN and one period. It is worked out from the books, prepared by the accountant,
marked checked (`accounts.post`), approved by someone who holds `gst_return.approve` as well as `accounts.post` (`gst_return_approver_only` otherwise), filed on the GST portal, and then
entered here with its ARN (`accounts.lock`). Entering the ARN locks the period's books for that GSTIN in the parts the return covers.
The software makes the portal's JSON file; filing itself happens on the portal.

## Which GSTIN a location belongs to

One registration covers every place of business in its State. A location linked to a registration (Settings ›
Locations) is that registration's. A location with no link falls under the home registration when it is in that
registration's State, and under none otherwise. The home registration is the principal place of business: the
registration whose GSTIN is on Settings › Shop details, the one invoices and printed documents name for a
location with no registration of its own. The rule is `registrationOfLocation` in `location-gstin.ts`; in the API,
`GstLocations` holds it: `under(registrationId)` gives a GSTIN's locations to every return, and
`registrationOf(locationId)` is the one resolver for which registration a location's business falls under. A store
never linked to the West Bengal GSTIN still has its stock losses taken back in that GSTIN's GSTR-3B and its bills
matched in its GSTR-2B. A purchase entry counts at the GSTIN of the location it was received at; an entry with no
"Received at" location counts at the default stock location. Sales (tax invoices, counter sales) and purchases (the
GSTIN that receives a purchase entry) take their registration from the same resolver, `GstLocations.registrationOf`.
The one exception is a location in another State with no registration of its own, which that rule places under none:
its documents are issued and numbered under the home registration (`GstLocations.registrationIdAt`), and nothing is
refused.

## Which returns a GSTIN files

What a GSTIN files follows its registration terms on Settings › Registrations, which are dated: a change applies from
its date and earlier periods keep theirs. That date can't lie in a month a return is already filed for, and no return is
marked filed for a time before the GSTIN was registered (`gst_period_before_registration`). `returnsFor(kind, scheme)` in `gst-schemes.ts` gives the list.

| Kind and scheme           | Each month                                                  | Each quarter    | Each year            |
| ------------------------- | ----------------------------------------------------------- | --------------- | -------------------- |
| Regular, monthly          | GSTR-1, GSTR-3B                                             | —               | GSTR-9 (by turnover) |
| Regular, quarterly (QRMP) | IFF (optional) and PMT-06 in the quarter's first two months | GSTR-1, GSTR-3B | GSTR-9               |
| Composition               | —                                                           | CMP-08          | GSTR-4               |
| Input service distributor | GSTR-6                                                      | —               | —                    |

The registration's form shows what last year's turnover sets: e-invoices, GSTR-9 and GSTR-9C, whether quarterly returns
and composition are allowed, and the HSN digits. `GET /admin/company/registration-checks?turnover=&state=&day=` works each
out with the limits set (`RS-LIMITS`) the company has installed, as in force on the terms' first day, and answers the
limit it used; a State with a lower composition limit has that one. The form names the set's version and the day, and
says when that version lacks some of the limits: those are read from the newest version the app came with. Save asks
again for the figures as they stand, so the terms keep what the installed limits give, and the API refuses quarterly
returns or composition above their limits.

Due dates come from the installed due-date rule set `RS-DUE` (version 2 adds IFF on the 13th, PMT-06 on the 25th,
CMP-08 on the 18th, GSTR-6 on the 13th and GSTR-4 on 30 April; in version 3 GSTR-4 is due on 30 June from the year
2024-25). A State-specific rule beats the general one, and a one-off extension for a period beats both. The calendar
(Accounts › GST › Returns) lists each period's returns, their due dates and where each stands. An ARN's shape is checked
where it is typed. A filed return kept with one the portal never gives (an import, a change by hand) is read like the
others and still shuts its months; the page names it above the list (`wrongArns`), to be taken back on Accounts ›
Periods and locks and marked filed again with the right ARN.

A quarterly return is keyed by the quarter's last month (`2026-09` is July–September); GSTR-4 by March.

## Monthly filers

**GSTR-1** is worked out from the GSTIN's tax invoices, credit notes and debit notes of the month (B2B, B2CL, exports,
B2CS, notes, HSN summary, documents issued). Exports carrying IGST are reported with payment (`WPAY`, notes
`EXPWP`); exports under a LUT without IGST as `WOPAY`. An export invoice made while export is on carries its port
code, shipping bill number and date in table 6A (`sbpcode`, `sbnum`, `sbdt`), read from the parcel it went with; an
export without them is reported without them. A credit note cancelled outright is left out of every table but table
13, where it counts as cancelled. A [commercial credit note](./returns-and-credit-notes.md#a-credit-note-after-the-gst-deadline),
issued after the last day it could lower GST, is in none of them, and neither is the debit note undoing one.

**Table 13 (documents issued)** is read from the register of issued numbers (`issuedNumbers`), not from each
document's own collection. For the GSTIN and the period it lists, per row of the table and per series and year, the
first and last number, how many were issued, how many of those papers were cancelled since, and the net. A number
that was refused or never issued has no line in the register, so it is never counted; a cancelled paper keeps its line
and counts as cancelled. A paper of last year dated in this period is a series of its own, and a series that carried
on from another system (an opening number) starts at the first number issued here. A paper invoice book is a series of
its own too (`IssuedPaper.book`), with a line for each book. A paper entered after its own month's GSTR-1 was closed is
listed by the return that reports it ([A sale entered late](#a-sale-entered-late)).

A number staff typed (the invoice or credit note of a fixed asset's sale) belongs to no series counted here, so it stands
on a line of its own, from and to the same number. When the app numbers such a paper, the register holds it under the
asset (`holder.kind: fixedAsset`) and table 13 reads it there like any other.

Which paper is listed in which row is rule data, the rule set `RS-GSTR1-DOCS` (key `gstr1_documents_issued`, the
paper's document type in `code`, the row in `tableRow`), read by the paper's own date:

| Row | Nature of document                                     | Our paper (series)                                                                  |
| --- | ------------------------------------------------------ | ----------------------------------------------------------------------------------- |
| 1   | Invoices for outward supply                            | Tax invoice, bill of supply, invoice for stock sent to another GSTIN of ours (`TI`) |
| 2   | Invoices for inward supply from an unregistered person | Self-invoice (`SI`)                                                                 |
| 3   | Revised invoices                                       | none issued                                                                         |
| 4   | Debit notes                                            | Debit note, supplementary invoice (`DN`)                                            |
| 5   | Credit notes                                           | Credit note (`CN`)                                                                  |
| 6   | Receipt vouchers                                       | Receipt voucher for an advance (`RC`)                                               |
| 7   | Payment vouchers                                       | Payment voucher under reverse charge (`PV`)                                         |
| 8   | Refund vouchers                                        | Refund voucher (`RF`)                                                               |
| 12  | Delivery challans, other than by way of supply         | Delivery challan of a parcel, a stock transfer or a purchase return (`DC`)          |

Money receipts (`MR`), supplier payments (`SP`), purchase return notes (`PR`) and commercial credit and debit notes
(`CC`, `CD`) are not GST papers and have no row.
A change of row is a new entry in the rule set. A voucher whose number sits in the register under the company, with
no registration, is listed under the registration kept on its own record, else under the home registration.

### Fixed assets sold with GST

A fixed asset sold with GST is a supply like any other (core `assetSupplies`, read by `AssetSales`). Its invoice goes to
4A for a buyer with a GSTIN, else to 5 or 7 by the B2CL limit in force on the invoice's day and the place of supply, and
to the HSN summary as one piece. GSTR-3B 3.1(a), the set-off, the quarter's returns and GSTR-9 read GSTR-1's figures, so
they follow. The amounts are the ones the sale was posted with; none is worked out again.

- The month is the one the books carry the sale in, so the return and the output tax ledgers always agree. The invoice
  keeps its own date in the file.
- More GST payable on the sale than its invoice charged (`extraGst`) joins table 7 and the HSN summary as tax with no
  value.
- A sale undone in its own month leaves every table but 13, where its number counts as cancelled. One taken back with a
  credit note stays, and the note lowers the return of the note's month: 9B for a registered buyer or a table 5 sale, else
  inside table 7.
- These hold the approval, on the row of their table: `asset_number_missing`, `asset_number_shape`,
  `asset_number_repeated`, and `asset_extra_tax_head` (more IGST on a sale inside the State, which table 7 has no line
  for). The asset's page refuses them when typed; the return checks again for sales entered before that check.

The LUT for exports is kept on the GST registration (Settings › GST registrations: ARN and valid till, furnished once a
financial year, so it is valid till the last day of this GST year or the next). The fields show only while export is on; a save that leaves them out keeps the LUT the registration
has. Of two people who open one registration, the second to save is refused and keeps what was typed.

**GSTR-3B** needs the month's GSTR-1 filed first. It takes outward supplies from the filed GSTR-1, reverse-charge tax
from self-invoices, credit from the imported GSTR-2B's accepted lines, credit the books took back, rule 37 reversals
(in the month after the one day 180 falls in) and reclaims, and credit an ISD distributed. A self-invoice's whole tax is
claimed in 4(A)(2) (an import of services) or 4(A)(3), and the part its expense bill blocks under section 17(5) is taken
back in 4(B)(1), as on [every other bill](#tax-that-is-never-credit). The set-off follows
section 49 and rule 88A, using first the credit the last approved or filed GSTR-3B before the month carried forward ([the first one](#the-first-gstr-3b) starts from the portal's own figure); Post the set-off posts the journal and the challan's payment, and marks the return posted in the same step. **Paid on** is from the first day of the return's month (for a quarterly return, the quarter's last month) to today. When that day's month is shut in the books, the first open day is [offered for the entries](./periods-and-locks.md#who-accepts-the-first-open-day); the return's challan keeps the day it was paid.

- **Rule 37** looks at purchase entries and expense bills at the GSTIN's locations. A bill counts as paid by what
  reached the supplier and the TDS deducted from it, by an advance set against it, by a
  [set-off with the business](../admin/businesses-and-zones.md#set-off) from its day while it stands, and lowered by debit notes and the
  supplier's credit notes. It takes back only credit a return claimed, and gives back on payment only what it took
  ([What a return claimed on each bill](#what-a-return-claimed-on-each-bill)).
- **4(A)(5)** is never below nil: a head where 2B's credit notes take more than its invoices give shows nil, and the
  rest goes to 4(B)(2) with rule 37's reversals. The net credit is the same.
- **Table 4(B)** puts each reversal in the row of its ground, from the GST return rules (`RS-GST-RETURNS`,
  `itc_reversal_row`: the ground in `code`, the row in `tableRow`), read by the return's own period:

    | Ground                                                                                           | Where it comes from                      | Row               |
    | ------------------------------------------------------------------------------------------------ | ---------------------------------------- | ----------------- |
    | `s17_5`: goods lost, written off or given away; blocked credit                                   | The books, or a line typed on the return | 4(B)(1), for good |
    | `rule_38_42_43`: used for exempt supplies or personal use                                        | Typed                                    | 4(B)(1), for good |
    | `rule_37`: a supplier's bill not paid in time                                                    | The books, or typed                      | 4(B)(2)           |
    | `rule_37a`: the supplier has not filed its GSTR-3B                                               | Typed                                    | 4(B)(2)           |
    | `s16_2`: goods not received yet, or tax not paid by the supplier                                 | Typed                                    | 4(B)(2)           |
    | `mistake`: credit taken by mistake in an earlier return, or on a bill cancelled or changed since | The books, or typed                      | 4(B)(2)           |

    A line typed on the return names its ground (`GET /admin/accounts/gst/returns/reversal-grounds` lists those in
    force); without one the return can't be approved (`reversal_ground_missing`), nor with a ground the rules have no row
    for (`reversal_row_missing`).

- **Table 4(D)(1)** is the credit claimed again: rule 37's, once the bill is paid, and a line typed for the other
  grounds of 4(B)(2). Both are in 4(A)(5) too. A typed line can't be more than the credit taken back in 4(B)(2) and not
  claimed again yet, head by head: what the GSTIN's returns moved in with, plus every earlier return's 4(B)(2), less its
  4(D)(1), as the return files hold them (`reclaimBalance`; `reclaim_over_reversed`).
- **Table 4(D)(2)** is the credit the month's own 2B marks as not available (the supplier filed after the time limit, or
  the place of supply is another State), credit notes taken off. A bill that was never in a 2B is not in it.
- **Credit taken back beyond the month's credit** is paid like tax and is part of the set-off's liability
  (`setOff.takenBack`). It is no output tax: credit and cash pay the output tax first, and what they pay beyond it is
  debited to the input ledger of that head. The output ledgers come to nothing for the month, and the input ledgers are
  left holding the credit taken back that is not posted yet (see Limitations).
- **Table 3.1** is never below nil either. A head whose credit notes beat the month's supplies shows nil and pays
  nothing; the part below nil is kept on the return (`negativeCarried`) and lowers the next month's tax on the same
  head, as the portal's negative liability statement does. The set-off then has no challan to post for that head.
- **Nothing to set off**: a return whose set-off uses no credit, pays no cash and no reverse-charge tax is marked
  `nothingToSetOff` when prepared. It is settled as it stands, with no voucher, and is never an open set-off.
- **Table 5** (inward supplies with no GST) is filled from the month's bills: a composition supplier's purchase whole,
  and lines at 0% of purchase entries and expense bills, split into exempt or nil rated and non-GST, and into
  inter-State and within the State; non-GST goods are crude, petrol, diesel, aviation fuel, natural gas and alcoholic
  liquor, by HSN heading. A bill from abroad is reverse charge and stays in 3.1(d).
- **Table 5.1** (interest) is suggested on rule 37's reversals (section 50(3)): each bill's reversed tax, head by head,
  at RS-GST's `interest_wrong_itc` rate a year (of 365 days), for each day from the day after its unpaid limit to the
  return's due date (RS-DUE), a rate change inside the period splitting it. The whole reversal counts, whether or not
  the credit was used (rule 88B); the accountant may change the figure with a reason (an adjustment to table `5.1`,
  never below nil). The interest goes into the portal file (`intr_ltfee.intr_details`) and the
  set-off (`interest`), is paid in cash with the challan and posts to the "Interest on GST" ledger (role
  `gst_interest`, indirect expenses, made the first time it is needed); table 6 counts it. With reversals but no due date or no rate for
  some days, the return says so (`interest_due_date_missing`, `interest_rate_missing`). The row also holds the interest
  on tax paid with a later return than its own ([A sale entered late](#a-sale-entered-late)).

**GSTR-2B** (Accounts › Input credit check) matches the imported file to the GSTIN's bills: purchase entries received
at its locations, expense bills billed to them, and branch invoices another GSTIN of the company issued to it. A branch
invoice counts once its goods were received, with the tax on what arrived, as the receipt booked it, so the receiving
GSTIN claims its input tax in 4(A)(5) once the sender's GSTR-1 shows it. A bill is looked for while the month's return
may still claim it under section 16(4): the limit is read from the RS-GST rule set by the supplier's invoice date (30
November after the bill's financial year, under the entry in force), or the day the GSTIN's GSTR-9 of that year was marked filed, if
earlier; the last return that can claim it is the last period over before that day — October for a monthly filer,
the July–September quarter under QRMP. How far back bills are read comes from the same rule. Bills are matched by
supplier, number and GST financial year, since a supplier's numbers need only be unique within a year.

The file's amounts are read as numbers, also when they are written as text (`"1250.00"`), and a tax head the file leaves
out is nil. One amount that says no number refuses the whole file with the document's number and supplier
(`gst_paper_amount_unreadable`), so no credit is worked out from a figure nobody read. The GSTR-6A file is read the same
way (`packages/core-domain/src/gst/portal-amounts.ts`).

A bill counts from the month its credit opens
([below](#when-a-bills-credit-opens)).

A month's match is worked out from every 2B imported up to it, in order (core `match2b`), so a bill's credit counts once,
in the month a line of it was accepted:

| The line in an earlier month's 2B                                                                  | This month                                                                                                                                                                                                                                                       |
| -------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Accepted (recorded so, or matched and accepted by default)                                         | Its bill is not looked for again, except by an amendment.                                                                                                                                                                                                        |
| Recorded as kept pending                                                                           | Its bill is looked for: the portal lists the line again once it is accepted there.                                                                                                                                                                               |
| Rejected (recorded so, or by default because 2B marks its credit not available)                    | Its bill is looked for: the supplier amends the line.                                                                                                                                                                                                            |
| Its bill's credit opens in a later month                                                           | The line is carried to that month, whose return claims it.                                                                                                                                                                                                       |
| Nothing recorded, and not accepted by itself: the amounts differ, or the bill was not in the books | The line is carried here ("From GSTR-2B of …"), since the portal takes it as accepted and never lists it again. It is carried from month to month until something is recorded for it, its bill is entered, the supplier amends it, or its time to claim is over. |

**Amendments.** An amended invoice (2B's B2BA section) is matched to our bill by its own number or by the number it
amends, in the GST year of the day of the document it amends; an amended note (CDNRA) to the note it amends. It takes the place of the earlier figure, and only the
difference counts: the lower of 2B and our bill, less what earlier returns (or an earlier line of the same 2B) already took. More tax adds to the credit, up to what our bill holds; less tax gives credit
back; an amendment whose credit 2B marks as not available gives all of it back. Once the bill's time to claim is over an
amendment only ever takes credit back. The page shows what was taken before and what the line changes this month. An
amended note whose original is in no 2B imported here starts as pending: only a person knows what was taken for it.

**Supplier notes.** A credit note lowers the credit and a debit note adds to it. The page shows the bill the note is on
and the credit claimed on that bill: the note is tied to its bill by our note to the supplier it settled (the
settlement's reference) or by the credit notes recorded on an expense bill. The rules below come from the GST return
rules (`RS-GST-RETURNS`), read by the return's own period:

| Entry                 | What it says                                                                                                                                                                                   |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ims_give_back`       | From which period an accepted line that takes credit back may say how much: the whole of it, a part, or nothing. It is recorded beside **Accepted**.                                           |
| `ims_pending_periods` | For how many of the GSTIN's own return periods a credit note may be kept pending; after that it is accepted or rejected (`gstr2b_note_pending_over`).                                          |
| `ims_unclaimed_note`  | What a credit note starts as when no credit was claimed on its bill (never, or accepted with nothing to claim): rejected, pending, or accepted with nothing given back. Rejected is installed. |

Whatever is recorded for a note stays.

**A note our books tie to no bill** (`supplier-note-ties.ts`). A supplier's credit note and the void of the entry it
cancels are one event, so the credit claimed on the bill goes back once:

- A credit note is set against a claimed bill whose entry was voided, or entered again with less tax, when its amount is
  the credit the books dropped and no bill still posted is of that amount, or when it can be on nothing else (a part of a
  bill included). The void then gives back only what the note does not. A note that comes after the void takes back
  nothing more.
- Any other note waits: the page asks **Which bill is this note on?**, with the supplier's bills it can be on and **None
  of these bills**. Until someone answers, or rejects it or keeps it pending on the portal, it changes no credit, it is
  carried to the next month, and the GSTR-3B can't be approved (`supplier_note_without_bill`).
- The answer is kept with the month's 2B (`noteBills`), and the approved return keeps the bill on the note's line of its
  credit list. A bill voided later gives back what the note left on it.
- A note on several bills is answered **None of these bills**, with how much it takes back: nothing for a voided entry.

### When a bill's credit opens

Section 16(2) gives credit once the bill is held and what it bills is received, so
each bill carries the later of the two days (`BooksBill.creditFrom`, core `creditFromDay`), and every reader takes the
month from it:

| Document                    | Its credit opens on the later of                                                          |
| --------------------------- | ----------------------------------------------------------------------------------------- |
| Purchase entry              | The bill date and **Goods received on** (for goods in lots, the day of the last lot)      |
| Branch invoice              | The invoice's date and the day its goods arrived                                          |
| Bill paid from petty cash   | The bill's date and the day it was paid                                                   |
| Expense bill, fee invoice   | One day only: the bill's own date                                                         |
| A bill under reverse charge | None here: its credit is the self-invoice's ([below](#a-bill-under-reverse-charge-in-2b)) |

A bill of 28 March for ₹40,000 with ₹2,000 GST, its goods received on 3 April, is April's credit. In March its line in 2B
finds the bill and stays **Pending**, also when it was accepted on the portal, and April's return claims it by itself.
Accepting it in March is refused (`gstr2b_goods_later`); it can be rejected. Until its month comes the bill is not listed
under **Only in our books**. The limit of section 16(4) and rule 37's 180 days are still counted from the bill's date, and
a bill an approved return claimed stays claimed there.

### What books input tax

One list feeds the 2B match, 4(A)(5), GSTR-9's tables 6 and 7 and the lost-credit list (`InputTaxDocuments`). The books take each
document's credit on one day, which table 6 counts it on; a return claims it from
[the month its credit opens](#when-a-bills-credit-opens):

| Document                                                      | In the books on           | Notes                                                                                                                                                                                               |
| ------------------------------------------------------------- | ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Purchase entry                                                | The day its goods came    | Where its goods were received                                                                                                                                                                       |
| Expense bill                                                  | The bill's date           | Its tax, the [blocked part](#tax-that-is-never-credit) kept apart; credit notes on their own dates                                                                                                  |
| Fee invoice of a gateway, a card machine, a courier or a bank | The invoice's date        | Once it is matched ([Settlements](./settlements.md#fee-invoices)), under the provider's GSTIN and number. The expense bill it makes for charges still to be paid is part of it, never a second bill |
| Bill paid from petty cash, with our GSTIN                     | The day it was paid       | Under the supplier's GSTIN and number, while its entry stands ([Cash](./cash.md#petty-expenses-and-refills)). One whose tax stayed in the expense has only a blocked part                           |
| Branch invoice                                                | The day the goods arrived | From another GSTIN of the company                                                                                                                                                                   |

**Charges booked before their invoice.** A payout, a bank line, money from abroad, and a fee on a dispute or a PayPal
refund book their GST from the provider's own figures. No 2B line finds them, so the return does not claim that GST: it
lists it in `waiting` as `charge_without_invoice`, one row for a provider's month with the amount, until the month's fee
invoice is matched.

**Any other posting** that puts tax in an Input ledger (a journal typed by hand, for one) is listed as
`input_tax_not_listed` with its number. Core `INPUT_TAX_SOURCES` says for every kind of posting how its credit is
claimed: a new kind fails the type check until it is placed there, and `input-tax-sources.test.ts` fails when a new file
posts to the Input ledgers.

### Tax that is never credit

Section 17(5) gives no credit on some purchases, such as food for the staff. The books keep that tax in the expense's
cost, but the supplier reports the whole tax of the bill, and GSTR-2B gives it as one figure. Circular 170/02/2022-GST
(paragraph 4.3) says where it goes: 4(A) takes all of it, 4(B)(1) takes the blocked part out again, and 4(C) is what is
left. It is not shown in 4(D)(1).

A hotel's bill in the same State has a hall for ₹1,000 and the staff's dinner for ₹500, both at 18%:

| Table            | CGST | SGST | What it is                 |
| ---------------- | ---- | ---- | -------------------------- |
| 4(A)(5)          | 135  | 135  | The bill's line in GSTR-2B |
| 4(B)(1), `s17_5` | 45   | 45   | The dinner                 |
| 4(C), net credit | 90   | 90   | What the books debited     |

- The bill keeps the part apart (`BooksBill.blocked`), so its 2B line is compared with the whole tax and matches by
  itself. Where the supplier reported less, the claimable part comes first.
- The row it goes in is the ground `s17_5` of the GST return rules, read by the return's own period.
- A supplier's credit note on such a bill takes back only the credit that was claimed; its blocked part lowers both rows.
  Neither goes below nil: a note in a month with nothing in 4(B)(1) changes only the credit.
- A bill entered after its month's return was approved is claimed in a later return, and its blocked part goes there with
  the claim. A bill with nothing to claim is not shown later, as it moves no credit.
- An approved return stays as it is. One approved before the part was shown is not corrected and not repeated in a later
  return, because its net credit was right. A draft is worked out again when it is prepared.
- GSTR-9 counts the part in table 6 and table 7.

### What a return claimed on each bill

Every GSTR-3B keeps its own list of what it did to the credit of each supplier's document (`GstReturnDraft.credit`),
worked out when it is prepared and kept as approved. The list is a copy on purpose: it does not follow a bill changed
later. The next 2B match, the next return, rule 37 and the lost-credit list start from the lists of the approved and
filed returns (`CreditReturns`), never from what is posted.

| `why`          | What the return did                                                                                   | Table            |
| -------------- | ----------------------------------------------------------------------------------------------------- | ---------------- |
| `claimed`      | Claimed a bill that a 2B shows, or the difference an amendment makes                                  | 4(A)(5)          |
| `note`         | Took back (or added) a supplier's credit or debit note                                                | 4(A)(5)          |
| `changed`      | Gave back credit because the bill was cancelled, or entered again with less tax, after it was claimed | 4(B)(2)          |
| `unpaid`       | Took back the credit on the unpaid part of a bill (rule 37)                                           | 4(B)(2)          |
| `paid`         | Claimed it again once the bill was paid                                                               | 4(A)(5), 4(D)(1) |
| `blocked`      | Showed the part of a bill's tax that is [never credit](#tax-that-is-never-credit), in and out again   | 4(A)(5), 4(B)(1) |
| `note_blocked` | The same part of a supplier's credit or debit note                                                    | 4(A)(5), 4(B)(1) |

- **A bill cancelled after it was claimed** gives its credit back once, in the next return worked out, less what a
  supplier's credit note on it took back. The cancel (and
  a purchase entry's void) says so before it is done: the return that claimed the bill and the tax
  (`GET /admin/accounts/gst/bill-credit/:kind/:id`). It is told, not refused.
- **A bill entered again under the same supplier, number and year** is the same document: only the difference moves.
- **Credit rule 37 holds** on a bill that is then cancelled is not taken back a second time.
- **Moved locations.** A bill already claimed stays with the GSTIN whose return claimed it, also when the GSTIN has no
  location left.
- **A return filed outside the app** gets its list from the books and the period's 2B, so that 2B is imported first
  (`gst_filed_2b_first`). Where the credit filed differs, the return keeps the difference in `waiting` as
  `credit_not_as_filed`. Tax that is never credit may have been left out of that return, or claimed and taken back in
  4(B)(1): neither is a difference.
- **A return approved before returns kept a list** gets it from the release step
  `0103-gst-returns-say-what-they-claimed` ([Release steps](../deployment/release-steps.md)).

The return's page lists the bills whose credit was taken back or claimed again, and the credit it does not claim
(`waiting`).

### A bill under reverse charge in 2B

An expense bill on which the business pays the GST itself ([Expense bills](./expense-bills.md#a-bill-on-which-we-pay-the-gst))
is looked for like any other, marked (`BooksBill.reverseCharge`), with all the tax we pay on it. Its line in 2B finds it
and claims nothing: the tax is paid in 3.1(d) and claimed in 4(A)(3) through its self-invoice. So the line never reads
**Only in 2B**, and accepting it holds nothing up.

- A line is under reverse charge when the supplier marked it so or when our bill is, so a line the supplier did not mark
  claims nothing either.
- When both are, only the taxable value is compared, because the tax is not the supplier's to state.
- Such a bill with no line in any 2B is not listed under **Only in our books**: its credit waits for no supplier.
- Rule 37 and the credit lost under section 16(4) leave these bills out.

### GSTR-9 beside the books

**GSTR-9** sets the year's filed returns beside the books. Table 6's books side is the input credit the books took:
every document [that books input tax](#what-books-input-tax), an expense bill's credit notes taken off, and reverse
charge, each at the GSTIN's locations. It counts the [tax that is never credit](#tax-that-is-never-credit) too, as the
GSTR-3Bs' 4(A) does, and table 7 takes it out again beside what the books reversed. The filed side of tables 4 and 5 is
the year's GSTR-1s and, for a quarterly filer, what the filed IFFs reported beyond them. **Books to returns, month by
month** has a line for each return period: a quarterly filer's quarter stands on one line, named by its last month,
beside the books of its three months.

A note on a table (`POST /admin/accounts/gst/annual/notes`) is saved for a year that has begun and that the GSTIN and the
books both know: `gst_period_not_begun`, `gst_period_before_registration` and `gst_period_before_books` refuse the rest.

### GSTR-9 marked filed

**Mark filed** on the GSTR-9 page (`accounts.lock`) records the return once it is filed on the portal. It opens the pop-up
the monthly returns use, for the ARN, the day and the acknowledgement, and says what filing this return changes:

- Its day ends the claim of the year's purchase credit, when it comes before the day section 16(4) gives.
- No month locks. The year's sales and purchases are locked by its monthly returns.

The filing is kept under the year's last month for the GSTIN, once. The page offers the button from the day after the
year ends, for a GSTIN that was a regular one in some month of it: one that was composition all year files GSTR-4. Once
marked, the page shows the ARN and the day, and the list of returns shows the row as **Filed**.

An Administrator takes back a filing marked by mistake with **Take back the filing** on the same page. It comes before
the year's GSTR-1s and GSTR-3Bs: they can't be taken back while the GSTR-9 worked out from them is marked filed.
`GET /admin/accounts/gst/annual` answers all of it in `filing` (`month`, `arn`, `filedOn`, `canMark`, `canTakeBack`).

## The first GSTR-3B

A GSTIN whose GSTR-3Bs were filed outside the app until some month has a balance in its electronic credit ledger that only
the portal knows. The first GSTR-3B worked out here starts from it, so a person records it on that return's page, in
**Credit it starts from** (`POST /admin/accounts/gst/opening`, `accounts.edit`):

- the last month filed outside the app (a quarter's last month for a quarterly return), or that no GSTR-3B was filed
  before;
- the credit ledger's balance after that return, by head;
- the credit taken back in 4(B)(2) of earlier returns and still to be claimed again, by head.

It is kept with the GST registration (`openingCredit`) as typed, with who recorded it and when, and does not follow the
portal afterwards. A change to it names the record it was made from (`expectedUpdatedAt`, null while there is none) and is
refused when somebody else has recorded it since (`gst_opening_changed`). Until it is recorded the return is worked out with the balances of the Input ledgers on the eve of the
books and can't be approved (`opening_credit_unanswered`): those balances still hold the last outside month's credit when
the opening trial balance was taken before that month's set-off, and the page shows them beside the figure to record. A
return for a month recorded as filed elsewhere can't be approved either (`opening_filed_elsewhere`): the last month filed
goes back to the one before it, and that month is recorded as [filed outside the app](#a-return-filed-outside-the-app).
Once a GSTR-3B of the
GSTIN is approved the record can't change (`gst_opening_used`), as every later return carries on from the one before.

Recording it posts nothing: the opening balances in the books stay as they were brought in.

## Law values as dated rule data

Every GST law value the returns use is an entry of the RS-GST rule set (Settings › Accounts templates), read by the
date the law tests; a change in law is a new dated entry, never a code change:

| Entry                                                     | Read by                     | Used for                                                                                     |
| --------------------------------------------------------- | --------------------------- | -------------------------------------------------------------------------------------------- |
| `itc_claim_deadline`                                      | the supplier's invoice date | section 16(4): the bills 2B looks for, the look-back                                         |
| `credit_note_deadline`                                    | the original invoice's date | section 34(2): a credit note's `deadline`                                                    |
| `sales_correction_deadline`, `return_correction_deadline` | the sale's date             | sections 37(3) and 39(9): until when a sale left out of a filed return goes into a later one |
| `itc_unpaid_days`                                         | the bill's date             | rule 37's reversal month                                                                     |
| `non_gst_goods`                                           | the bill's date             | table 5's non-GST column (untaxed lines only)                                                |
| `gst_rate`                                                | the bill's date             | `GET /admin/accounts/gst/rates?on=`: the rates a line can carry                              |
| `b2cl_invoice_limit`                                      | the invoice's date          | GSTR-1 table 5 (B2CL)                                                                        |
| `iff_month_limit`                                         | the month                   | IFF's `iff_over_limit`                                                                       |
| `pmt06_fixed_sum_percent`                                 | the month                   | PMT-06 by fixed sum                                                                          |

What the returns read of the form itself and of the portal (table 4(B)'s rows, supplier notes, the day that puts
reverse-charge tax in a return) is a rule set of its own, `RS-GST-RETURNS`, read by the return's period.

The purchase entry and expense bill forms offer the rates in force on the supplier's bill date, plus any rate a
saved line already holds; saving a purchase line with a rate not in force that day is refused
(`gst_rate_not_in_force`, naming the rates that would work; core `rateNotInForce`).

With no entry in force the return says so instead of guessing (`b2cl_limit_missing`, `iff_limit_missing`,
`pmt06_share_missing`), and a time limit with no entry is not applied. The annual GSTR-9 can be marked filed ([on its
page](#gstr-9-marked-filed)); its filing day ends the year's credit when it comes before the time limit's day.

The GST financial year (April to March under the entry in force) is the RS-YEARS rule set's
`gst_financial_year_start`: s.16(4) and s.34(2) count from its end, GSTR-9 and GSTR-4 are prepared for its last month,
and bills are matched within it. A return for a year no entry gives is refused (`gst_year_not_in_rules`).

## A bill booked late

A bill dated in a month whose GSTR-3B is filed posts on its true day with its input tax on **GST input awaiting claim**; a second voucher (`<key>:claim`) moves the tax to the input ledgers on the first day of the first unfiled month ([Late documents](./periods-and-locks.md#late-documents)). That voucher places the credit in the books. The return claims it by section 16(2)(aa) like any other bill's: in the first open return whose GSTR-2B, imported up to it, shows the bill, up to what 2B shows as available.

- **GSTR-3B.** Until a 2B shows the bill, the return lists it under the credit it does not claim (`waiting`): `late_bill_not_in_2b` when no 2B has it, `late_bill_not_accepted` when its line is marked not available, differs or was not accepted. The list stops nothing. `LateInputClaims` (`apps/api/src/gst/late-input-claims.ts`) reads the standing claim vouchers for it from the waiting ledger's own lines.
- **2B.** The bill claims through its own 2B line, once.
- **GSTR-9.** The year's credit by month, a figure of the books, counts the bill on its claim voucher's day, or on the day its own voucher went to when its month was shut.
- **Said before it is posted.** A purchase entry's form and page name the return the credit goes to and why a month was passed over; the line of a bill in 2B whose goods came in a later month names that month's return ([Purchases and stock](../admin/purchases-and-stock.md)).
- **Credit lost.** The bill reads as claimed in the month of the return whose list holds it, and as not claimed while none does.

A filed month is not worked out again, so the credit never lands there. A claim turned round by its bill's cancel does not count.

## A sale entered late

A sale has a paper before the app knows of it when a leaf of the paper invoice book is written in a power cut and entered days
later. The paper keeps its true day. The returns that take it are decided once, in the transaction that enters it, and kept
on it (`PaperReturnMonths` on the tax invoice):

| Field        | Return                                                              | Empty means                       |
| ------------ | ------------------------------------------------------------------- | --------------------------------- |
| `reportedIn` | GSTR-1 and its table 13 (also on the number's line in the register) | the GSTR-1 of the paper's own day |
| `taxIn`      | GSTR-3B, or the CMP-08 of a composition GSTIN                       | the return of the paper's own day |

Each names the GSTIN's first return of that kind that was still open, a quarterly filer's by the quarter's last month. A return is
closed once it is approved here, or marked filed. The two are decided apart, because GSTR-1 is filed some days before
GSTR-3B: with a leaf of 28 November entered on 14 December, after November's GSTR-1 was filed and before its GSTR-3B,
December's GSTR-1 lists the sale and November's GSTR-3B pays its tax, on time. `none` stands in a field when the last day of
section 37(3) or 39(9) has passed (30 November after the sale's GST year, or the annual return's filing if earlier), or when no
return that could still be filed by then is open.

- **GSTR-3B** starts from its period's GSTR-1. It adds the supplies another GSTR-1 lists whose tax it pays (`outwardToo`), and
  leaves out those whose tax another return pays (`outwardElsewhere`).
- **Interest.** Tax paid with a later GSTR-3B than its own gets a suggestion in table 5.1 at RS-GST's `interest_late_payment`
  rate, from the day after its own return's due day to the due day of the return that pays it (section 50(1)). It is on the whole
  tax: rule 88B counts only the part paid in cash for a return of the supply's own period filed late, not for a supply declared
  in a later one. 250.00 of tax due on 20 December and paid with the return due on 20 January: 31 days, 3.82.
- **GSTR-9** sets the year's books beside the year's returns by the sale's own day.
- **Turns.** Entering a late paper and closing a return of the same GSTIN take turns (`GstReturnTurns`, one small row a GSTIN). A
  paper entered while a return is being approved is either in its figures, which then differ from the draft's and stop the
  approval (`gst_return_figures_changed`), or told that the return is closed to it.

A **delivery challan** of a parcel keyed late goes the way of a paper bill entered late: it keeps its day, and the first
GSTR-1 still open takes it. That is a decision of 26 December 2026, not a law text. A challan carries no tax, so only table 13
is concerned, and only `reportedIn` is set, on its number's line. No return is rewritten: one approved or filed keeps its
figures, and a draft that isn't approved says that its figures changed and is prepared again. Release step
`0148-challans-in-no-return` gave the challans issued before that rule theirs, in the same way.

`PaperMonths.monthsFor` gives the two months inside the transaction that enters the paper. `PaperMonths.preview` gives the same
answer to a screen before anything is saved, with the day the month's own GSTR-1 was filed.

## Undoing a return's postings

**Undo the postings** on a return whose set-off, challan payment, composition tax or ISD distribution is posted (`POST /admin/accounts/gst/returns/:id/postings/undo`, `accounts.post`, with a reason, over the draft's version) turns every standing entry round and clears the draft's vouchers and challan, so the return can be posted again; the next posting's keys carry the draft's `postingRun`. It is refused once the return is marked filed (`gst_postings_filed`: a filed return is corrected in the next return), while the quarter's GSTR-3B has set off a PMT-06 deposit (`gst_deposit_used`), and while a bank line is matched to the challan's payment (`undo_bank_matched`).

## Credit lost under section 16(4)

Credit the books took on a bill is lost when the bill was never claimed in a GSTR-3B filed by the day its claim ended
(`itc_claim_deadline` by the supplier's invoice date, or the GSTR-9 of its GST year if filed earlier), or was claimed in
a GSTR-3B filed after that day. `GET /admin/accounts/gst/lapsed-credit?gstRegistrationId=&year=` lists such documents
(every one [that books input tax](#what-books-input-tax)) at the GSTIN's locations, from the books start or for one GST year,
with the day the claim ended, why (`not_claimed`, `claimed_late`), the return period and filing day of a late claim,
and each year's total. A claim is read from the returns' own lists
([What a return claimed on each bill](#what-a-return-claimed-on-each-bill)) and the filing of that period's GSTR-3B.

`POST /admin/accounts/gst/lapsed-credit` writes one bill's lost credit off, once (a second call gives the same
journal): debit "Input tax not claimable (time-barred)" (role `input_tax_time_barred`, indirect expenses), credit the
Input IGST, CGST and SGST heads at the bill's location, dated the day the credit was lost (the day after its claim ended,
or the day the goods came when that is later) when that month is open for input tax, else the first day of the first open
month after it. Refusals: `gst_lapse_unknown` (the bill's credit is not
lost), `gst_lapse_no_open_month`. The write-off always goes to that expense ledger; a purchase's lost credit is not
added to the stock's cost. Cancelling the bill, voiding the entry, or undoing the fee invoice's match reverses its write-off
in the same transaction, so its credit leaves the input ledgers once.

## Approving in period order

A GSTIN's GSTR-1, GSTR-3B, CMP-08 and GSTR-6 are approved in period order: a period is refused
(`gst_earlier_period_unapproved:<month>`) while an earlier period of the same return is neither approved nor marked
filed, counted from the month the books start. Mark filed follows the same order
(`gst_earlier_period_unfiled:<month>`). A draft waits for no earlier period: it can be prepared and checked from its own
period's first month on, a quarterly one while its quarter runs. One for a month or a quarter still to come is refused
(`gst_period_not_begun:<month>`), and so is one that ended before the GSTIN was registered
(`gst_period_before_registration:<month>`).

A return is approved and marked filed only once its period is over (`gst_period_not_over:<month>`): an approved return
keeps its figures, so one approved while its month runs would miss the rest of it. A filing marked by mistake is taken
back by an Administrator, the latest first ([Periods and locks](./periods-and-locks.md#taking-back-a-filing-marked-by-mistake)).
The return's page asks `GET /admin/accounts/gst/returns/:id`, whose `filing` says why it can't be marked now (`waits`),
whether its filing can be taken back (`canTakeBack`) and whether it can be recorded as filed outside
(`canRecordOutside`).

Marking GSTR-1, GSTR-3B or CMP-08 filed asks for its approved return (`gst_return_not_approved`; `GST_FIGURES_NEEDED` in
the contracts), since other returns are worked out from it. A period marked filed counts as filed for the next one
whatever its own draft's step says; one marked filed with no figures at all is named on the next GSTR-3B
(`earlier_figures_missing`), which can't be approved until they are recorded.

The return pages, the returns list and the Mark filed pop-up say both refusals in words: the earlier period is named by
its month, with what to do next (open that return, finish it, then come back to this one). `gstProblem` in
`gst-returns-page.ts` holds the refusals that have their own words; `gstProblemWords` writes the sentence. A refusal
outside that list reads "That didn't go through. Try again."

## A return filed outside the app

A return filed on the portal's own forms, or by another program, is recorded with the figures that were filed, under
**Filed outside this app?** on the return's page (`POST /admin/accounts/gst/returns/filed-outside`, `accounts.post` with
`gst_return.approve`). They become the period's approved return, and it is then marked filed with its ARN like any
other. The typed figures stay on the draft as `filedOutside`; its tables, portal file and set-off are worked out from
them by `filed-outside.ts` in core:

| Return  | What is typed                                                                                         | What follows from it                                                                                    |
| ------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| GSTR-1  | The taxable value of all supplies, notes netted in, and their tax by head                             | The books' own tables, with the difference as a line of its own; GSTR-3B's 3.1(a) starts from the total |
| GSTR-3B | 3.1(a) and (b), 3.1(d), 4(A), 4(B)(1), 4(B)(2), 4(D)(1), 5.1, 6.1 in cash, and the credit ledger left | The set-off with the credit each head gave, its posting and challan, and the credit the next one uses   |
| CMP-08  | The quarter's turnover, its CGST and SGST, and reverse charge                                         | The payment to post, and GSTR-4                                                                         |

A GSTR-3B's figures have to add up with the credit the return before it left: the tax due less the cash is the credit
used, to the paisa or with each head's tax rounded to the rupee as the portal's payment table has it (section 170).
Otherwise the figures are not what was filed, and are refused: `gst_filed_credit_does_not_add_up`,
`gst_filed_cash_over_tax`, `gst_filed_tax_does_not_add_up` or `gst_filed_credit_used_across`. A return recorded this way
follows the period order, for a period that is over. It can be typed again, or prepared from the books after all, until
it is marked filed, its set-off is posted or a later return is approved on it; an approved return worked out here is
never replaced. It has no file to download, as the portal has it already.

## Approving on today's books

A draft keeps the figures the books gave at Prepare. The return is checked against the books when its page opens
(`GET /admin/accounts/gst/returns/:id/changes`) and again when it is moved on: **Accountant checked** and **Approve**
work it out again exactly as Prepare did, with the accountant's own changes, the PMT-06 method it was prepared by and
its stored GSTR-6A file, and compare the summary, the problems, the portal file, the set-off and the ISD shares with
the draft's own copy (key order, row order and rounding noise aside). When they differ the step is refused with
`gst_return_figures_changed` and nothing is saved; the approval check runs last, after the step, permission,
problems and period-order checks. An approved or filed return is never checked: its figures are fixed.

While the figures differ, the page shows the yellow warning **Figures changed since this draft was prepared** with a
line for each invoice, credit note or debit note of the return's period (its quarter for a quarterly return) issued
or cancelled after the draft, and for GSTR-1 the tables each touches: where its number sits in the portal file (4A,
5, 6A or 9B), else 7, and always 12 and 13. Changes with no document behind them (GSTR-2B, the books' reversals) show
the warning with no lines. **Prepare again** sits inside the warning, and **Accountant checked** and **Approve (CA)**
are greyed until the return is prepared again.

## Quarterly filers (QRMP)

- **IFF** in a quarter's first two months carries the month's B2B invoices and notes to registered buyers, up to
  the month's limit (`iff_month_limit`); above that the problem `iff_over_limit` asks for them to go in the quarter's
  GSTR-1.
- **GSTR-1 for the quarter** leaves out of 4A and 9B whatever a filed IFF reported; its HSN summary and table 13 still
  cover the whole quarter. An IFF that is only prepared has reported nothing.
- **PMT-06** is worked out by self-assessment (the month's own tax less its credit, its GSTR-3B worked out but not
  filed) or by fixed sum (the rule's share of the last quarter's cash, 35% under the entry in force, or all of the last month's when that
  quarter was filed monthly), rounded up to a rupee per head. Post the payment puts the deposit in the GST electronic cash ledger
  (a ledger playing `gst_cash_ledger`, made the first time it is needed).
- **GSTR-3B for the quarter** pays the tax of all three months: 3.1(a) and 3.2 take the quarter's GSTR-1 with the documents
  its filed IFFs reported put back (`quarterSupplies`), each document once. It adds the three months' books (with the tax that is never credit taken back in 4(B)(1)
  and table 5's inward supplies) and pays each head's cash from the quarter's deposits first; the challan pays the
  rest. Like a monthly 3B it uses first the credit the last approved or filed 3B carried forward and lowers each head
  by the output tax that 3B carried below nil; with no earlier 3B, it starts as [the first GSTR-3B](#the-first-gstr-3b)
  does.

Filing a quarterly GSTR-1 or GSTR-3B locks all three months.

An IFF marked filed after the quarter's GSTR-1 was prepared changes that draft: it says so and has to be prepared again.
When the GSTR-1 is filed with those documents in it, GSTR-3B and GSTR-9 count each document once (`iffBeyond`). An
approved GSTR-3B keeps its figures. One that is short of its IFFs' tax shows on GSTR-9's line for the quarter; what a person
does then is in [the step-by-step guide](../guides/gst-returns-step-by-step.md#a-quarter-whose-gstr-3b-is-short-of-its-iffs).

## Composition

A GSTIN under composition (section 10):

- issues **bills of supply**: `billOfSupply` on the invoice, no tax, the composition declaration printed;
- sells only inside its own State: checkout, Create order (`delivery_outside_state`) and invoicing
  (`invoice_problem:composition_inter_state`) refuse a delivery elsewhere;
- takes no input credit: a purchase's GST stays in the stock's cost;
- files **CMP-08** each quarter: the rate (1% for traders) on the quarter's turnover, half CGST and half SGST, plus
  reverse-charge tax on what came in. Post the payment books the tax as an expense dated the quarter's last day
  (`composition_tax`, `composition_tax_payable`) and pays it;
- files **GSTR-4** for the year from its CMP-08s and the year's purchases.

GSTR-1 and GSTR-3B are refused for a composition GSTIN.

## Input service distributor

An ISD registration's **GSTR-6** is prepared from its GSTR-6A file (downloaded from the portal and loaded on the
return). The month's credit (invoices less credit notes) goes to the company's other regular GSTINs in the ratio of
their turnover in the last financial year, or the last quarter when one of them had none (rule 39). IGST stays IGST;
CGST and SGST stay so for a GSTIN in the ISD's State and become IGST for one in another State. Each recipient gets an
ISD invoice numbered `ISD<yymm>-<n>`. A recipient keeps the number its saved return already holds when the month is
prepared again; a recipient new to the month takes the lowest count no kept number uses.

Post the distribution (after approval) posts one journal: each recipient's input tax debited at its location, the
ISD's credited at its own. Recipients' GSTR-3B take the credit in 4A(4).

## Locks

| Return filed    | Locks               |
| --------------- | ------------------- |
| GSTR-1, IFF     | sales               |
| GSTR-3B, CMP-08 | sales and purchases |
| GSTR-6          | purchases           |
| PMT-06, GSTR-4  | nothing             |

A filing stores the months it covers (`months`), so a quarterly return locks all three. An entry posted in one of them at
the same moment is in it before the return is marked filed, or finds it filed
([Periods and locks](./periods-and-locks.md#an-entry-and-the-shutting-of-its-month-at-the-same-moment)).

## Limitations

- A CMP-08 that takes a sale entered late counts its turnover; the interest on that tax is not worked out.
- Table 5.1's interest is a suggestion on the whole of rule 37's reversals; how much of the credit was used (rule
  88B) is not worked out. A late claim found in the lost-credit list is not reversed in a GSTR-3B by itself.
- Credit taken back in 4(B) for unpaid bills or by a typed line, and its claim again, is in the return and not posted in
  the books: the input ledgers hold it until the ledgers it goes to are decided. Goods lost, written off or given away
  are posted with their own documents.
- The opening credit recorded for the first GSTR-3B is not posted, so the Input ledgers can differ from the portal by the
  last outside month's set-off.
- 2B's ISD, import and e-commerce sections are counted, not matched.
- A bill whose goods come in a later month is left out of the return until then. Showing it in 4(A)(5) and taking it back
  in 4(B)(2) meanwhile, as Circular 170/02/2022-GST describes, is not prepared.
- GSTR-1's amendment tables (9A, 9C, 10) and GSTR-1A are not prepared. A sale corrected on the portal through either
  makes the portal's GSTR-1 and GSTR-3B differ from the app's.
- A bill posted after its last claim month (section 16(4)) still books its input tax; the lost-credit list finds it
  and its write-off moves the tax out of the input ledgers.
- A location in another State with no registration of its own is not refused: its documents go under the home
  registration ([Which GSTIN a location belongs to](#which-gstin-a-location-belongs-to)).

## API

| Method | Path                                           | Does                                                                                   |
| ------ | ---------------------------------------------- | -------------------------------------------------------------------------------------- |
| GET    | `/admin/accounts/gst/returns/calendar`         | A GSTIN's returns with due dates and status                                            |
| GET    | `/admin/accounts/gst/rates`                    | The GST rates in force on a day (`on`), or every rate RS-GST lists                     |
| GET    | `/admin/accounts/gst/hsn-rates`                | RS-HSN-RATES' entries in force on a day (`on`): a bill line's default rate             |
| POST   | `/admin/accounts/gst/returns`                  | Prepare (or prepare again) a return; `pmt06Method`, `inward6a` where they apply        |
| GET    | `/admin/accounts/gst/returns/:id`              | One return                                                                             |
| POST   | `/admin/accounts/gst/returns/:id/step`         | Mark checked, or approve                                                               |
| POST   | `/admin/accounts/gst/returns/filed-outside`    | Record a return filed outside the app with its figures (`gst_return.approve`)          |
| POST   | `/admin/accounts/gst/returns/:id/set-off`      | Post GSTR-3B's set-off and challan, PMT-06's deposit or CMP-08's tax and payment       |
| POST   | `/admin/accounts/gst/returns/:id/distribute`   | Post an approved GSTR-6's distribution                                                 |
| GET    | `/admin/accounts/gst/returns/reversal-grounds` | The grounds credit can be taken back on in a month's return, each with its row of 4(B) |
| GET    | `/admin/accounts/gst/opening`                  | What a GSTIN's first GSTR-3B here starts from, beside the books (`month`)              |
| POST   | `/admin/accounts/gst/opening`                  | Record it                                                                              |
| GET    | `/admin/accounts/gst/lapsed-credit`            | Credit lost under s.16(4) by GSTIN and GST year (`year` optional)                      |
| POST   | `/admin/accounts/gst/lapsed-credit`            | Write one bill's lost credit off (once)                                                |
| GET    | `/admin/accounts/gst/bill-credit/:kind/:id`    | What stands claimed on a purchase entry or an expense bill, and the return's month     |
| POST   | `/admin/accounts/gst-filings`                  | Enter a filed return's ARN (locks its months)                                          |
| POST   | `/admin/accounts/gst-filings/take-back`        | Take back a filing marked by mistake (Administrator); its months open again            |

A GST return is a figure of the whole company: the calendar, preparing, the steps, the set-off and distribution, the
annual return, GST by month, the input credit check and the lost-credit list open only for people who have every
location (`403 location_out_of_scope`; [the place guard](../backend/security-and-identity.md)). The two rate reads are
rule data and open with `purchase.index` or `accounts.index`.
