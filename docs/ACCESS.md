# Who sees what

Every line here is held by the database (row-level security and guarded functions), not only hidden on screen.
The owner changes a person's role and switches on Team. Four switches exist: **Money**, **Download data**,
**Buyer details** and **QC**. An **assistant merchandiser** is a Merchandiser with Buyer details switched off.

| | Owner | Manager | Merchandiser | Assistant merchandiser | Accounts | Quality | Buyer's page | Factory's page |
|---|---|---|---|---|---|---|---|---|
| Orders, styles, TNA, samples, team notes | Change | Change | Change | Change | Change | See, enter done dates | Own orders' progress | Own POs and steps |
| Split a style into production lots, join them back | Yes | Yes | Yes | Yes | Yes | No | Sees each lot | Sees each lot |
| PPM before cutting: record the meeting, tick actions, take one back (orders team only) | Yes | Yes | Yes | Yes | Yes | Record and tick (QC switch) | Nothing | Own meetings: agreed points, actions, minutes PDF; ticks its own actions |
| Buyer shown as | Name | Name | Name | Code only | Name | Code only | Itself | Never |
| Factory rate, factory POs (send for approval) | Yes | Yes | Yes | Yes | Yes | No | No | Own POs |
| Approve a factory PO | Yes | No | No | No | No | No | No | Accepts it |
| Selling price, order value, margin | Yes | Yes | Yes | No | Yes | No | No | No |
| Buyers pages, contacts, buyer links, weekly buyer updates | Yes | Yes | Yes | No | Yes | No | Own | No |
| Buyer company details and papers (GSTIN, PAN, addresses, terms, agreement) | Yes | Yes | Yes | No | Yes | No | Own (no credit limit, deposit or terms notes) | No |
| Buyer's messages on an order | Yes | Yes | Yes | No | Yes | No | Own | No |
| Buyer emails, buyer PO files, inquiries, costings, Leads, Our record | Yes | Yes | Yes | No | Yes | No | Own asks | No |
| Emails from unknown senders | Yes | No | No | No | No | No | No | No |
| Dispatch, Goods with us, challan, packing list, export papers, shipment tracking | Yes | Yes | Yes | No | Yes | No | Own shipments | No |
| E-way bill limits (Goods): see / change | Change | See | See | No | See | No | No | No |
| Guarantee claims | Decide | Decide | Decide | No | Decide | Read | Raise own | No |
| QC checks: record with photos, defect lists (switch **QC**; the rest see and comment) | Record | See | Record (Vidhi, switched on 7 Dec) | See | See | Record | Final QC photos | Own |
| QC reports (comment sheets, inspection reports, buyer's copy); writing needs the QC switch | Write | See | Write (Vidhi) | See | See | Write | No (we send the buyer's copy) | No (we send the PDF) |
| Factories, Style catalogue, Markers, Numbers report | Yes | Yes | Yes | Yes | Yes | No (Visit plan instead) | No | Own profile |
| Factory details and papers (GSTIN, PAN, bank, GST/PAN/cheque/agreement); full bank account needs Money | Change | Change | Change | Change | Change | No | No | Own, papers wait for our check |
| Factory audits (SG-FAR): write one with photos taken in the app, tick corrective actions done | Write | Write | Write | Write | See | Write | No | Own result and actions with dates only (never the score, checkpoints or remarks) |
| Decide on a factory audit (approved, with conditions and a trial cap, not approved) | Yes | No | No | No | No | No | No | No |
| Accept a factory with details or papers pending (15 days, or until they are in), extend it, take it back | Yes | See it | See it | See it | See it | No | No | No |
| Take a factory audit back (with a reason; its verification goes with it) | Yes | Its writer | Its writer | Its writer | No | Its writer | No | No |
| Factories > Onboarding (stage of every factory, days waiting, re-audits due) | Yes | Yes | Yes | Yes | Yes | No | No | No |
| Week and Team reports | Yes | Yes | No | No | No | No | No | No |
| Money: payments, bills, cheques, Tally, cash ahead (switch) | Yes | Off | Off | Off | On | No | Own invoices | Own bills |
| Download data (switch); Buyers and Inquiries sheets need Buyer details | Yes | Off | Off | Off | On | No | No | No |
| Team, Activity log, Team notes | Yes | No | No | No | No | No | No | No |

"Off" and "On" are each switch's starting point; the owner can change it for any one person. **QC** starts on for the
Owner and Quality only; the owner asked (7 Dec 2026) that among the orders team only Vidhi, the merchandiser, has it.
History follows the same lines: without Buyer details there is no history of buyer records, order lines (they carry
the selling price) or dispatches. The morning brief, the bell and the evening email use each person's own switches.

Where it is enforced: `my_perm()` / `perm_for()`, `can_see_buyers()` and `can_record_qc()` (migrations 0118, 0126 and 0147); tests in
`supabase/tests/bell_permissions.sql`, `supabase/tests/buyer_details.sql` and `supabase/tests/qc_switch.sql`; the screen crawl signs in as every role,
including the assistant (`e2e/crawl.mjs`, role `asst`), and fails if a buyer's name, a selling price or a buyer page
reaches the assistant.
