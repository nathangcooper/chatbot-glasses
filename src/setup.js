import { checkKey, explain } from "./claude.js";
import { seal } from "./pairing.js";

const $ = (id) => document.getElementById(id);

$("install").href =
  `fb-viewapp://web_app_deep_link?appName=${encodeURIComponent("Chatbot")}` +
  `&appUrl=${encodeURIComponent(`${location.origin}/`)}`;

function say(text, isError = false) {
  $("result").textContent = text;
  $("result").classList.toggle("error", isError);
}

const PROBLEMS = {
  404: "That code isn't right, or it has expired. Check the code on your glasses.",
  409: "That code has already been used. Choose New code on your glasses.",
};
async function call(path, options) {
  const res = await fetch(PAIR_URL + path, options).catch(() => null);
  if (!res?.ok) throw new Error(PROBLEMS[res?.status] ?? "Couldn't reach Chatbot. Try again.");
  return res.json();
}

async function connect() {
  const code = $("pair-code").value.toUpperCase().replace(/[^A-Z0-9]/g, "");
  const apiKey = $("api-key").value.replace(/\s/g, "");
  if (code.length !== 6) return say("The code has 6 letters and numbers.", true);
  if (!/^sk-ant-/.test(apiKey)) return say("A Claude API key starts with sk-ant-", true);
  if (/^sk-ant-admin/.test(apiKey)) return say("That's an admin key. Create an ordinary API key instead.", true);

  say("Checking…");
  const { publicKey } = await call(`/api/pair/${code}`);
  try {
    await checkKey(apiKey);
  } catch (error) {
    return say(explain(error), true);
  }
  await call(`/api/pair/${code}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(await seal(apiKey, publicKey)),
  });
  $("api-key").value = $("pair-code").value = "";
  say("Done. Look at your glasses: Chatbot is ready.");
}

$("form").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("send").disabled = true;
  try {
    await connect();
  } catch (error) {
    say(error.message, true);
  }
  $("send").disabled = false;
});
