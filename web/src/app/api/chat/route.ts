import { anthropic } from "@ai-sdk/anthropic";
import {
  convertToModelMessages,
  createUIMessageStream,
  createUIMessageStreamResponse,
  stepCountIs,
  streamText,
  toUIMessageStream,
} from "ai";
import type { RegenUIMessage } from "../../../ai/types";
import { ensureSession, saveMessages } from "../../../server/memory";
import { buildTools, SYSTEM_PROMPT } from "../../../server/tools";

export const maxDuration = 120;

export async function POST(req: Request) {
  const { messages, sessionId: requestedSession, operator } = (await req.json()) as {
    messages: RegenUIMessage[];
    sessionId?: string;
    operator?: string;
  };
  // The operator is the human this session belongs to. Personal memory is scoped
  // to them; institutional memory is shared across every operator.
  const who = typeof operator === "string" && operator.trim() ? operator.trim().slice(0, 60) : "Dispatcher A";
  const sessionId = await ensureSession(requestedSession, { operator: who });

  const stream = createUIMessageStream<RegenUIMessage>({
    originalMessages: messages,
    onEnd: async ({ messages: finalMessages }) => {
      // The transcript IS the app state: data-map parts ride along in JSONB, so
      // a reload rebuilds both the conversation and the map from CockroachDB.
      await saveMessages(sessionId, finalMessages);
    },
    execute: async ({ writer }) => {
      if (!process.env.ANTHROPIC_API_KEY) {
        const id = crypto.randomUUID();
        writer.write({ type: "text-start", id });
        writer.write({
          type: "text-delta",
          id,
          delta: "ANTHROPIC_API_KEY is not set — the agent cannot run. Add it to web/.env.local and restart.",
        });
        writer.write({ type: "text-end", id });
        return;
      }
      const tools = buildTools(writer, { sessionId, operator: who });
      const result = streamText({
        model: anthropic("claude-sonnet-5"),
        system: SYSTEM_PROMPT,
        messages: await convertToModelMessages(messages),
        tools,
        stopWhen: stepCountIs(10),
      });
      writer.merge(toUIMessageStream({ stream: result.stream, tools }));
    },
  });

  return createUIMessageStreamResponse({ stream });
}
