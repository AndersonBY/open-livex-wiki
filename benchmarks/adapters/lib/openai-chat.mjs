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
  const apiMode = (process.env.OLW_EVAL_API_MODE || "chat").trim().toLowerCase();
  if (apiMode !== "chat" && apiMode !== "responses") {
    throw new Error(`Invalid OLW_EVAL_API_MODE="${apiMode}". Expected "chat" or "responses".`);
  }
  const reasoningEffort = (process.env.OLW_EVAL_REASONING_EFFORT || "low").trim().toLowerCase();
  if (!apiBase || !apiKey || !model) {
    throw new Error(
      "Missing LLM API config. Set OLW_EVAL_API_BASE (or OPENAI_BASE_URL), OLW_EVAL_API_KEY (or OPENAI_API_KEY), and OLW_EVAL_MODEL (or --model).",
    );
  }
  return { apiBase: apiBase.replace(/\/+$/, ""), apiKey, model, apiMode, reasoningEffort };
}

async function fetchJsonWithRetry(url, headers, body) {
  let lastError;
  for (let attempt = 1; attempt <= 5; attempt++) {
    try {
      const res = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(90_000),
      });
      if (res.status === 429 || res.status >= 500) {
        const retryAfterRaw = res.headers.get("retry-after");
        const retryAfterSec = retryAfterRaw ? Number(retryAfterRaw) : Number.NaN;
        const waitMs = Number.isFinite(retryAfterSec)
          ? Math.min(35_000, Math.max(1500, retryAfterSec * 1000))
          : Math.min(30_000, 2000 * attempt * attempt);
        const detail = (await res.text()).slice(0, 300);
        lastError = new Error(`HTTP ${res.status}: ${detail}`);
        if (attempt < 5) {
          await new Promise((r) => setTimeout(r, waitMs));
          continue;
        }
        throw lastError;
      }
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
      }
      return await res.json();
    } catch (err) {
      lastError = err;
      if (attempt < 5) {
        await new Promise((r) => setTimeout(r, 1500 * attempt));
      }
    }
  }
  throw lastError ?? new Error("LLM request failed");
}

function toResponsesTools(chatTools) {
  return (chatTools ?? []).map((t) => {
    if (t?.type === "function" && t.function) {
      return {
        type: "function",
        name: t.function.name,
        description: t.function.description ?? "",
        parameters: t.function.parameters ?? { type: "object", properties: {} },
      };
    }
    return t;
  });
}

function extractResponsesText(outputItems) {
  const parts = [];
  for (const item of outputItems ?? []) {
    if (item?.type === "message" && Array.isArray(item.content)) {
      for (const block of item.content) {
        if (typeof block?.text === "string") {
          parts.push(block.text);
        }
      }
    }
  }
  return parts.join("\n").trim();
}

