import {
  SemanticJudgeAdapter,
  SemanticRuleEvalRequest,
  SemanticRuleEvalResponse,
} from "./judge";

export type LocalSlmProvider = "ollama" | "openai";

export interface LocalSlmJudgeOptions {
  /** Base URL of local inference server (e.g. http://127.0.0.1:11434 for Ollama) */
  baseUrl: string;
  /** Model identifier (e.g. qwen2.5-coder:3b, gemma3:4b) */
  model: string;
  provider?: LocalSlmProvider;
  apiKey?: string;
  timeoutMs?: number;
  maxCodeChars?: number;
  /** Optional custom fetch implementation for unit testing / custom transport */
  fetchFn?: typeof fetch;
}

const JUDGMENT_JSON_SCHEMA = {
  type: "object",
  properties: {
    status: { type: "string", enum: ["PASS", "FAIL", "UNCERTAIN"] },
    confidence: { type: "number" },
    noul_violation_probability: { type: "number" },
    reason: { type: "string" },
  },
  required: ["status", "confidence", "noul_violation_probability", "reason"],
};

function clamp01(n: number, fallback: number): number {
  if (typeof n !== "number" || Number.isNaN(n)) return fallback;
  return Math.max(0, Math.min(1, Number(n.toFixed(3))));
}

export function parseTypedJudgmentJson(rawText: string): SemanticRuleEvalResponse | null {
  const trimmed = rawText.trim();
  const jsonStart = trimmed.indexOf("{");
  const jsonEnd = trimmed.lastIndexOf("}");
  if (jsonStart === -1 || jsonEnd === -1 || jsonEnd <= jsonStart) return null;

  try {
    const parsed = JSON.parse(trimmed.slice(jsonStart, jsonEnd + 1)) as Record<string, unknown>;
    const status = parsed.status;
    if (status !== "PASS" && status !== "FAIL" && status !== "UNCERTAIN") return null;

    const confidence = clamp01(Number(parsed.confidence), status === "UNCERTAIN" ? 0.5 : 0.8);
    const noul = clamp01(
      Number(parsed.noul_violation_probability),
      status === "PASS" ? 0.1 : status === "FAIL" ? 0.9 : 0.55
    );
    const reason =
      typeof parsed.reason === "string" && parsed.reason.trim().length > 0
        ? parsed.reason.trim().slice(0, 240)
        : `Local SLM returned ${status}`;

    return {
      status,
      confidence,
      noul_violation_probability: noul,
      reason,
    };
  } catch {
    return null;
  }
}

function buildJudgmentMessages(
  req: SemanticRuleEvalRequest,
  maxCodeChars: number
): Array<{ role: "system" | "user"; content: string }> {
  const codeChunks: string[] = [];
  let budget = maxCodeChars;
  for (const [file, content] of Object.entries(req.relatedFileContents)) {
    if (budget <= 0) break;
    const slice = content.slice(0, budget);
    codeChunks.push(`--- FILE: ${file} ---\n${slice}`);
    budget -= slice.length;
  }

  return [
    {
      role: "system",
      content:
        "You are a strict, fast System-1 code verification judge. Do NOT write prose or markdown. " +
        "Return ONLY a JSON object matching: " +
        '{"status":"PASS"|"FAIL"|"UNCERTAIN","confidence":0..1,"noul_violation_probability":0..1,"reason":"short 1-sentence justification"}. ' +
        "Mark PASS only if the code clearly implements the semantic acceptance criterion; FAIL if violated or omitted; UNCERTAIN if insufficient evidence.",
    },
    {
      role: "user",
      content: [
        `Task: [${req.task.task_id}] ${req.task.title}`,
        `Semantic Rule (${req.criterion.criterion_id}): ${req.criterion.description}`,
        "",
        "Implementation Evidence:",
        codeChunks.length > 0 ? codeChunks.join("\n\n") : "(no implementation files found)",
      ].join("\n"),
    },
  ];
}

/**
 * Tier 3 Self-Hosted Local SLM Semantic Judge Adapter (No external SaaS / Jev API required).
 * Connects to Ollama (/api/chat with structured JSON schema) or any OpenAI-compatible local server
 * (vLLM, llama.cpp, LM Studio) ONLY for tasks escalated by Tier 1/2 (`ESCALATE_SEMANTIC_JUDGE`).
 */
export class LocalSlmJudgeAdapter implements SemanticJudgeAdapter {
  public readonly name: string;
  private readonly baseUrl: string;
  private readonly model: string;
  private readonly provider: LocalSlmProvider;
  private readonly apiKey?: string;
  private readonly timeoutMs: number;
  private readonly maxCodeChars: number;
  private readonly fetchFn: typeof fetch;

  constructor(options: LocalSlmJudgeOptions) {
    this.provider = options.provider ?? "ollama";
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.model = options.model;
    this.apiKey = options.apiKey;
    this.timeoutMs = options.timeoutMs ?? 8000;
    this.maxCodeChars = options.maxCodeChars ?? 8000;
    this.fetchFn = options.fetchFn ?? globalThis.fetch;
    this.name = `local-slm:${this.provider}/${this.model}`;
  }

  async evaluateSemanticRule(
    req: SemanticRuleEvalRequest
  ): Promise<SemanticRuleEvalResponse> {
    const messages = buildJudgmentMessages(req, this.maxCodeChars);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const isOllama = this.provider === "ollama";
      const endpoint = isOllama
        ? `${this.baseUrl}/api/chat`
        : `${this.baseUrl}/v1/chat/completions`;

      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (this.apiKey) headers["Authorization"] = `Bearer ${this.apiKey}`;

      const payload = isOllama
        ? {
            model: this.model,
            stream: false,
            options: { temperature: 0 },
            format: JUDGMENT_JSON_SCHEMA,
            messages,
          }
        : {
            model: this.model,
            temperature: 0,
            response_format: { type: "json_object" },
            messages,
          };

      const res = await this.fetchFn(endpoint, {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
        signal: controller.signal,
      });

      if (!res.ok) {
        return {
          status: "UNCERTAIN",
          confidence: 0.5,
          noul_violation_probability: 0.55,
          reason: `로컬 SLM HTTP ${res.status} 응답 — 안전 폴백(에스컬레이션 유지)`,
        };
      }

      const data = (await res.json()) as Record<string, unknown>;
      let content = "";
      if (isOllama) {
        const msg = data.message as Record<string, unknown> | undefined;
        content = typeof msg?.content === "string" ? msg.content : "";
      } else {
        const choices = data.choices as Array<Record<string, unknown>> | undefined;
        const msg = choices?.[0]?.message as Record<string, unknown> | undefined;
        content = typeof msg?.content === "string" ? msg.content : "";
      }

      const parsed = parseTypedJudgmentJson(content);
      if (!parsed) {
        return {
          status: "UNCERTAIN",
          confidence: 0.5,
          noul_violation_probability: 0.55,
          reason: "로컬 SLM 응답 JSON 스키마 파싱 실패 — 안전 폴백",
        };
      }

      return parsed;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        status: "UNCERTAIN",
        confidence: 0.5,
        noul_violation_probability: 0.55,
        reason: `로컬 SLM 연결 불가(${msg}) — 정적 판단 폴백 유지`,
      };
    } finally {
      clearTimeout(timer);
    }
  }
}
