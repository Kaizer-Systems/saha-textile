---
title: GST returns
description: How each GSTIN's returns are prepared from the books, approved, filed and locked, for monthly, quarterly (QRMP), composition and input service distributor registrations.
status: implemented
audience: [backend, frontend, operator]
last_verified: '2026-12-24'
search_keywords: gst returns gstr-1 gstr-3b gstr-2b gstr-9 iff pmt-06 qrmp quarterly composition cmp-08 gstr-4 bill of supply isd input service distributor gstr-6 gstr-6a due dates set-off challan cash ledger lock arn rule 37 tds table 5 exempt nil non-gst negative liability branch invoice location gstin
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
its date and earlier periods keep theirs. `returnsFor(kind, scheme)` in `gst-schemes.ts` gives the list.

| Kind and scheme           | Each month                                                  | Each quarter    | Each year            |
| ------------------------- | ----------------------------------------------------------- | --------------- | -------------------- |
| Regular, monthly          | GSTR-1, GSTR-3B                                             | —               | GSTR-9 (by turnover) |
| Regular, quarterly (QRMP) | IFF (optional) and PMT-06 in the quarter's first two months | GSTR-1, GSTR-3B | GSTR-9               |
| Composition               | —                                                           | CMP-08          | GSTR-4               |
| Input service distributor | GSTR-6                                                      | —               | —                    |

Due dates come from the installed due-date rule set `RS-DUE` (version 2 adds IFF on the 13th, PMT-06 on the 25th,
CMP-08 on the 18th, GSTR-4 on 30 April and GSTR-6 on the 13th). A State-specific rule beats the general one, and a
one-off extension for a period beats both. The calendar (Accounts › GST › Returns) lists each period's returns,
their due dates and where each stands.

A quarterly return is keyed by the quarter's last month (`2026-09` is July–September); GSTR-4 by March.

## Monthly filers

**GSTR-1** is worked out from the GSTIN's tax invoices, credit notes and debit notes of the month (B2B, B2CL, exports,
B2CS, notes, HSN summary, documents issued). Exports carrying IGST are reported with payment (`WPAY`, notes
`EXPWP`); exports under a LUT without IGST as `WOPAY`. An export invoice made while export is on carries its port
code, shipping bill number and date in table 6A (`sbpcode`, `sbnum`, `sbdt`), read from the parcel it went with; an
export without them is reported without them. A credit note cancelled outright is left out of every table but table
13, where it counts as cancelled.

**Table 13 (documents issued)** is read from the register of issued numbers (`issuedNumbers`), not from each
document's own collection. For the GSTIN and the period it lists, per row of the table and per series and year, the
first and last number, how many were issued, how many of those papers were cancelled since, and the net. A number
that was refused or never issued has no line in the register, so it is never counted; a cancelled paper keeps its line
and counts as cancelled. A paper of last year dated in this period is a series of its own, and a series that carried
on from another system (an opening number) starts at the first number issued here.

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

Money receipts (`MR`), supplier payments (`SP`) and purchase return notes (`PR`) are not GST papers and have no row.
A change of row is a new entry in the rule set. A voucher whose number sits in the register under the company, with
no registration, is listed under the registration kept on its own record, else under the home registration.

The LUT for exports is kept on the GST registration (Settings › GST registrations: ARN and valid till, furnished once a
financial year). The fields show only while export is on; a save that leaves them out keeps the LUT the registration
has.

**GSTR-3B** needs the month's GSTR-1 filed first. It takes outward supplies from the filed GSTR-1, reverse-charge tax
from self-invoices, credit from the imported GSTR-2B's accepted lines, credit the books took back, rule 37 reversals
(in the month after the one day 180 falls in) and reclaims, and credit an ISD distributed. A self-invoice's whole tax is
claimed in 4(A)(2) (an import of services) or 4(A)(3); the part its expense bill blocks under section 17(5), which the
books keep in the expense's cost, is taken back in 4(B)(1), and the year's reversals for
GSTR-9 table 7 count it too. The set-off follows
section 49 and rule 88A, using first the credit the last approved or filed GSTR-3B before the month carried forward; Post the set-off posts the journal and the challan's payment.