export async function runAgentLoop({
  systemPrompt,
  userPrompt,
  tools,
  executeTool,
  model: requestedModel,
  maxTurns = 10,
}) {
  const { apiBase, apiKey, model, apiMode, reasoningEffort } = resolveApiConfig(requestedModel);
  const envMaxTurns = Number(process.env.OLW_EVAL_MAX_TURNS ?? "");
  const effectiveMaxTurns =
    Number.isInteger(envMaxTurns) && envMaxTurns >= 2 && envMaxTurns <= 30 ? envMaxTurns : maxTurns;
  const visionFlag = (process.env.OLW_EVAL_VISION ?? "").trim().toLowerCase();
  const visionEnabled =
    visionFlag === "true" || visionFlag === "1"
      ? true
      : visionFlag === "false" || visionFlag === "0"
        ? false
        : apiMode === "responses";
  const sessionHeader = process.env.OLW_EVAL_SESSION_HEADER?.trim();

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

  if (apiMode === "responses") {
    const url = `${apiBase}/responses`;
    const responsesTools = toResponsesTools(tools);
    const input = [{ role: "user", content: userPrompt }];

    for (let turn = 1; turn <= effectiveMaxTurns; turn++) {
      const forceFinal = turn === effectiveMaxTurns;
      if (forceFinal) {
        input.push({
          role: "user",
          content:
            "Tool budget reached. Based strictly on the verified evidence already retrieved above, output ONLY the final valid JSON object requested (no markdown fences, no commentary).",
        });
      }

      const headers = {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
        "api-key": apiKey,
      };
      if (sessionHeader) {
        headers[sessionHeader] = crypto.randomUUID();
      }

      const body = {
        model,
        instructions: systemPrompt,
        input,
        max_output_tokens: 4096,
        ...(reasoningEffort ? { reasoning: { effort: reasoningEffort } } : {}),
        ...(forceFinal ? {} : { tools: responsesTools, tool_choice: "auto" }),
      };

      const data = await fetchJsonWithRetry(url, headers, body);

      const usage = data.usage ?? {};
      promptTokens += Number(usage.input_tokens ?? usage.prompt_tokens ?? 0);
      completionTokens += Number(usage.output_tokens ?? usage.completion_tokens ?? 0);
      cachedTokens += Number(
        usage.input_tokens_details?.cached_tokens ??
          usage.prompt_tokens_details?.cached_tokens ??
          0,
      );

      const outputItems = Array.isArray(data.output) ? data.output : [];
      const fcalls = outputItems.filter((item) => item?.type === "function_call");

      if (fcalls.length === 0 || forceFinal) {
        finalText =
          typeof data.output_text === "string" && data.output_text.trim()
            ? data.output_text
            : extractResponsesText(outputItems);
        break;
      }

      for (const item of outputItems) {
        input.push(item);
      }

      for (const call of fcalls) {
        toolCalls += 1;
        const fnName = call.name ?? "";
        let parsedArgs = {};
        try {
          parsedArgs = call.arguments ? JSON.parse(call.arguments) : {};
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
        const isMultimodal =
          toolOut &&
          typeof toolOut === "object" &&
          toolOut.__olwMultimodal === true &&
          Array.isArray(toolOut.images);
        const rawText = isMultimodal
          ? String(toolOut.text ?? "")
          : typeof toolOut === "string"
            ? toolOut
            : JSON.stringify(toolOut);
        const bounded =
          rawText.length > 12_000 ? `${rawText.slice(0, 12_000)}\n...[truncated]` : rawText;
        const images = isMultimodal ? toolOut.images.slice(0, 4) : [];
        const bytes = Buffer.byteLength(bounded, "utf8");
        returnedBytes += bytes;
        transcript.push({
          turn,
          tool: fnName,
          args: parsedArgs,
          returnedBytes: bytes,
          ...(images.length > 0 ? { imageCount: images.length } : {}),
          latencyMs: Math.round(callMs * 100) / 100,
          ...(isError ? { isError: true } : {}),
        });
        const outputPayload =
          images.length > 0 && visionEnabled
            ? [
                { type: "input_text", text: bounded },
                ...images.map((img) => ({
                  type: "input_image",
                  image_url: `data:${img.mimeType || "image/png"};base64,${img.data}`,
                })),
              ]
            : images.length > 0
              ? `${bounded}\n[Note: ${images.length} rendered page image(s) omitted because vision input is disabled for this text-only model.]`
              : bounded;
        input.push({
          type: "function_call_output",
          call_id: call.call_id,
          output: outputPayload,
        });
      }
    }
  } else {
    const url = `${apiBase}/chat/completions`;
    const messages = [
      { role: "system", content: systemPrompt },
      { role: "user", content: userPrompt },
    ];

    for (let turn = 1; turn <= effectiveMaxTurns; turn++) {
      const forceFinal = turn === effectiveMaxTurns;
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

      const data = await fetchJsonWithRetry(url, headers, body);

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

      const pendingImages = [];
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
        const isMultimodal =
          toolOut &&
          typeof toolOut === "object" &&
          toolOut.__olwMultimodal === true &&
          Array.isArray(toolOut.images);
        const rawText = isMultimodal
          ? String(toolOut.text ?? "")
          : typeof toolOut === "string"
            ? toolOut
            : JSON.stringify(toolOut);
        const bounded =
          rawText.length > 12_000 ? `${rawText.slice(0, 12_000)}\n...[truncated]` : rawText;
        const images = isMultimodal ? toolOut.images.slice(0, 4) : [];
        const bytes = Buffer.byteLength(bounded, "utf8");
        returnedBytes += bytes;
        transcript.push({
          turn,
          tool: fnName,
          args: parsedArgs,
          returnedBytes: bytes,
          ...(images.length > 0 ? { imageCount: images.length } : {}),
          latencyMs: Math.round(callMs * 100) / 100,
          ...(isError ? { isError: true } : {}),
        });
        messages.push({
          role: "tool",
          tool_call_id: call.id,
          content:
            images.length > 0 && !visionEnabled
              ? `${bounded}\n[Note: ${images.length} rendered page image(s) omitted because vision input is disabled for this text-only model.]`
              : bounded,
        });
        if (images.length > 0 && visionEnabled) {
          for (const img of images) {
            pendingImages.push(img);
          }
        }
      }
      if (pendingImages.length > 0) {
        messages.push({
          role: "user",
          content: [
            { type: "text", text: "Rendered PDF page image(s) from the preceding tool call:" },
            ...pendingImages.map((img) => ({
              type: "image_url",
              image_url: { url: `data:${img.mimeType || "image/png"};base64,${img.data}` },
            })),
          ],
        });
      }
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
