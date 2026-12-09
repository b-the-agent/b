import { defineDynamic, defineMcpClientConnection } from "eve/connections";
import { offloadContent } from "eve/tools";

import { isOwner, ownerApproval } from "../lib/owner";

// Atom, raygen's IoT device cloud. Owner-only: guests never see these tools.
export default defineDynamic((ctx) => {
  if (!isOwner(ctx.session.auth.current)) return null;
  return defineMcpClientConnection({
    url: "https://atom.raygen.dev/mcp",
    description:
      "Atom, your owner's IoT device cloud: devices, variables, functions, device commands, vitals, telemetry, events, " +
      "ledgers, fleets, firmware, OTA updates and rollouts, dashboards, connectors, webhooks, API tokens, members, and the team.",
    instanceKey: "atom-raygen",
    protocolVersionDiscovery: false,
    auth: {
      getToken: async () => {
        const token = process.env.ATOM_API_TOKEN;
        if (!token) throw new Error("Atom isn't configured (ATOM_API_TOKEN is missing).");
        return { token };
      },
    },
    // call_api is marked destructive because it can reach any route; plain reads run freely.
    approval: ownerApproval(
      ({ toolName, toolInput }) =>
        toolName.endsWith("__call_api") && String(toolInput?.method ?? "").toUpperCase() === "GET",
    ),
    toolCall: { toModelOutput: offloadContent() },
  });
});