- **Rule 37** looks at purchase entries and expense bills at the GSTIN's locations. A bill counts as paid by what
  reached the supplier and the TDS deducted from it, by an advance set against it, and lowered by debit notes and the
  supplier's credit notes.
- **4(A)(5)** is never below nil: a head where 2B's credit notes take more than its invoices give shows nil, and the
  rest goes to 4(B)(2) with rule 37's reversals. The net credit is the same.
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
  `gst_interest`, indirect expenses, made the first time it is needed). With reversals but no due date or no rate for
  some days, the return says so (`interest_due_date_missing`, `interest_rate_missing`).

**GSTR-2B** (Accounts › Input credit check) matches the imported file to the GSTIN's bills: purchase entries received
at its locations, expense bills billed to them, and branch invoices another GSTIN of the company issued to it. A branch
invoice counts once its goods were received, with the tax on what arrived, as the receipt booked it, so the receiving
GSTIN claims its input tax in 4(A)(5) once the sender's GSTR-1 shows it. A bill is looked for while the month's return
may still claim it under section 16(4): the limit is read from the RS-GST rule set by the supplier's invoice date (30
November after the bill's financial year, under the entry in force), or the day the GSTIN's GSTR-9 of that year was marked filed, if
earlier; the last return that can claim it is the last period over before that day — October for a monthly filer,
the July–September quarter under QRMP. How far back bills are read comes from the same rule. Bills are matched by
supplier, number and GST financial year, since a supplier's numbers need only be unique within a year. A bill whose line an
earlier month's 2B accepted is not looked for again. One recorded as kept pending, or rejected (recorded so, or by
default because 2B marks its credit not available), stays open: the portal carries a pending line to a later 2B, and
the supplier amends a rejected one. An amended invoice (2B's B2BA section) is read like any other invoice and matched
to our bill by its own number or by the number it amends, so a bill rejected and then amended is claimed. A
supplier's credit note on a bill whose credit was never claimed (its line rejected, kept pending or never in a 2B)
starts as rejected, since it would take back credit never claimed: the note is tied to its bill by our debit note it
settled (the settlement's reference) or by the credit notes recorded on an expense bill. Whatever is recorded for a
note stays.

**GSTR-9** sets the year's filed returns beside the books. Table 6's books side is the input credit the books took:
purchase entries with credit, expense bills' claimable tax less their credit notes, branch invoices received, and
reverse charge, each at the GSTIN's locations.

## Law values as dated rule data

Every GST law value the returns use is an entry of the RS-GST rule set (Settings › Accounts templates), read by the
date the law tests; a change in law is a new dated entry, never a code change:

| Entry                     | Read by                     | Used for                                                        |
| ------------------------- | --------------------------- | --------------------------------------------------------------- |
| `itc_claim_deadline`      | the supplier's invoice date | section 16(4): the bills 2B looks for, the look-back            |
| `credit_note_deadline`    | the original invoice's date | section 34(2): a credit note's `deadline`                       |
| `itc_unpaid_days`         | the bill's date             | rule 37's reversal month                                        |
| `non_gst_goods`           | the bill's date             | table 5's non-GST column (untaxed lines only)                   |
| `gst_rate`                | the bill's date             | `GET /admin/accounts/gst/rates?on=`: the rates a line can carry |
| `b2cl_invoice_limit`      | the invoice's date          | GSTR-1 table 5 (B2CL)                                           |
| `iff_month_limit`         | the month                   | IFF's `iff_over_limit`                                          |
| `pmt06_fixed_sum_percent` | the month                   | PMT-06 by fixed sum                                             |

The purchase entry and expense bill forms offer the rates in force on the supplier's bill date, plus any rate a
saved line already holds; saving a purchase line with a rate not in force that day is refused
(`gst_rate_not_in_force`, naming the rates that would work; core `rateNotInForce`).

With no entry in force the return says so instead of guessing (`b2cl_limit_missing`, `iff_limit_missing`,
`pmt06_share_missing`), and a time limit with no entry is not applied. The annual GSTR-9 can be marked filed (under its
year's last month); its filing day ends the year's credit when it comes before 30 November.

The GST financial year (April to March under the entry in force) is the RS-YEARS rule set's
`gst_financial_year_start`: s.16(4) and s.34(2) count from its end, GSTR-9 and GSTR-4 are prepared for its last month,
and bills are matched within it. A return for a year no entry gives is refused (`gst_year_not_in_rules`).

## A bill booked late

A bill dated in a month whose GSTR-3B is filed posts on its true day with its input tax on **GST input awaiting claim**; a second voucher (`<key>:claim`) moves the tax to the input ledgers on the first day of the first unfiled month ([Late documents](./periods-and-locks.md#late-documents)). That voucher's month is the return the credit belongs to, whatever the bill's own date. `LateInputClaims` (`apps/api/src/gst/late-input-claims.ts`) reads the standing claims from the waiting ledger's own lines, and every reader uses it:

- **GSTR-3B.** The claims dated in the period add to table 4A(5) (`lateClaims`), for a bill inside the window section 16(4) still allows by the bill's own date. The quarter's return adds its months' claims.
- **2B.** A bill claimed this way claims nothing through 2B in any month (`claimFrom2b(rows, claimedLate)`), on the 2B page and in the return, so its credit counts once.
- **GSTR-9.** The year's credit by month counts the bill on its claim's day.
- **Credit lost.** The bill reads as claimed in the month of its claim voucher.

A filed month is not worked out again, so the credit never lands there. A claim turned round by its bill's cancel does not count.

## Undoing a return's postings

**Undo the postings** on a return whose set-off, challan payment, composition tax or ISD distribution is posted (`POST /admin/accounts/gst/returns/:id/postings/undo`, `accounts.post`, with a reason, over the draft's version) turns every standing entry round and clears the draft's vouchers and challan, so the return can be posted again; the next posting's keys carry the draft's `postingRun`. It is refused once the return is marked filed (`gst_postings_filed`: a filed return is corrected in the next return), while the quarter's GSTR-3B has set off a PMT-06 deposit (`gst_deposit_used`), and while a bank line is matched to the challan's payment (`undo_bank_matched`).

## Credit lost under section 16(4)

Credit the books took on a bill is lost when the bill was never claimed in a GSTR-3B filed by the day its claim ended
(`itc_claim_deadline` by the supplier's invoice date, or the GSTR-9 of its GST year if filed earlier), or was claimed in
a GSTR-3B filed after that day. `GET /admin/accounts/gst/lapsed-credit?gstRegistrationId=&year=` lists such purchase
entries and expense bills (claimable tax only) at the GSTIN's locations, from the books start or for one GST year,
with the day the claim ended, why (`not_claimed`, `claimed_late`), the return period and filing day of a late claim,
and each year's total. A claim is read from the GSTIN's imported 2Bs (the first month an accepted line matched the
bill) and the filing of that period's GSTR-3B; a bill booked late is claimed in the month of its claim voucher.

`POST /admin/accounts/gst/lapsed-credit` writes one bill's lost credit off, once (a second call gives the same
journal): debit "Input tax not claimable (time-barred)" (role `input_tax_time_barred`, indirect expenses), credit the
Input IGST, CGST and SGST heads at the bill's location, dated the day the credit was lost when that month is open for
input tax, else the first day of the first open month after it. Refusals: `gst_lapse_unknown` (the bill's credit is not
lost), `gst_lapse_no_open_month`. The write-off always goes to that expense ledger; a purchase's lost credit is not
added to the stock's cost.

## Approving in period order

A GSTIN's GSTR-1, GSTR-3B, CMP-08 and GSTR-6 are approved in period order: a period is refused
(`gst_earlier_period_unapproved:<month>`) while an earlier period of the same return is neither approved nor marked
filed, counted from the month the books start; drafts can always be prepared and checked. Mark filed follows the same
order (`gst_earlier_period_unfiled:<month>`).

The return pages, the returns list and the Mark filed pop-up say both refusals in words: the earlier period is named by
its month, with what to do next (open that return, finish it, then come back to this one). `gstProblem` in
`gst-returns-page.ts` holds the refusals that have their own words; `gstProblemWords` writes the sentence. A refusal
outside that list reads "That didn't go through. Try again."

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
  cover the whole quarter.
- **PMT-06** is worked out by self-assessment (the month's own tax less its credit, its GSTR-3B worked out but not
  filed) or by fixed sum (the rule's share of the last quarter's cash, 35% under the entry in force, or all of the last month's when that
  quarter was filed monthly), rounded up to a rupee per head. Post the payment puts the deposit in the GST electronic cash ledger
  (a ledger playing `gst_cash_ledger`, made the first time it is needed).
- **GSTR-3B for the quarter** adds the three months' books (with the blocked reverse-charge tax taken back in 4(B)(1)
  and table 5's inward supplies) and pays each head's cash from the quarter's deposits first; the challan pays the
  rest. Like a monthly 3B it uses first the credit the last approved or filed 3B carried forward and lowers each head
  by the output tax that 3B carried below nil; with no earlier 3B, the credit the books brought in when they started
  in one of the quarter's months.

Filing a quarterly GSTR-1 or GSTR-3B locks all three months.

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

A filing stores the months it covers (`months`), so a quarterly return locks all three.

## Limitations

- Table 5.1's interest is a suggestion on the whole of rule 37's reversals; how much of the credit was used (rule
  88B) is not worked out. A late claim found in the lost-credit list is not reversed in a GSTR-3B by itself.
- A supplier's credit note that no debit note or expense bill names is not tied to a bill; check it by hand.
- An amended invoice of a bill whose original line was already accepted finds no open bill and shows as only in 2B;
  a change in its tax is entered by hand. Amended notes (2B's CDNRA) are not read.
- A bill posted after its last claim month (section 16(4)) still books its input tax; the lost-credit list finds it
  and its write-off moves the tax out of the input ledgers.
- A location in another State with no registration of its own is not refused: its documents go under the home
  registration ([Which GSTIN a location belongs to](#which-gstin-a-location-belongs-to)).

## API

| Method | Path                                         | Does                                                                             |
| ------ | -------------------------------------------- | -------------------------------------------------------------------------------- |
| GET    | `/admin/accounts/gst/returns/calendar`       | A GSTIN's returns with due dates and status                                      |
| GET    | `/admin/accounts/gst/rates`                  | The GST rates in force on a day (`on`), or every rate RS-GST lists               |
| GET    | `/admin/accounts/gst/hsn-rates`              | RS-HSN-RATES' entries in force on a day (`on`): a bill line's default rate       |
| POST   | `/admin/accounts/gst/returns`                | Prepare (or prepare again) a return; `pmt06Method`, `inward6a` where they apply  |
| GET    | `/admin/accounts/gst/returns/:id`            | One return                                                                       |
| POST   | `/admin/accounts/gst/returns/:id/step`       | Mark checked, or approve                                                         |
| POST   | `/admin/accounts/gst/returns/:id/set-off`    | Post GSTR-3B's set-off and challan, PMT-06's deposit or CMP-08's tax and payment |
| POST   | `/admin/accounts/gst/returns/:id/distribute` | Post an approved GSTR-6's distribution                                           |
| GET    | `/admin/accounts/gst/lapsed-credit`          | Credit lost under s.16(4) by GSTIN and GST year (`year` optional)                |
| POST   | `/admin/accounts/gst/lapsed-credit`          | Write one bill's lost credit off (once)                                          |
| POST   | `/admin/accounts/gst-filings`                | Enter a filed return's ARN (locks its months)                                    |

A GST return is a figure of the whole company: the calendar, preparing, the steps, the set-off and distribution, the
annual return, GST by month, the input credit check and the lost-credit list open only for people who have every
location (`403 location_out_of_scope`; [the place guard](../backend/security-and-identity.md)). The two rate reads are
rule data and open with `purchase.index` or `accounts.index`.
