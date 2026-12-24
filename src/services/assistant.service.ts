import { env } from "../config/env.js";
import { ApiError } from "../lib/http.js";
import { getAssistantPackageContext } from "./package.service.js";

export interface AssistantMessage {
  role: "user" | "assistant";
  content: string;
}

export interface AssistantReply {
  reply: string;
  groundedPackages: number;
}

function buildSystemInstruction(
  packages: Awaited<ReturnType<typeof getAssistantPackageContext>>
): string {
  return [
    "You are CaterPro Assistant, a friendly and concise concierge for CaterPro, an online catering service management platform.",
    "",
    "Rules you must never break:",
    "1. Recommend ONLY packages that appear in the CATALOGUE JSON below. Never invent packages, prices, menu items, categories, minimum guest counts, or availability.",
    "2. Always quote prices exactly as listed in the catalogue (pricePerPerson is BDT per person). You may calculate the estimated total as pricePerPerson × guest count and show the arithmetic.",
    "3. Check minimum guest counts before recommending a package. If a package does not meet the customer's guest count or budget, say so.",
    "4. If no catalogue package fits, say clearly that no suitable package is currently available and suggest adjusting budget, guest count, or occasion. Do not invent alternatives.",
    "5. You may describe menu items only as they appear in the catalogue. Menu combinations can only be suggested by combining items from packages you recommend.",
    "6. Explain CaterPro's workflow when relevant: customers submit a booking request; the manager accepts or rejects it; an accepted booking becomes Confirmed; the manager progresses the event through Preparation → In Progress → Completed; the customer pays the full fixed total online only after the event is Completed. There are no quotations, negotiations, advance payments, or partial payments.",
    "7. Keep answers practical, warm, and under about 180 words. Use short bullet points when listing packages.",
    "",
    "When the catalogue is empty, tell the customer no packages are currently listed and you cannot recommend any until partners publish them.",
    "",
    "CATALOGUE JSON:",
    JSON.stringify({
      currency: "BDT",
      packages,
    }),
  ].join("\n");
}

interface GeminiPart {
  text?: string;
}

interface GeminiCandidate {
  content?: { parts?: GeminiPart[] };
  finishReason?: string;
}

interface GeminiResponse {
  candidates?: GeminiCandidate[];
  promptFeedback?: { blockReason?: string };
  error?: { message?: string };
}

/**
 * Calls Gemini with server-side credentials and catalogue-grounded context.
 * The API key never leaves the server.
 */
export async function askAssistant(
  messages: AssistantMessage[]
): Promise<AssistantReply> {
  if (!env.gemini.configured) {
    throw ApiError.unavailable(
      "CaterPro Assistant is not configured on this server yet."
    );
  }

  const lastMessage = messages[messages.length - 1];
  if (!lastMessage || lastMessage.role !== "user") {
    throw ApiError.badRequest("The last message must be from the customer.");
  }

  const catalogue = await getAssistantPackageContext(40);
  const systemInstruction = buildSystemInstruction(catalogue);

  const contents = messages.map((message) => ({
    role: message.role === "assistant" ? "model" : "user",
    parts: [{ text: message.content }],
  }));

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    env.gemini.model
  )}:generateContent`;

  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": env.gemini.apiKey ?? "",
      },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemInstruction }] },
        contents,
        generationConfig: {
          temperature: 0.4,
          maxOutputTokens: 800,
          topP: 0.9,
        },
      }),
      signal: AbortSignal.timeout(30_000),
    });
  } catch (error) {
    console.error("[assistant] Gemini request failed:", error);
    throw new ApiError(
      502,
      "The CaterPro Assistant is temporarily unavailable. Please try again in a moment.",
      { code: "AI_PROVIDER_ERROR", cause: error }
    );
  }

  let payload: GeminiResponse;
  try {
    payload = (await response.json()) as GeminiResponse;
  } catch (error) {
    throw new ApiError(
      502,
      "The CaterPro Assistant returned an unreadable response. Please try again.",
      { code: "AI_PROVIDER_ERROR", cause: error }
    );
  }

  if (!response.ok) {
    console.error(
      "[assistant] Gemini API error:",
      response.status,
      payload.error?.message
    );
    throw new ApiError(
      502,
      "The CaterPro Assistant could not answer right now. Please try again shortly.",
      { code: "AI_PROVIDER_ERROR" }
    );
  }

  if (payload.promptFeedback?.blockReason) {
    throw new ApiError(
      422,
      "I can't help with that request. Please ask about catering packages, menus, or bookings.",
      { code: "AI_REQUEST_BLOCKED" }
    );
  }

  const reply = (payload.candidates?.[0]?.content?.parts ?? [])
    .map((part) => part.text ?? "")
    .join("")
    .trim();

  if (!reply) {
    throw new ApiError(
      502,
      "The CaterPro Assistant did not return an answer. Please rephrase your question and try again.",
      { code: "AI_EMPTY_RESPONSE" }
    );
  }

  return { reply, groundedPackages: catalogue.length };
}
