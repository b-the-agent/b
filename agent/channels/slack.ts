import { createSlackAdapter } from "@chat-adapter/slack";
import { createPostgresState } from "@chat-adapter/state-pg";
import { connectSlackAdapter } from "@vercel/connect/chat";
import type { Message, Thread } from "chat";
import { chatSdkChannel, messageContentOf } from "eve/channels/chat-sdk";

// The Slack user who owns b. Everyone else is a guest.
const ownerId = process.env.B_OWNER_SLACK_ID;

function slackAuth(userId: string | undefined) {
  return {
    authenticator: "slack",
    principalType: "user" as const,
    principalId: userId ?? "unknown",
    attributes: { role: userId && userId === ownerId ? "owner" : "guest" },
  };
}

export const { bot, channel, send, respond } = chatSdkChannel({
  userName: "b",
  // Served at /eve/v1/slack, where Vercel Connect forwards Slack events.
  adapters: {
    slack: createSlackAdapter({
      ...connectSlackAdapter("slack/b"),
      // Set explicitly so b always recognizes its own messages, even if looking itself up fails.
      botUserId: process.env.B_SLACK_BOT_USER_ID,
    }),
  },
  // Reads POSTGRES_URL from the Neon integration.
  state: createPostgresState(),
  resolveInputAuth: (event) => slackAuth(event.user?.userId),
});

const RESET = /^\s*\/?reset\s*$/i;

async function handle(thread: Thread<{ sessionId?: string }>, message: Message) {
  // Never answer bots, including b itself, so two bots can't talk to each other forever.
  if (message.author.isMe || message.author.isBot === true) return;
  if (RESET.test(message.text) && message.author.userId === ownerId) return reset(thread);
  const delivery = await send(messageContentOf(message), {
    thread,
    auth: slackAuth(message.author.userId),
    idempotencyKey: message.id,
  });
  await thread.setState({ sessionId: delivery.sessionId });
}

// Ends this thread's eve session, so the next message starts with no history.
async function reset(thread: Thread<{ sessionId?: string }>) {
  let sessionId = (await thread.state)?.sessionId;
  if (!sessionId) {
    // respond() never creates a session, so this only finds one that already owns the thread.
    sessionId = await respond([{ interactionId: "b-reset-probe", optionId: "none" }], { thread })
      .then((delivery) => delivery.sessionId)
      .catch(() => undefined);
  }
  if (sessionId) {
    const { sessions } = await import("eve/server");
    await sessions.end(sessionId, { reason: "owner reset" }).catch(() => undefined);
  }
  await thread.setState({ sessionId: undefined });
  await thread.post("ok, clean slate. i don't remember anything from before this.");
}

// New mentions and first DMs subscribe the thread, so replies there reach b without another mention.
bot.onNewMention(async (thread, message) => {
  await thread.subscribe();
  await handle(thread, message);
});

bot.onSubscribedMessage(handle);

// Button clicks on cards b drew with show_card reach b as a message. eve handles its own eve_input: buttons.
bot.onAction(async (event) => {
  if (event.actionId.startsWith("eve_input:") || !event.thread || event.user.isBot === true) return;
  const value = event.value ? ` with value "${event.value}"` : "";
  await send(`[clicked the "${event.actionId}" button${value} on your card]`, {
    thread: event.thread.toJSON(),
    auth: slackAuth(event.user.userId),
  });
});

export default channel;
