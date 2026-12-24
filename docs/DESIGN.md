# Sourcingo design rules

These rules keep every screen consistent. Every change follows them, including the hourly check-and-fix runs.

## One idea per screen
- **Home** answers "what needs me today". The day header with its ring comes first, then one To do queue, ordered red first.
  The queue holds one block per order: the order's name once, then each job as one line with its own small button.
  Nothing else goes on Home but Your approvals for the owner, money for the owner and Accounts, and the Tidy up list;
  overviews live on Orders and Reports.
- **Your approvals** (owner only, above To do) holds everything only the owner can clear: factory POs sent for approval and
  emails from unknown senders. Each line says what it is, who asked and how long it has waited, with Approve and Send back
  right there. These never also show in To do. The Home menu item counts them. A PO the owner can't approve yet says why
  (`blockerLine()` in `src/lib/factory-kyc.ts`, with the missing items, from `po_approve_blocker()`); when only the factory's
  details are missing it has Send back, Add details and Approve, which approves with them pending (the owner's go-ahead for
  that factory, `release_factory_po_pending`, 0153), and the team's To do gets an amber "Owner can't approve" line with the same missing items.
- A note that tags me (order Notes tab) is a To do line in its order's block, amber, with Reply, until I reply on that order or tap Done.
- **Weekly buyer updates** (Buyers > Weekly updates): every buyer with an open order hears from us once a week. Built by
  `buyerWeek()` in `src/lib/buyer-week.ts` from what the buyer's own page shows, never more. Home keeps one line in This week
  until all are sent; a PO past its ship date says "N days past the ship date" in red on the buyer's page and in the update, until a new date is set; the buyer's page opens with "What moved this week" (only POs where something moved).
- **Your styles** (buyer page, after its POs): every style the buyer ordered, one row per style and colour, with approved samples
  and final QC. Order again becomes an inquiry (`buyer_reorder`, `inquiries.reorder_of`) due today for that order's merchandiser.
- **QC reports** (menu > QC reports, `/qc-reports`): Quality writes a sample comment sheet or an inline, midline, final or
  re-check inspection report from the order's QC tab or New > Write a QC report. Each is a QC check saved in one go by
  `record_qc_report` (numbered SG-SCS / SG-QIR, PDF and photos on the check, defects per class in the defect list). AQL plans
  and the suggested result come only from `src/lib/inspection.ts`; the PDFs share `src/lib/report-pdf.ts`. A buyer's copy
  never shows the factory's name, its representative or the fabric figures.
- **Add POs from a sheet** (Orders > Add from a sheet): pasted rows or a CSV become one order per buyer and PO, read by
  `readSheet()` in `src/lib/po-sheet.ts`; every problem names its row, and only clean POs are added, each through `saveOrder`.
- **A buyer's details and papers** (Buyers > a buyer): legal name, addresses, tax numbers, people, terms, export parties and
  papers, taken when the buyer is added. What counts as complete comes only from `profileItems()` in `src/lib/buyer-profile.ts`;
  invoices, export papers and shipments show the gaps (`BuyerGaps`) and never block. The buyer fills in its own from its page.
- **A lead's own page**: an open inquiry from someone not yet a buyer has "Make their page" (`make_buyer_from_inquiry`), which
  adds the buyer, gives the asker a person link, and moves the ask onto their buyer page.
- **Calendar** (a tab beside To do) answers "what is coming". One block per day that has something on it; late work stays on To do.
- Red means the ship date will be missed. A step past its target while the ship date still holds is amber ("needs an update").
- **Orders** answers "where is everything". On a computer it is a board with one column per stage; on a phone it is a list of cards.
- **An order** answers "where is this order, and what do I do next". The hero, then the journey card with one next step, then one work area at a time.

## One source of truth for an order's state
- The stage (Factory, Plan, PO, Make, Final QC, Ship) and the single next step come from `journey()` in `src/lib/journey.ts`.
  Never work out "what's next" again on a screen: add the rule to `journey()` and to `journey.test.ts`.
