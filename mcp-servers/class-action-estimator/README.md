# class-action-estimator MCP server

Two add-on tools for the Class Action App MCP. They need no API keys: all case data comes from the Class Action App MCP, which must be connected alongside this server.

## What the user does

They type a settlement name or paste the settlement website link. That's it.

## Tools

### `estimate_settlement_payout`: "How much could I get?"
Claude looks up the case with the Class Action App (`search_cases` / `check_notice` / `explain_case`) and, in parallel, the class size. It uses web search if it has one, otherwise the best known public figure, labeled as unverified. Then it calls this tool, which does the math:

```
1. Settlement fund                       $17,000,000
2. Lawyers take ~20%                    −$3,400,000
3. Left for the class                    $13,600,000
4. People in the class (raw)               2,000,000
5. Trim 10% (dupes/fake/ineligible)        1,800,000
6. $13,600,000 ÷ 1,800,000            =  $7.56 per person
```

It assumes 100% participation, so the result is a floor. It ends by asking:
- "Do you know when this is paying out? Want me to find out?"
- "Want me to check whether you qualify?"

### `check_eligibility`: "Do I qualify?"
Works on one case only. Claude turns the case's `whoQualifies` rules into yes/no questions, asks them all at once, then calls this tool. The verdict is one of `likely_eligible`, `check_first`, `not_eligible`, or `deadline_passed`, with next steps. Every answer ends with the sign-up link. If the user asks about other settlements, Claude sends them to the sign-up page instead of searching.

### Prompts
`estimate-payout` and `check-eligibility`: one-click starters that take a settlement name or link.

## Install

```bash
npm install
npm run build
```

Claude Desktop config:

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
