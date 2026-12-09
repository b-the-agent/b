import { defineAgent } from "eve";

// Started only by the on_satellite tool, which picks the machine this helper runs on.
export default defineAgent({
  description: "Works on one of b's Satellites as root.",
  tool: false,
  model: "zai/glm-5.3",
});