- Days to ship come from `shipClock()`, and the order-page area a stage opens comes from `areaOf()`, both in the same file.
- **Style by style** (`src/lib/style-track.ts`): each style gets its own stage and next step from `journey()` run on that style
  alone, so a style waiting for a factory never holds back styles already being made. `orderFromStyles()` gives the order its one
  next step: the order's own when red, else a style that is behind. When a late style takes the lead, the order's own step to
  get a factory PO out (pick the factory, Start production, approve) stays on the journey card as `also`, with its button, and
  every factory whose PO isn't out has Start production on its header in Styles: a PO step is never only inside a closed box
  (SO-0018, 24 Dec 2026). A style may ship on its own date (`order_lines.ship_date`,
  empty = the PO's); its plan works back from it. Orders has three tabs: By order, By style (`/orders/styles`), By factory
  (`/orders/factories`), all drawn with `StyleRows` (`src/components/style-rows.tsx`).
- **Production lots** (`supabase/migrations/0149_production_lots.sql`, `src/lib/lots.ts`): a buyer wants 500 pcs made in two
  lots, so the style is split (order page > the style > Split into lots, `SplitLots`). A lot is a style of its own named
  "<style> Lot <n>" (`order_lines.lot_group`, `lot_no`, `lot_base`), so every style-by-style screen, the factory PO, the
  factory's page and the buyer's page work lot by lot with nothing drawn twice. `split_line` keeps what was recorded on the
  first lot and copies the plan to the rest; `join_lots` puts them back while the later lots have nothing recorded. Never
  build a second lot model beside this; where the buyer's own style name matters use `lot_base` / `baseStyle()`.
- **PPM before cutting** (`supabase/migrations/0150_ppm.sql`, `src/lib/ppm.ts`): after the PP sample is approved, the orders
  team or Quality holds the pre-production meeting with the factory (order page > Record the PPM, `/orders/<id>/ppm`): who came,
  the 15-point checklist (Agreed / Needs action / Not needed), actions with owner and date, photos, and "Cleared to cut" or
  "Cut after the actions". Saved in one go by `record_ppm` with its numbered minutes (SG-PPM-YYYY-NNNN, `ppm-pdf.ts`).
  `ppm_cut_blocker()` alone decides whether cutting may be marked done; `cutHold()` / `ppmState()` say the same on screen, the
  next step (`journey()`), Home and the style sheet show it with its fix link, and the factory sees its meetings and ticks its
  own actions on its page. Fabric, waived styles (cutting due before 7 Dec 2026) and styles past cutting need none. A lot
  carries its style's PPM. Buyers see none of it.
- **A step marked done carries photos of the work.** The factory's updates and Quality's visits always did; the team's done dates
  now go through `mark_steps_done` with photos in the style's folder (`step_proofs`), which the buyer sees beside the factory's.
  Final QC is exempt: its check has its own photos.
- **One factory bill, several orders** (`supabase/migrations/0152_one_bill_many_orders.sql`): a factory bill may be recorded
  on dispatches of several orders, each holding its own styles' share. `record_purchase` alone refuses the slips (the same style
  twice on a bill, another bill date, shares above the bill's Tally total); the order page checks Tally against all shares
  (`dispatch_tally_bills` gives `taken` and `shares`). Bills to pay reads the bill once from Tally, so it is never owed twice.
- **Factory details and papers** (`supabase/migrations/0135_factory_kyc.sql`): `factory_gaps()` alone decides what a factory still
  owes and "Ready for POs". Missing details never stop the team sending a PO for approval (0153, Dheeraj 24 Dec 2026); the owner
  approves it once they are in, or approves it with them pending, which is the acceptance below. Add factory takes every detail;
  the factory page and the factory's own panel show `FactoryKycCard`, and Ask the factory sends its link with the missing list.
  Only the owner can accept a factory with them pending (`accept_factory_pending`, `supabase/migrations/0151_factory_kyc_waiver.sql`):
  15 days in an emergency or until they are in, with a reason. Then `factory_kyc_blocker()` lets its POs through, the missing
  list stays on every screen, Home keeps a line until they are in (amber in the last 3 days), and the words come only from
  `src/lib/factory-waiver.ts` (`KycWaiver` draws it). It never waives the factory's email or the audit gate.
- **Factory onboarding and audits** (`supabase/migrations/0146_factory_audits.sql`): form > audit > owner approval >
  agreement > Ready for POs. The checklist, its critical points and the suggested result come only from `auditResult()` in
  `src/lib/factory-audit.ts` (the database recounts with the same 27 points); the stage on Factories > Onboarding comes only
  from `pipelineStage()` in `src/lib/factory-pipeline.ts`. Audit photos are taken in the app with the phone's location and
  time, never from EXIF. The owner decides under Your approvals; `factory_audit_blocker()` stops POs on a Not approved audit,
  on one still waiting with a Not approved recommendation or a critical No, and above the trial cap. An owner-approved audit
  is the factory's verification visit. The factory sees only its result and corrective actions; buyers see none of it.
- **Every blocker says why, who fixes it and where** (`src/lib/blocker-fix.ts`): each sentence the database stops a
  factory PO with gets its fix link from `fixFor()`, on the order's next step (`journey()` groups carry `blocker` and
  `fix`), the Start production sheet, the PO page, Orders, Home and Your approvals. A PO sent for approval that can't be
  approved never reads as plain "waiting". A new blocker sentence gets its line in `fixFor()` and its test.
