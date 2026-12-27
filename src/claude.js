import Anthropic from "@anthropic-ai/sdk";

// The choices in Settings, in the order a pinch goes through them.
export const MODELS = [
  { id: "claude-sonnet-5-6", name: "Sonnet", note: "Balanced, and the usual choice" },
  { id: "claude-opus-5-6", name: "Opus", note: "Smartest, at about twice the cost" },
  { id: "claude-haiku-5-5", name: "Haiku", note: "Cheapest, but more mistakes" },
];
// Searching reads thousands of words of results, so a cheaper model does that part.
const SEARCH_MODEL = "claude-haiku-5-5";

const INSTRUCTIONS = `You answer questions on smart glasses with a small screen, for someone who may be walking or talking.
Lead with the answer. Use one to three short sentences unless they ask for more.
Write plain text only: no Markdown, headings, tables or links. For steps, put each on its own line.
Questions may be dictated, so read past small transcription errors.
An attached photo shows what the wearer is looking at. If the answer isn't clear from it, say what to photograph instead.
Without a photo you cannot see anything. Say so briefly when it matters.
Use look_up when the answer may have changed since your training, such as fixtures, scores, news, weather, prices or opening times, or when they ask you to check. Otherwise answer straight away.
Answer from what look_up finds, and say so if it didn't settle the question. Leave out web addresses; the app shows the sources.`;

// "Dangerous" is for sites that would expose their own key. Here each person uses
// theirs, on their own device, so nothing has to pass through this app's server.
const connect = (apiKey) =>
  new Anthropic({ apiKey, baseURL: API_URL, dangerouslyAllowBrowser: true, timeout: 60_000, maxRetries: 1 });

// Lists models, which is free, to see whether the key works.
export const checkKey = (apiKey) => connect(apiKey).models.list({ limit: 1 });

function toClaude(m) {
  if (m.image) {
    const source = { type: "base64", media_type: "image/jpeg", data: m.image };
    return { role: m.role, content: [{ type: "image", source }, { type: "text", text: m.text }] };
  }
  // Photos aren't stored, so a chat continued later has lost its photo.
  return { role: m.role, content: (m.photo ? "[The photo for this question is no longer available.]\n" : "") + m.text };
}

// --- Looking things up

const LOOK_UP = {
  name: "look_up",
  description: "Searches the web for one current fact and returns what it found.",
  input_schema: {
    type: "object",
    properties: {
      question: { type: "string", description: "A complete question, with names, places and dates spelled out" },
    },
    required: ["question"],
  },
};
const MAX_LOOK_UPS = 2; // rounds per question

const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
const now = () =>
  `The wearer's time zone is ${timeZone}, where it is now ${new Date().toLocaleString("en-GB", {
    timeZone,
    dateStyle: "full",
    timeStyle: "short",
  })}.`;

async function lookUp(client, question, signal) {
  if (typeof question !== "string" || !question.trim()) return { text: "No question was given.", sources: [] };
  const { content } = await client.messages
    .stream(
      {
        model: SEARCH_MODEL,
        max_tokens: 2000,
        system: `Search the web once and report the facts that answer the question in one to three short sentences, with exact dates, times and numbers.
Search again only if the first results don't answer it. If they don't settle it, say so.
${now()}`,
        thinking: { type: "disabled" }, // more than twice as fast, with the same facts
        output_config: { effort: "low" },
        tools: [
          {
            type: "web_search_20260318",
            name: "web_search",
            max_uses: 2,
            allowed_callers: ["direct"], // filtering results with code was slower and cost more
            user_location: { type: "approximate", timezone: timeZone },
          },
        ],
        messages: [{ role: "user", content: question }],
      },
      { signal },
    )
    .finalMessage();
  const texts = content.filter((b) => b.type === "text");
  const sources = texts.flatMap((b) => b.citations ?? []).map((c) => new URL(c.url).hostname.replace(/^www\./, ""));
  return { text: texts.map((b) => b.text).join("") || "Nothing was found.", sources };
}

// Calls onText with each piece of the answer. Calls onSearch when Claude stops to
// look something up: anything said before that isn't part of the answer.
export async function askClaude({ apiKey, model, messages, signal, onText, onSearch }) {
  const client = connect(apiKey);
  const history = messages.map(toClaude);
  const sources = new Set();
  // Claude rejects its own earlier thinking if this changes between rounds, so read the clock once.
  const system = `${INSTRUCTIONS}\n\n${now()}`;
  for (let round = 0; ; round++) {
    const stream = client.messages.stream(
      {
        model,
        max_tokens: 4000,
        system,
        thinking: { type: "adaptive" },
        output_config: { effort: "low" },
        tools: [LOOK_UP],
        tool_choice: { type: round < MAX_LOOK_UPS ? "auto" : "none" },
        messages: history,
      },
      { signal },
    );
    stream.on("text", onText);
    const { content, stop_reason } = await stream.finalMessage();
    if (stop_reason !== "tool_use") return { why: stop_reason, sources: [...sources].slice(0, 2) };

    onSearch();
    const results = await Promise.all(
      content
        .filter((b) => b.type === "tool_use")
        .map(async ({ id, input }) => {
          try {
            const found = await lookUp(client, input.question, signal);
            for (const source of found.sources) sources.add(source);
            return { type: "tool_result", tool_use_id: id, content: found.text };
          } catch (error) {
            if (signal.aborted) throw error;
            const refused = error.status === 400 || error.status === 403;
            const hint = refused ? " Web search may be turned off in the wearer's Claude Console." : "";
            return { type: "tool_result", tool_use_id: id, content: `The search failed.${hint}`, is_error: true };
          }
        }),
    );
    history.push({ role: "assistant", content }, { role: "user", content: results });
  }
}

export function explain(error) {
  const detail = String(error?.message);
  if (/CORS/.test(detail)) return "Your Claude organization doesn't allow use from apps like this one.";
  if (/credit balance/i.test(detail)) return "Your Claude account is out of credit. Add some in the Claude Console.";
  if (error instanceof Anthropic.AuthenticationError) return "Claude didn't accept your API key.";
  if (error instanceof Anthropic.PermissionDeniedError) return "Your API key isn't allowed to do that.";
  if (error instanceof Anthropic.RateLimitError) return "Your Claude account has hit a limit. Try again later.";
  if (error instanceof Anthropic.APIConnectionError) {
    return navigator.onLine ? "Couldn't reach Claude. Try again." : "You're offline.";
  }
  if (error instanceof Anthropic.APIError) return "Claude returned an error. Try again.";
  return "Something went wrong. Try again.";
}
