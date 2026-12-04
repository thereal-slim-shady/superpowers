# class-action-estimator MCP server

An MCP server that estimates per-person payouts from class action settlements.

## Tools

### `estimate_settlement_payout`
Give it a settlement URL or name. It fetches the page (if a URL), tries to extract the gross fund, and returns structured math. Pass `gross_fund_usd` and `class_size_raw` if you already have them (or found them via parallel research).

**Parameters:**
- `settlement` (required) — URL or case name
- `gross_fund_usd` — gross settlement fund in dollars
- `class_size_raw` — total eligible population; tool applies 90% eligibility factor automatically
- `attorney_fee_rate` — default `0.20`
- `per_claim_cap_usd` — cap per claimant if one exists

### `get_payout_math`
Pure math, no network. Give it numbers, get the full breakdown. Use this once you've gathered the gross fund and class size from your own research.

## How the math works

```
Net fund  = gross fund × (1 − attorney fee rate)
            default: gross × 0.80

Class size = raw eligible population × 0.90 eligibility factor
             (accounts for bots, duplicates, non-qualifying accounts)

Per person = net fund ÷ class size
             (at 100% participation — conservative floor)

If a per-claim cap exists: payout = min(per person, cap)
```

## Install

```bash
npm install
npm run build
```

## Add to Claude Desktop

```json
{
  "mcpServers": {
    "class-action-estimator": {
      "command": "node",
      "args": ["/absolute/path/to/mcp-servers/class-action-estimator/dist/index.js"]
    }
  }
}
```

## Recommended usage pattern

Claude should run these in parallel:
1. `estimate_settlement_payout` with the URL (fetches page, tries to extract fund)
2. Class Action App `search_cases` / `explain_case` (gets verified case details)
3. Web search for class size (US user count during class period)

Then call `get_payout_math` with the gathered numbers to produce the final answer.
