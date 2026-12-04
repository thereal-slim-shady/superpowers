---
name: class-action-payout-estimator
description: Use when someone wants to estimate how much money they might receive from a class action settlement. Takes a settlement name or URL and walks through the full math.
---

# Class Action Payout Estimator

## Overview

When someone wants to know "how much will I actually get?" from a class action settlement, run this skill. It researches the case, estimates the class size, applies standard attorney fee reductions, and surfaces a per-person payout estimate — all in parallel, with the math shown.

## Trigger

Use this skill when the user asks:
- "How much will I get from [case]?"
- "What's the payout for [settlement]?"
- "Is this worth filing a claim?"
- Anything that is essentially: will this be worth my time?

## Step 1 — Get the case identifier

Ask the user for one of:
- A link to the settlement website or claims administrator page
- The name of the case or company (e.g. "TikTok settlement", "Meta pixel class action")

If they already provided it in the same message, skip the ask.

## Step 2 — Run three lookups in parallel

Launch these three research threads simultaneously. Do not wait for one to finish before starting another.

### Thread A — Case identification
Use `mcp__Class_Action_App__search_cases` and/or `mcp__Class_Action_App__explain_case` to find:
- The total settlement fund amount (gross)
- The case name and court
- The claim deadline
- Any per-claim cap or tiered payout structure
- Whether claims require proof of purchase or are self-certified

If the user provided a URL, use `mcp__Class_Action_App__check_notice` to verify and extract details.

### Thread B — Class size estimation
Research the total number of potential class members. Use web search if needed.

For consumer cases, the class is typically defined as US residents who used a product/service during a date range. Find:
- The service's total US user base during that period
- Any geographic or demographic sub-filters in the class definition
- Official class size if stated in the settlement documents

Apply a **90% participation-eligibility factor** to the raw user count unless the settlement specifies otherwise. This accounts for ineligible accounts (duplicates, bots, non-US users, etc.) while keeping the estimate realistic. Do not apply a claims-rate discount — we calculate at 100% participation for a conservative floor.

### Thread C — Attorney fee math
Most settlements follow the common fund doctrine:
- **Standard attorney fee: ~20–33% of gross fund**
- **Use 20% as the default** unless the settlement documents specify a different amount

Net fund = gross fund × 0.80

If the settlement carves out separate fee awards or cy pres allocations, subtract those too.

## Step 3 — Calculate per-person payout

```
Per-person estimate = Net fund ÷ Estimated class size

Where:
  Net fund = Gross settlement fund × (1 - attorney fee rate)
  Attorney fee rate = 0.20 (default)
  Estimated class size = Raw eligible population × 0.90
```

If the settlement has a per-claim cap (e.g. "$50 per claimant"), note that the actual payout may be **the lower of** the formula result and the cap.

If the settlement has tiers (e.g. "documented loss vs. general claims"), calculate both tiers.

## Step 4 — Present the results

Show the full breakdown:

```
Settlement: [Case name]
Gross fund: $X
Attorney fees (~20%): -$Y
Net fund: $Z

Estimated eligible class members: ~N million
  (Based on: [source] × 90% eligibility factor)

Per-person estimate at 100% participation: $Z ÷ N = $[amount]
```

Then interpret it:
- Under $5: "Historically, low-dollar settlements see lower claim rates, which can push actual payouts higher — but don't count on it."
- $5–$25: "Typical range for large consumer class actions. Worth 5 minutes to file."
- Over $25: "Above average. Definitely worth filing."

Cite every source inline. Show the math. Do not hide uncertainty — if the class size is a rough estimate, say so and show the range.

## Step 5 — Ask about payout timing

After presenting the estimate, ask:

> "Do you know when this is expected to pay out? Want me to try to figure that out — the settlement approval date, any pending objections, and an estimated distribution window?"

If they say yes, search for the case's fairness hearing date, final approval status, and any distribution timeline from the claims administrator.

## Important constraints

- **Never fabricate a settlement fund amount.** If the gross fund is not found, say so explicitly and do not estimate it.
- **Always cite sources** for the class size number and the gross fund. If you used a web search result, name it.
- **Do not give legal advice.** This is an estimate. Actual payouts depend on claim rates, court approval, and distribution logistics.
- **Flag if the deadline has passed.** If the claim deadline is in the past, tell the user immediately before doing any other math.
