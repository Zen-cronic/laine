// Embedding provider switch. EMBEDDINGS_PROVIDER:
//   ollama  (default) — nomic-embed-text, 768-dim, local dev
//   bedrock           — Amazon Titan Text Embeddings V2, 1024-dim (deploy target)
//   mock              — deterministic hash vectors, 768-dim: plumbing tests only,
//                       NOT semantic (recall order is meaningless under mock)
// Embed failures degrade to null; callers stay honest instead of failing.
const PROVIDER = process.env.EMBEDDINGS_PROVIDER ?? "ollama";
const OLLAMA_URL = process.env.OLLAMA_URL ?? "http://localhost:11434";

export const EMBEDDING_DIM = PROVIDER === "bedrock" ? 1024 : 768;

async function embedOllama(text: string): Promise<number[] | null> {
  try {
    const res = await fetch(`${OLLAMA_URL}/api/embeddings`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "nomic-embed-text", prompt: text }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return null;
    const { embedding } = (await res.json()) as { embedding?: number[] };
    return embedding?.length === EMBEDDING_DIM ? embedding : null;
  } catch {
    return null;
  }
}

async function embedBedrock(text: string): Promise<number[] | null> {
  try {
    // Lazy import: @ai-sdk/amazon-bedrock reads AWS_* env credentials at call time.
    const { bedrock } = await import("@ai-sdk/amazon-bedrock");
    const { embed } = await import("ai");
    const { embedding } = await embed({
      model: bedrock.textEmbeddingModel("amazon.titan-embed-text-v2:0"),
      value: text,
      abortSignal: AbortSignal.timeout(15_000),
    });
    return embedding.length === EMBEDDING_DIM ? embedding : null;
  } catch {
    return null;
  }
}

function embedMock(text: string): number[] {
  // FNV-ish rolling hash → unit-norm pseudo-vector. Deterministic per text.
  const v = new Array<number>(EMBEDDING_DIM).fill(0);
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h = Math.imul(h ^ text.charCodeAt(i), 16777619);
    v[Math.abs(h) % EMBEDDING_DIM] += ((h >>> 8) % 1000) / 1000 - 0.5;
  }
  const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
  return v.map((x) => x / norm);
}

export async function embed(text: string): Promise<number[] | null> {
  if (PROVIDER === "mock") return embedMock(text);
  if (PROVIDER === "bedrock") return embedBedrock(text);
  return embedOllama(text);
}

export const toVectorLiteral = (v: number[]) => `[${v.join(",")}]`;
