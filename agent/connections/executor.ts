import { connect } from "@vercel/connect/eve";
import { defineDynamic, defineMcpClientConnection } from "eve/connections";

// Executor holds the owner's accounts and secrets, so only the owner gets it.
// The owner signs in with their own Executor account the first time b calls it.
export default defineDynamic((ctx) => {
  const caller = ctx.session.auth.current;
  if (caller?.authenticator !== "slack" || caller.attributes.role !== "owner") return null;
  return defineMcpClientConnection({
    url: "https://mcp.executor.sh/mcp",
    description:
      "Executor (executor.sh): your owner's hub of connected apps, accounts, and MCP servers. Search and call app tools, run JavaScript across apps, and build and deploy new Executor apps.",
    instanceKey: caller.principalId,
    auth: connect("mcp.executor.sh/b-executor"),
  });
});
