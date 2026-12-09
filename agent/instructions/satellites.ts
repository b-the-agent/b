import { defineDynamic, defineInstructions } from "eve/instructions";

// Tells b which Satellites it has, in the owner's sessions only.
export default defineDynamic(async (ctx) => {
  if (ctx.session.auth.current?.attributes.role !== "owner") return null;
  const { listSatellites } = await import("../lib/satellites.js");
  const sats = await listSatellites();
  const list = sats.length
    ? sats
        .map((s) => `- ${s.name}: ${s.info.hostname}, ${s.info.arch}, networks ${s.info.subnets.join(", ") || "none"}${s.info.docker ? ", docker" : ""}${s.info.labels.length ? `, labels ${s.info.labels.join(", ")}` : ""}`)
        .join("\n")
    : "None yet.";
  return defineInstructions({
    content: `# Satellites

Satellites are dedicated machines your owner gave you, with full root control. Use on_satellite to do work on one and satellite_fetch to reach devices on its network. To add one, your owner runs this as root on a fresh machine:
\`curl -fsSL https://b.raygen.dev/eve/v1/satellite/install.sh | sh -s -- --name NAME\`

Your Satellites:
${list}`,
  });
});