- **The PO email never promises what isn't happening** (`src/lib/po-mail.ts`): `mailStall()` decides when an approved
  PO's email or follow-ups have stopped (3 or 6 working hours, Mon-Sat 9-21 IST); the PO page and Home then say so and
  offer the PO link on WhatsApp. A factory's reply waiting for an answer is a To do line too.
- **Details that look wrong** (`src/lib/factory-checks.ts`): the team's own inbox as a factory email, an email, mobile or
  GSTIN shared by two factories, terms under 7 days, a branch as the bank name, one file as two papers or another
  factory's paper. Shown on the factory page, the PO page and Your approvals; they never block and never change data.
- **A date's year is checked** (`oddYear()` in `src/lib/format.ts`): a picker takes any year from a keyboard, so every save of a
  step, QC, ship or factory date refuses a year before 2020 or more than five years ahead and says which year looks wrong.
- **A draft kept on the phone belongs to one thing** (a style's report, a factory's audit): its key names that thing, an
  untouched form is never a draft, and a restored draft says so with Start again.
- **E-way bill only when the law asks** (`docs/EWAY-BILL.md`): the database clears a lot's e-way bill step when its invoice with
  GST is not above the limit for where it goes (`dispatch_eway_rule`, limits in `companies.eway_rules`, owner edits them on Goods).
  Screens explain it with `src/lib/eway.ts` and never decide it again.

## Who sees what
- `docs/ACCESS.md` is the access table, and the database holds every line of it (row-level security and guarded functions).
- Anything about buyers (real names, contacts, messages, buyer emails, inquiries, selling prices, Dispatch) needs the
  **Buyer details** switch: `can(me, "buyers")` on screen, `can_see_buyers()` in the database. Without it a buyer shows
  by its code. A new screen or function about buyers follows both, and the access table gets the new line.
- Recording QC (checks, photos, defect lists, QC reports) needs the **QC** switch: `canRecordQc(me)` on screen,
  `can_record_qc()` in the database. Owner and Quality have it; anyone else only when the owner ticks it on Team.

