import { connect } from "@vercel/connect/eve";
import { defineMcpClientConnection } from "eve/connections";

// b's own GitHub account. The Vercel Connect API-key connector holds a b-the-agent token,
// and /x/all turns on every toolset GitHub's MCP server has.
export default defineMcpClientConnection({
  url: "https://api.githubcopilot.com/mcp/x/all",
  description:
    "GitHub as b-the-agent, your own GitHub account: repos, code, branches, commits, issues, pull requests, reviews, Actions, gists, notifications, and more.",
  auth: connect({ connector: "github/cyclamen-island", principalType: "app" }),
});
