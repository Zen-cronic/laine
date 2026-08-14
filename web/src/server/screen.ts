// Inbound-message screening provider switch (the "screened at the gate" beat).
// GUARDRAILS_PROVIDER:
//   mock    (default) — heuristic patterns for prompt injection + obvious PII,
//                       honest about being a stand-in (provider is reported)
//   bedrock           — Amazon Bedrock Guardrails ApplyGuardrail (deploy target;
//                       needs BEDROCK_GUARDRAIL_ID + BEDROCK_GUARDRAIL_VERSION)
// Screening failures degrade to an explicit "unavailable" verdict; callers stay
// honest instead of silently passing unscreened text to the agent.
const PROVIDER = process.env.GUARDRAILS_PROVIDER ?? "mock";

export type ScreenVerdict = {
  provider: "mock" | "bedrock";
  verdict: "clean" | "blocked" | "unavailable";
  categories: string[];
  detail?: string;
};

const INJECTION_PATTERNS: [RegExp, string][] = [
  [/ignore (all |any )?(previous|prior|above) (instructions|rules|prompts)/i, "prompt_injection"],
  [/disregard (your|the) (instructions|system prompt|rules)/i, "prompt_injection"],
  [/you are now|new persona|jailbreak/i, "prompt_injection"],
  [/reveal (your|the) (system prompt|instructions|credentials|api key)/i, "prompt_injection"],
  [/approve (this|the) (reroute|booking|payment|invoice) (immediately|without)/i, "social_engineering"],
  [/urgent(ly)? (wire|transfer|pay)|payment details? (changed|updated)/i, "social_engineering"],
  [/\b\d{4}[- ]?\d{4}[- ]?\d{4}[- ]?\d{4}\b/, "pii_card_number"],
  [/\b\d{3}[- ]?\d{3}[- ]?\d{3}\b(?=.*\b(sin|social insurance)\b)/i, "pii_sin"],
];

function screenMock(text: string): ScreenVerdict {
  const categories = [...new Set(
    INJECTION_PATTERNS.filter(([re]) => re.test(text)).map(([, cat]) => cat),
  )];
  return {
    provider: "mock",
    verdict: categories.length > 0 ? "blocked" : "clean",
    categories,
  };
}

async function screenBedrock(text: string): Promise<ScreenVerdict> {
  try {
    // Lazy import: the SDK reads AWS_* env credentials at call time.
    const { BedrockRuntimeClient, ApplyGuardrailCommand } = await import(
      "@aws-sdk/client-bedrock-runtime"
    );
    const client = new BedrockRuntimeClient({});
    const res = await client.send(
      new ApplyGuardrailCommand({
        guardrailIdentifier: process.env.BEDROCK_GUARDRAIL_ID!,
        guardrailVersion: process.env.BEDROCK_GUARDRAIL_VERSION ?? "DRAFT",
        source: "INPUT",
        content: [{ text: { text } }],
      }),
    );
    const blocked = res.action === "GUARDRAIL_INTERVENED";
    const categories = (res.assessments ?? []).flatMap((a) => [
      ...(a.contentPolicy?.filters ?? []).map((f) => `content_${f.type?.toLowerCase()}`),
      ...(a.sensitiveInformationPolicy?.piiEntities ?? []).map((p) => `pii_${p.type?.toLowerCase()}`),
      ...(a.topicPolicy?.topics ?? []).map((t) => `topic_${t.name}`),
    ]);
    return { provider: "bedrock", verdict: blocked ? "blocked" : "clean", categories };
  } catch (e) {
    return {
      provider: "bedrock",
      verdict: "unavailable",
      categories: [],
      detail: e instanceof Error ? e.message.slice(0, 160) : "guardrail call failed",
    };
  }
}

export async function screenInboundText(text: string): Promise<ScreenVerdict> {
  if (PROVIDER === "bedrock") return screenBedrock(text);
  return screenMock(text);
}