## Shared building blocks (`src/components/order-ui.tsx`)
- `ShipClock`: days to ship as one big number (`lg` on the order page, `sm` on cards).
- `StageMeter`: six short bars, one per stage, coloured by the next step's tone.
- `PhotoStack`: style photos, shown only when at least one exists.
- `Ring`: progress that fills as work gets done.
- `PhotoViewer` (`src/components/photo-viewer.tsx`, mounted once in the root layout): every photo opens in a pop-up on the
  same page, never a new tab. A link to a picture or an `<img data-zoom>` opens it by itself; wrap a set in `data-photos`
  to swipe through them and give each a `data-caption` (style, step, date, who). `data-no-zoom` opts out.
Use these instead of drawing a new version on a screen. A new pattern that more than one screen needs goes here first.

## Look
- Neutral greys carry the interface. Indigo (`--accent`) marks what you can act on. Red, amber and green only ever mean late,
  needs attention, and done. No other colours.
- Colours come from the tokens at the top of `src/app/globals.css`, so dark mode works by itself. Never write a raw colour in a component.
- Type: Inter. Page titles 30px (25px on a phone), section titles 16px, body 14px, details 12 to 13px. Numbers use `num` (tabular).
- One primary button per area. Everything else is a plain button or a link.
- Every page opens the same way: the section's tabs first (`PageTabs` style, `.seg.page-tabs`), then the title (`.head h1`,
  30px / 25px on a phone) with one line saying what the page is for, and the page's actions on the right of the title
  (`.head-acts`, primary last). A main action never sits lower down the page or inside a list.
- Numbers at the top of a page are one metric strip (`.kpis` / `.kpi`): a muted label with a dot that carries the tone,
  the number, one small line under it. Only a late number is red. Don't draw tiles or counters of another shape.
- A row of view switches (`.seg`) is as wide as its words, never stretched across the page.
- Show a chip only when it tells someone something they need now (late, at risk, waiting on them). No "not done yet" chips.
- Help text lives in a closed `<details>` at the end of its section, never above the work.

## Phone first
- Every screen is checked at 390px wide. Primary buttons are full width and at least 44px tall.
- Nothing scrolls sideways except the tab bars.
- A page someone's role can't open sends them on with `?denied=1`, and `DeniedNote` says so once. Never a silent redirect.

## Before shipping any screen change
1. `node e2e/shot.mjs <role> <path> /tmp/x --screens 2`, again with `--desk`, and once with `--dark`. Look at every image.
2. Ask: is the next step obvious? Is there anything here nobody needs right now? Would it look at home in Linear or Stripe?
3. `e2e/run.sh` must report no problems.

## Public website (`src/app/(site)`)
- sourcingo.in (a separate site, not in this repo) is Sourcingo's public face; Dheeraj chose to keep it (28 Nov 2026).
  These pages are for links from there and are never indexed: `robots.ts` disallows everything, the sitemap is empty.
- Visitors who aren't signed in get the website at `/` (the proxy shows `/welcome`); the team still gets Orders there.
  Pages: home, How it works, Quality, For factories, Request a costing, Privacy, and one page per product (`/make/<slug>`,
  content in `src/lib/site-products.ts`). Their paths are listed in `src/lib/site.ts`.
- Same tokens and Inter as the app, on a reading scale: display 58/48/40px (38/34/29 on a phone), lede 19px, body 16px.
- Photos: only real ones, from `public/site` through `Photo` in `parts.tsx` (WebP, about 1200px wide). Never a photo that shows a factory name, sign or logo, and never another brand's product shoot.
  Styles live in `src/app/(site)/site.css` and are prefixed `site-`. The block-print motif (`PrintPattern`) is the only decoration.
- Every claim is true today. No made-up numbers, customers or testimonials. Buyers never see factory names.
  The Guarantee shows only when the owner has switched it on (`site_facts()`). So does Our record (`/record`, PDF at
  `/record/pdf`): only `kitStats()` from `src/lib/record.ts`, never a number typed in or a rate on too few cases.
- The two forms call `site_ask_costing` and `site_join_factory`: a costing ask becomes an inquiry due today (Home, Inquiries,
  morning brief); a factory ask waits on Factories > Asked to join and on Home.
