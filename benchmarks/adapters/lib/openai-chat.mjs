import crypto from "node:crypto";
import process from "node:process";

export function extractJsonObject(text) {
  if (!text) return null;
  const trimmed = text.trim();
  const stripped = trimmed.startsWith("```")
    ? trimmed.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "")
    : trimmed;
  try {
    const obj = JSON.parse(stripped);
    if (obj && typeof obj === "object" && !Array.isArray(obj)) return obj;
  } catch {
    // Fall through to first JSON object scan
  }
  const start = stripped.indexOf("{");
  const end = stripped.lastIndexOf("}");
  if (start !== -1 && end > start) {
    try {
      const obj = JSON.parse(stripped.slice(start, end + 1));
      if (obj && typeof obj === "object" && !Array.isArray(obj)) return obj;
    } catch {
      return null;
    }
  }
  return null;
}

export function resolveApiConfig(requestedModel) {
  const apiBase = (
    process.env.OLW_EVAL_API_BASE ||
    process.env.OPENAI_BASE_URL ||
    ""
  ).trim();
  const apiKey = (
    process.env.OLW_EVAL_API_KEY ||
    process.env.OPENAI_API_KEY ||
    ""
  ).trim();
  const model = (
    requestedModel ||
    process.env.OLW_EVAL_MODEL ||
    process.env.OPENAI_MODEL ||
    ""
  ).trim();
  if (!apiBase || !apiKey || !model) {
    throw new Error(
      "Missing LLM API config. Set OLW_EVAL_API_BASE (or OPENAI_BASE_URL), OLW_EVAL_API_KEY (or OPENAI_API_KEY), and OLW_EVAL_MODEL (or --model).",
    );
  }
  return { apiBase: apiBase.replace(/\/+$/, ""), apiKey, model };
}

export async function runAgentLoop({
  systemPrompt,
  userPrompt,
  tools,
  executeTool,
  model: requestedModel,
  maxTurns = 10,
}) {
  const { apiBase, apiKey, model } = resolveApiConfig(requestedModel);
  const url = `${apiBase}/chat/completions`;
  const sessionHeader = process.env.OLW_EVAL_SESSION_HEADER?.trim();

  const messages = [
    { role: "system", content: systemPrompt },
    { role: "user", content: userPrompt },
  ];

  let promptTokens = 0;
  let completionTokens = 0;
  let cachedTokens = 0;
  let toolCalls = 0;
  let toolErrors = 0;
  let toolLatencyMs = 0;
  let returnedBytes = 0;
  let finalText = "";
  const transcript = [];
  const t0 = performance.now();

  for (let turn = 1; turn <= maxTurns; turn++) {
    const forceFinal = turn === maxTurns;
    if (forceFinal) {
      messages.push({
        role: "user",
        content:
          "Tool budget reached. Based strictly on the verified evidence already retrieved above, output ONLY the final valid JSON object requested (no markdown fences, no commentary).",
      });
    }
    const headers = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    };
    if (sessionHeader) {
      headers[sessionHeader] = crypto.randomUUID();
    }

    const body = {
      model,
      messages,
      temperature: 0,
      max_tokens: 4096,
      stream: false,
      ...(forceFinal ? {} : { tools, tool_choice: "auto" }),
    };

    let data;
    let lastError;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const res = await fetch(url, {
          method: "POST",
          headers,
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(90_000),
        });
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
        }
        data = await res.json();
        break;
      } catch (err) {
        lastError = err;
        await new Promise((r) => setTimeout(r, 1200 * attempt));
      }
    }
    if (!data) {
      throw lastError ?? new Error("LLM request failed");
    }

    const usage = data.usage ?? {};
    promptTokens += Number(usage.prompt_tokens ?? 0);
    completionTokens += Number(usage.completion_tokens ?? 0);
    cachedTokens += Number(
      usage.prompt_cache_hit_tokens ?? usage.prompt_tokens_details?.cached_tokens ?? 0,
    );

    const msg = data.choices?.[0]?.message ?? {};
    const tcalls = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];

    if (tcalls.length === 0 || forceFinal) {
      finalText = typeof msg.content === "string" ? msg.content : "";
      break;
    }

    const assistantMsg = {
      role: "assistant",
      content: typeof msg.content === "string" ? msg.content : "",
      tool_calls: tcalls,
      ...(msg.reasoning_content !== undefined ? { reasoning_content: msg.reasoning_content } : {}),
    };
    messages.push(assistantMsg);

    for (const call of tcalls) {
      toolCalls += 1;
      const fnName = call.function?.name ?? "";
      let parsedArgs = {};
      try {
        parsedArgs = call.function?.arguments ? JSON.parse(call.function.arguments) : {};
      } catch {
        parsedArgs = {};
      }
      const tt0 = performance.now();
      let toolOut;
      let isError = false;
      try {
        toolOut = await executeTool(fnName, parsedArgs);
      } catch (err) {
        isError = true;
        toolErrors += 1;
        toolOut = JSON.stringify({
          error: err instanceof Error ? err.message : String(err),
        });
      }
      const callMs = performance.now() - tt0;
      toolLatencyMs += callMs;
      const strOut = typeof toolOut === "string" ? toolOut : JSON.stringify(toolOut);
      const bounded = strOut.length > 12_000 ? `${strOut.slice(0, 12_000)}\n...[truncated]` : strOut;
      const bytes = Buffer.byteLength(bounded, "utf8");
      returnedBytes += bytes;
      transcript.push({
        turn,
        tool: fnName,
        args: parsedArgs,
        returnedBytes: bytes,
        latencyMs: Math.round(callMs * 100) / 100,
        ...(isError ? { isError: true } : {}),
      });
      messages.push({
        role: "tool",
        tool_call_id: call.id,
        content: bounded,
      });
    }
  }

  const parsed = extractJsonObject(finalText) ?? {};
  const citedBytes = Buffer.byteLength(JSON.stringify(parsed), "utf8");
  return {
    ...(Array.isArray(parsed.values) ? { values: parsed.values } : {}),
    ...(Array.isArray(parsed.predictedItems) ? { predictedItems: parsed.predictedItems } : {}),
    ...(Array.isArray(parsed.citations) ? { citations: parsed.citations } : {}),
    ...(parsed.decision === "fast_path" || parsed.decision === "escalate_to_agent"
      ? { decision: parsed.decision }
      : {}),
    ...(Array.isArray(parsed.missingTargets) ? { missingTargets: parsed.missingTargets } : {}),
    ...(typeof parsed.adoptedPendingItems === "boolean"
      ? { adoptedPendingItems: parsed.adoptedPendingItems }
      : {}),
    ...(typeof parsed.answerText === "string"
      ? { answerText: parsed.answerText }
      : { answerText: finalText }),
    transcript,
    metrics: {
      latencyMs: performance.now() - t0,
      toolLatencyMs,
      promptTokens,
      completionTokens,
      cachedTokens,
      toolCalls,
      toolErrors,
      returnedBytes,
      citedBytes: Math.min(citedBytes, Math.max(citedBytes, returnedBytes)),
    },
  };
}
