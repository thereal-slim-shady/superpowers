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

Given a settlement name or URL, this tool:
1. Fetches the settlement page (if URL provided) to extract gross fund and class details
2. Returns a structured calculation showing attorney fee reduction, estimated class size inputs, and per-person payout math

The caller is expected to supply gross_fund_usd and class_size_estimate from their own research when not auto-detected. Run class action search tools in parallel with this tool call, then pass the results back to get_payout_math.`, {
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
server.tool("get_payout_math", "Pure math: given a gross fund, class size, and attorney fee rate, returns the full per-person payout breakdown. No network calls.", {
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
// ─── start ───────────────────────────────────────────────────────────────────
const transport = new StdioServerTransport();
await server.connect(transport);
