import { defineDynamic, defineInstructions } from "eve/instructions";

// Tells b who it is talking to right now, from the channel's trusted auth.
export default defineDynamic((ctx) => {
  const caller = ctx.session.auth.current;
  if (caller?.authenticator !== "slack") return null;
  const role = caller.attributes.role === "owner" ? "owner" : "guest";
  return defineInstructions({
    content: `The current message is from Slack user <@${caller.principalId}>, who is your ${role}.`,
  });
});
