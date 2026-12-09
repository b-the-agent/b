import { defineDynamic, defineMcpClientConnection } from "eve/connections";
import { offloadContent } from "eve/tools";

import { isOwner, ownerApproval } from "../lib/owner";

// Observe holds Atom's logs, traces, errors, and metrics for every team. Owner-only.
export default defineDynamic((ctx) => {
  if (!isOwner(ctx.session.auth.current)) return null;
  return defineMcpClientConnection({
    url: "https://atom-observe-mcp--raygen.onamp.dev/mcp",
    description:
      "Observe, the logs and monitoring for Atom: server logs, traces and waterfalls, error groups (and marking them fixed, " +
      "ignored, or reopened), devices' logs and spans, metrics, per-operation latency, and read-only SQL over spans, logs, metrics, and errors.",
    instanceKey: "observe-raygen",
    protocolVersionDiscovery: false,
    auth: {
      getToken: async () => {
        const token = process.env.OBSERVE_MCP_TOKEN;
        if (!token) throw new Error("Observe isn't configured (OBSERVE_MCP_TOKEN is missing).");
        return { token };
      },
    },
    approval: ownerApproval(),
    toolCall: { toModelOutput: offloadContent() },
  });
});
