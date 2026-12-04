#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
const server = new McpServer({
    name: "class-action-estimator",
    version: "1.0.0",
});
// ─── helpers ────────────────────────────────────────────────────────────────
function formatDollars(n) {
    if (n >= 1_000_000_000)
        return `$${(n / 1_000_000_000).toFixed(2)}B`;
    if (n >= 1_000_000)
        return `$${(n / 1_000_000).toFixed(1)}M`;
    if (n >= 1_000)
        return `$${(n / 1_000).toFixed(1)}K`;
    return `$${n.toFixed(2)}`;
}
function formatCount(n) {
    if (n >= 1_000_000_000)
        return `${(n / 1_000_000_000).toFixed(2)}B`;
    if (n >= 1_000_000)
        return `${(n / 1_000_000).toFixed(1)}M`;
    if (n >= 1_000)
        return `${(n / 1_000).toFixed(0)}K`;
    return `${n}`;
}
function payoutInterpretation(perPerson) {
    if (perPerson < 1)
        return "Very low — typically not worth filing unless it takes under 2 minutes.";
    if (perPerson < 5)
        return "Low — large consumer settlements often land here. Worth 5 minutes if filing is self-certified.";
    if (perPerson < 25)
        return "Typical range for major consumer class actions. Definitely worth filing.";
    if (perPerson < 100)
        return "Above average. High priority — file this one.";
    return "Unusually high. File immediately and double-check the class definition to confirm you qualify.";
}
async function fetchPage(url) {
    const resp = await fetch(url, {
        headers: { "User-Agent": "Mozilla/5.0 (class-action-estimator/1.0)" },
        signal: AbortSignal.timeout(10_000),
    });
    if (!resp.ok)
        throw new Error(`HTTP ${resp.status} from ${url}`);
    return resp.text();
}
function extractFundFromText(text) {
    // Look for dollar amounts that look like settlement funds: $X million / $X billion
    const patterns = [
        /\$\s*([\d,]+(?:\.\d+)?)\s*billion/gi,
        /\$\s*([\d,]+(?:\.\d+)?)\s*million/gi,
        /settlement\s+fund[^$]*\$([\d,]+(?:\.\d+)?)/gi,
        /total\s+(?:settlement\s+)?(?:amount|fund)[^$]*\$([\d,]+(?:\.\d+)?)/gi,
    ];
    for (const pattern of patterns) {
        const match = pattern.exec(text);
        if (match) {
            const raw = parseFloat(match[1].replace(/,/g, ""));
            if (pattern.source.includes("billion"))
                return raw * 1_000_000_000;
            if (pattern.source.includes("million"))
                return raw * 1_000_000;
            return raw;
        }
    }
    return null;
}
// ─── tool: estimate_settlement_payout ───────────────────────────────────────
server.tool("estimate_settlement_payout", `Estimates how much an individual class member might receive from a class action settlement.

## How to use this tool — run THREE things in parallel

The moment a user asks about a settlement payout, fire all three of these simultaneously (do not wait for one before starting the next):

1. **Call this tool** with the settlement URL or name. It will attempt to auto-extract the gross fund from the page.

2. **Research the gross settlement fund** (in parallel with #1):
   - Search for "[case name] settlement amount" or "[company name] class action settlement fund"
   - Look for the press release, court approval order, or claims administrator announcement
   - The number you want is the TOTAL GROSS FUND — not per-person, not "up to", not a range
   - Reliable sources: court documents (PACER), the claims administrator's official site, major news coverage of the settlement announcement
   - If the settlement website was provided, also check its FAQ for "How much is the settlement?"

3. **Research the class size** (in parallel with #1 and #2):
   - Read the class definition carefully — it defines who qualifies (e.g., "US residents who used TikTok between Jan 2019 and Sep 2023")
   - Search for the service's total US user count during the class period: "[service] US users [year]" or "[service] monthly active users United States"
   - Reliable sources: company earnings reports, Statista, Pew Research, news coverage citing internal figures
   - If the settlement documents state an estimated class size, use that number directly
   - Otherwise use the total eligible population — do NOT apply a claims-rate discount (we calculate at 100% participation for a conservative floor)
   - Note your source explicitly

Once you have the gross fund and class size, call **get_payout_math** to do the calculation and get the formatted breakdown.

## What this tool returns

If a URL was provided, this tool fetches the page and attempts to extract the gross fund. It returns whatever it found plus warnings about what is still missing. Always proceed to gather missing values via web search rather than stopping.`, {
    settlement: z
        .string()
        .describe("Settlement website URL or case/company name (e.g. 'TikTok settlement' or 'https://tiktoksettlement.com')"),
    gross_fund_usd: z
        .number()
        .optional()
        .describe("Total gross settlement fund in USD — provide this if you already know it; otherwise the tool will attempt to extract it from the URL"),
    class_size_raw: z
        .number()
        .optional()
        .describe("Raw eligible population count (e.g. total US TikTok users during the class period). The tool applies a 90% eligibility factor automatically."),
    attorney_fee_rate: z
        .number()
        .min(0)
        .max(1)
        .optional()
        .default(0.2)
        .describe("Attorney fee rate as a decimal. Default is 0.20 (20%). Override if the settlement specifies a different rate."),
    per_claim_cap_usd: z
        .number()
        .optional()
        .describe("Per-claimant payout cap in USD, if the settlement specifies one"),
}, async ({ settlement, gross_fund_usd, class_size_raw, attorney_fee_rate = 0.2, per_claim_cap_usd, }) => {
    const result = {
        settlement_input: settlement,
        attorney_fee_rate,
        sources: [],
        warnings: [],
    };
    // ── Step 1: fetch URL if provided ──────────────────────────────────────
    let pageText = null;
    const isUrl = settlement.startsWith("http://") || settlement.startsWith("https://");
    if (isUrl) {
        try {
            pageText = await fetchPage(settlement);
            result.sources.push(settlement);
            result.page_fetch_status = "success";
        }
        catch (err) {
            result.page_fetch_status = `failed: ${err.message}`;
            result.warnings.push(`Could not fetch ${settlement} — provide gross_fund_usd manually`);
        }
    }
    // ── Step 2: extract gross fund ─────────────────────────────────────────
    let fund = gross_fund_usd ?? null;
    let fundSource = gross_fund_usd ? "caller-provided" : null;
    if (fund === null && pageText) {
        const extracted = extractFundFromText(pageText);
        if (extracted !== null) {
            fund = extracted;
            fundSource = `extracted from ${settlement}`;
        }
    }
    result.gross_fund_usd = fund;
    result.gross_fund_formatted = fund !== null ? formatDollars(fund) : null;
    result.gross_fund_source = fundSource;
    if (fund === null) {
        result.warnings.push("gross_fund_usd not found — search for the settlement announcement and pass it as gross_fund_usd");
    }
    // ── Step 3: class size with eligibility factor ─────────────────────────
    const ELIGIBILITY_FACTOR = 0.9;
    let eligibleClassSize = null;
    if (class_size_raw !== undefined) {
        eligibleClassSize = Math.round(class_size_raw * ELIGIBILITY_FACTOR);
        result.class_size_raw = class_size_raw;
        result.class_size_raw_formatted = formatCount(class_size_raw);
        result.eligibility_factor = ELIGIBILITY_FACTOR;
        result.class_size_eligible = eligibleClassSize;
        result.class_size_eligible_formatted = formatCount(eligibleClassSize);
    }
    else {
        result.warnings.push("class_size_raw not provided — research the total eligible population and pass it as class_size_raw");
    }
    // ── Step 4: math ──────────────────────────────────────────────────────
    if (fund !== null && eligibleClassSize !== null) {
        const attorneyFees = fund * attorney_fee_rate;
        const netFund = fund - attorneyFees;
        const rawPerPerson = netFund / eligibleClassSize;
        const perPerson = per_claim_cap_usd !== undefined
            ? Math.min(rawPerPerson, per_claim_cap_usd)
            : rawPerPerson;
        const cappedByLimit = per_claim_cap_usd !== undefined && rawPerPerson > per_claim_cap_usd;
        result.math = {
            gross_fund: fund,
            attorney_fee_rate,
            attorney_fees: attorneyFees,
            attorney_fees_formatted: formatDollars(attorneyFees),
            net_fund: netFund,
            net_fund_formatted: formatDollars(netFund),
            class_size_at_100pct_participation: eligibleClassSize,
            per_person_estimate: perPerson,
            per_person_formatted: formatDollars(perPerson),
            capped_by_per_claim_limit: cappedByLimit,
            per_claim_cap: per_claim_cap_usd ?? null,
        };
        result.formula = [
            `Net fund = ${formatDollars(fund)} × (1 - ${(attorney_fee_rate * 100).toFixed(0)}%) = ${formatDollars(netFund)}`,
            `Class size = ${formatCount(class_size_raw)} (raw) × ${ELIGIBILITY_FACTOR} eligibility factor = ${formatCount(eligibleClassSize)}`,
            `Per-person = ${formatDollars(netFund)} ÷ ${formatCount(eligibleClassSize)} = ${formatDollars(rawPerPerson)}`,
            ...(cappedByLimit
                ? [`Capped at per-claim limit: ${formatDollars(per_claim_cap_usd)}`]
                : []),
        ];
        result.interpretation = payoutInterpretation(perPerson);
        result.calculation_complete = true;
    }
    else {
        result.calculation_complete = false;
        result.next_steps = [
            ...(fund === null
                ? [
                    "Find the gross settlement fund: search for the settlement press release, court filing, or claims administrator announcement",
                ]
                : []),
            ...(eligibleClassSize === null
                ? [
                    "Find the class size: search for total US users/customers during the class period, then pass as class_size_raw",
                ]
                : []),
            "Call estimate_settlement_payout again with the missing values to complete the calculation",
        ];
    }
    return {
        content: [
            {
                type: "text",
                text: JSON.stringify(result, null, 2),
            },
        ],
    };
});
// ─── tool: get_payout_math ───────────────────────────────────────────────────
// Pure math tool — no network calls. Use when you already have all numbers.
server.tool("get_payout_math", `Pure math: given a gross fund, class size, and attorney fee rate, returns the full per-person payout breakdown with formatted output. No network calls.

## When to call this

Call this once you have gathered both the gross fund and class size from your parallel research. Pass everything you found and this tool returns the complete breakdown ready to show the user.

## After you get the result

Present the output to the user like this:
1. Show the case name and a one-line summary of what the settlement is about
2. Show the formula block from the result (the step-by-step math)
3. Show the final per-person estimate in large/bold text
4. Quote the interpretation line from the result
5. Cite your sources for the gross fund and class size
6. Then ask: "Do you know when this is expected to pay out? I can look up the final approval date and estimated distribution timeline if you'd like."

## Important caveats to always mention

- This is a floor estimate at 100% participation. Actual payouts are often higher because most eligible people never file.
- The actual amount depends on how many claims are filed, any objections, and the court's final approval.
- If the deadline has already passed, say so immediately and skip the rest.`, {
    gross_fund_usd: z.number().describe("Total gross settlement fund in USD"),
    class_size_raw: z
        .number()
        .describe("Raw eligible population (tool applies 90% eligibility factor automatically)"),
    attorney_fee_rate: z
        .number()
        .min(0)
        .max(1)
        .optional()
        .default(0.2)
        .describe("Attorney fee rate (default 0.20)"),
    per_claim_cap_usd: z
        .number()
        .optional()
        .describe("Per-claimant cap, if any"),
    case_name: z.string().optional().describe("Case name for display"),
}, ({ gross_fund_usd, class_size_raw, attorney_fee_rate = 0.2, per_claim_cap_usd, case_name, }) => {
    const ELIGIBILITY_FACTOR = 0.9;
    const eligibleClassSize = Math.round(class_size_raw * ELIGIBILITY_FACTOR);
    const attorneyFees = gross_fund_usd * attorney_fee_rate;
    const netFund = gross_fund_usd - attorneyFees;
    const rawPerPerson = netFund / eligibleClassSize;
    const perPerson = per_claim_cap_usd !== undefined
        ? Math.min(rawPerPerson, per_claim_cap_usd)
        : rawPerPerson;
    const cappedByLimit = per_claim_cap_usd !== undefined && rawPerPerson > per_claim_cap_usd;
    const result = {
        case_name: case_name ?? "Unknown",
        formula: [
            `Gross fund: ${formatDollars(gross_fund_usd)}`,
            `Attorney fees (${(attorney_fee_rate * 100).toFixed(0)}%): -${formatDollars(attorneyFees)}`,
            `Net fund: ${formatDollars(netFund)}`,
            ``,
            `Class size: ${formatCount(class_size_raw)} (raw) × ${ELIGIBILITY_FACTOR} = ${formatCount(eligibleClassSize)} eligible`,
            ``,
            `Per person = ${formatDollars(netFund)} ÷ ${formatCount(eligibleClassSize)} = ${formatDollars(rawPerPerson)}`,
            ...(cappedByLimit
                ? [`Capped at per-claim limit: ${formatDollars(per_claim_cap_usd)}`]
                : []),
            ``,
            `ESTIMATED PAYOUT: ${formatDollars(perPerson)}`,
        ],
        gross_fund_usd,
        attorney_fees: attorneyFees,
        net_fund: netFund,
        class_size_raw,
        class_size_eligible: eligibleClassSize,
        per_person_raw: rawPerPerson,
        per_person_estimate: perPerson,
        per_person_formatted: formatDollars(perPerson),
        capped_by_per_claim_limit: cappedByLimit,
        interpretation: payoutInterpretation(perPerson),
    };
    return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
    };
});
// ─── prompt: settlement payout workflow ─────────────────────────────────────
server.prompt("estimate-payout", "Full workflow for estimating a class action settlement payout", { settlement: z.string().describe("Settlement website URL or case/company name") }, ({ settlement }) => ({
    messages: [
        {
            role: "user",
            content: {
                type: "text",
                text: `I want to know how much I might get from this class action settlement: ${settlement}

Please:
1. Fire estimate_settlement_payout, a gross fund search, and a class size search all in parallel right now
2. Once you have the numbers, run get_payout_math to show me the full breakdown
3. Show me your sources for both the fund amount and the class size
4. Tell me whether it's worth my time to file
5. After showing the estimate, ask me if I want to know when it's paying out`,
            },
        },
    ],
}));
// ─── start ───────────────────────────────────────────────────────────────────
const transport = new StdioServerTransport();
await server.connect(transport);
