import { askClaude, explain, MODELS } from "./claude.js";
import { exportPublic, makeKeys, open } from "./pairing.js";

const $ = (id) => document.getElementById(id);
const PAGE = 360; // matches #window in style.css
const KEEP = 12;
const STORE = "chatbot-v1";

const saved = load();
let apiKey = saved.apiKey; // the wearer's own, sent only to Claude
let model = saved.model;
let messages = saved.messages;
let usedTopics = saved.usedTopics;
let page = 0;
let request = null;
let searching = false; // Claude is looking something up
let readable = ""; // the answer without its sources, for reading aloud
let movingFocus = false;
let utterance = null; // what is being read aloud now
let pairing = null; // the code being shown, while waiting for the phone
let camera = null; // the live stream, only while the camera screen is open
let photo = null; // JPEG as base64, kept until Claude has answered about it

function load() {
  let s = {};
  try {
    s = JSON.parse(localStorage.getItem(STORE)) || {};
  } catch {}
  return {
    apiKey: typeof s.apiKey === "string" ? s.apiKey : "",
    model: MODELS.find((m) => m.id === s.model) ?? MODELS[0], // a retired model falls back to the first
    messages: Array.isArray(s.messages) ? s.messages : [],
    usedTopics: Array.isArray(s.usedTopics) ? s.usedTopics : [],
  };
}
function save() {
  const kept = messages.slice(-KEEP).map(({ image, ...m }) => m); // photos are never stored
  try {
    localStorage.setItem(STORE, JSON.stringify({ apiKey, model: model.id, usedTopics, messages: kept }));
  } catch {} // Without storage it still works, until the app is closed.
}

// --- Screens and focus

const screens = ["pair", "home", "settings", "camera", "chat"];
const current = () => screens.find((s) => !$(s).hidden);

function show(name, focusId) {
  for (const s of screens) $(s).hidden = s !== name;
  $("resume").hidden = messages.length === 0;
  dropDraft();
  focus($(focusId ?? `${name}-input`));
}
function focus(el) {
  movingFocus = true; // leaving a half-typed field must not send it
  el.focus();
  movingFocus = false;
}
// Moves the highlight the way the tiles are laid out. dx or dy is 1 or -1, and the other is 0.
function move(dx, dy) {
  const items = [...$(current()).querySelectorAll(".control")].filter((el) => el.offsetParent);
  const at = items.indexOf(document.activeElement);
  if (at < 0) return focus(items[0]);
  const here = items[at].getBoundingClientRect();
  const options = items
    .map((el) => {
      const r = el.getBoundingClientRect();
      return { el, across: r.left - here.left, down: r.top - here.top };
    })
    .filter(({ across, down }) => (dy ? down * dy > 20 : Math.abs(down) <= 20 && across * dx > 0))
    .sort((a, b) => Math.abs(a.down) - Math.abs(b.down) || Math.abs(a.across) - Math.abs(b.across));
  // At the end of a row, sideways carries on to the next one, so sideways swipes alone reach every tile.
  const next = options[0]?.el ?? (dx && items[at + dx]);
  if (next) focus(next);
}

// Every other screen sits one step above home, so Back always goes home.
function step(screen) {
  if (history.state?.screen === "home") history.pushState({ screen }, "");
  else history.replaceState({ screen }, "");
}
function openChat() {
  step("chat");
  show("chat");
}
function goHome() {
  if (history.state?.screen !== "home") history.back();
  else arrive();
}
function arrive() {
  stop();
  stopCamera();
  stopPairing();
  photo = null;
  if (apiKey) show("home");
  else startPairing();
}

// --- Answer pages

const pageCount = () => Math.max(1, Math.ceil($("answer").offsetHeight / PAGE));
function drawPage() {
  page = Math.max(0, Math.min(page, pageCount() - 1));
  $("answer").style.transform = `translateY(${-page * PAGE}px)`;
  const n = pageCount();
  const pages = n > 1 ? `Page ${page + 1} of ${n}, swipe up or down` : "";
  $("status").textContent = request ? (searching ? "Searching the web…" : "Answering…") : pages;
}
function drawAnswer(text, { isError = false, sources = [] } = {}) {
  readable = text;
  $("answer").textContent = sources.length ? `${text}\n\nSource: ${sources.join(", ")}` : text;
  $("answer").classList.toggle("error", isError);
  drawPage();
}

// --- Reading aloud

function hush() {
  utterance = null;
  window.speechSynthesis?.cancel();
  $("speak").textContent = "Read aloud";
}
function speak(text) {
  hush();
  if (!window.speechSynthesis) return ($("status").textContent = "Read aloud isn't available here.");
  if (!text) return;
  const mine = (utterance = new SpeechSynthesisUtterance(text));
  mine.lang = "en-US";
  // Events from speech that was cut off can arrive after new speech has started.
  mine.onend = () => utterance === mine && hush();
  mine.onerror = () => {
    if (utterance !== mine) return;
    hush();
    $("status").textContent = "Couldn't read that aloud.";
  };
  $("speak").textContent = "Stop";
  window.speechSynthesis.speak(mine);
}

// --- Camera

const CAMERA_ERRORS = {
  NotAllowedError: "Camera not allowed. Check Developer Mode.",
  NotFoundError: "No camera found.",
  NotReadableError: "The camera is busy. Try again.",
};

function stopCamera() {
  for (const track of camera?.getTracks() ?? []) track.stop();
  camera = null;
  $("video").srcObject = null;
}

async function openCamera() {
  stop();
  stopCamera();
  photo = null;
  step("camera");
  $("video").hidden = $("live-row").hidden = false;
  $("photo").hidden = $("taken-row").hidden = true;
  $("camera-status").textContent = "Starting camera…";
  show("camera", "shoot");
  if (!navigator.mediaDevices?.getUserMedia) {
    $("camera-status").textContent = "These glasses don't offer the camera to apps yet.";
    return;
  }
  try {
    // Tall, like the glasses' camera, and sharp enough to read signs and labels.
    const video = { width: { ideal: 720 }, height: { ideal: 1280 } };
    const stream = await navigator.mediaDevices.getUserMedia({ video });
    if (current() !== "camera" || camera || photo) {
      for (const track of stream.getTracks()) track.stop(); // left while waiting for permission
      return;
    }
    camera = stream;
    $("video").srcObject = stream;
    await $("video").play();
    $("camera-status").textContent = "Look at it, then take the photo";
  } catch (error) {
    if (current() !== "camera" || photo) return;
    stopCamera();
    $("camera-status").textContent = CAMERA_ERRORS[error.name] ?? "The camera didn't start. Try again.";
  }
}

function takePhoto() {
  const video = $("video");
  if (!camera) return openCamera(); // retry after an error
  if (!video.videoWidth) return;
  const canvas = $("photo");
  const scale = Math.min(1, 1280 / Math.max(video.videoWidth, video.videoHeight));
  canvas.width = Math.round(video.videoWidth * scale);
  canvas.height = Math.round(video.videoHeight * scale);
  canvas.getContext("2d").drawImage(video, 0, 0, canvas.width, canvas.height);
  photo = canvas.toDataURL("image/jpeg", 0.8).split(",")[1];
  stopCamera();
  video.hidden = $("live-row").hidden = true;
  canvas.hidden = $("taken-row").hidden = false;
  $("camera-status").textContent = "Ask about this photo";
  focus($("describe"));
}

$("open-camera").addEventListener("click", openCamera);
$("shoot").addEventListener("click", takePhoto);
$("retake").addEventListener("click", openCamera);
$("cancel").addEventListener("click", goHome);
$("describe").addEventListener("click", () => {
  messages = [];
  ask("What am I looking at?");
});
document.addEventListener("visibilitychange", () => {
  if (!document.hidden || !camera) return;
  stopCamera();
  $("camera-status").textContent = "Camera paused. Choose Take photo to restart.";
});

// --- Asking Claude

function stop() {
  request?.abort();
  request = null;
  hush();
}

async function ask(text) {
  text = text.trim();
  if (!text) return;
  stop();
  const mine = (request = new AbortController());
  const question = { role: "user", text, ...(photo && { photo: true, image: photo }) };
  const sent = [...messages, question].slice(-KEEP);
  page = 0;
  $("question").textContent = text;
  drawAnswer("");
  openChat();

  let answer = "";
  let problem = "";
  let sources = [];
  searching = false;
  try {
    const result = await askClaude({
      apiKey,
      model: model.id,
      messages: sent,
      signal: mine.signal,
      onText: (text) => {
        if (request !== mine) return;
        searching = false;
        drawAnswer((answer += text));
      },
      onSearch: () => {
        if (request !== mine) return;
        searching = true;
        page = 0;
        drawAnswer((answer = ""));
      },
    });
    sources = result.sources;
    if (result.why === "refusal") problem = "Claude can't help with that one.";
    if (result.why === "max_tokens") answer += "… (cut short)";
  } catch (error) {
    problem = explain(error);
  }
  if (request !== mine) return;
  request = null;
  if (problem || !answer.trim()) {
    problem ||= "Claude sent an empty answer. Ask again.";
    drawAnswer([answer, problem].filter(Boolean).join("\n\n"), { isError: true });
    return;
  }
  photo = null; // it stays with its question for follow-ups in this chat
  messages = [...sent, { role: "assistant", text: answer, sources }];
  save();
  drawAnswer(answer, { sources });
}

// --- Connecting a key from the phone

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function stopPairing() {
  pairing = null;
}
async function startPairing() {
  const mine = (pairing = {});
  $("pair-code").textContent = "";
  $("pair-status").textContent = "Getting a code. This can take a minute.";
  show("pair", "new-code");
  try {
    const keys = await makeKeys();
    const res = await fetch(`${PAIR_URL}/api/pair`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ publicKey: await exportPublic(keys) }),
    });
    if (res.status === 429) {
      if (pairing === mine) $("pair-status").textContent = "Too many codes. Try again in ten minutes.";
      return;
    }
    if (!res.ok) throw new Error();
    const { code, token } = await res.json();
    if (pairing !== mine) return;
    $("pair-code").textContent = `${code.slice(0, 3)} ${code.slice(3)}`;
    $("pair-status").textContent = "Waiting for your phone…";
    await waitForKey(mine, keys, code, token);
  } catch {
    if (pairing === mine) $("pair-status").textContent = "That didn't work. Choose New code to try again.";
  }
}
async function waitForKey(mine, keys, code, token) {
  for (;;) {
    await wait(2500);
    if (pairing !== mine) return;
    if (document.hidden) continue;
    const res = await fetch(`${PAIR_URL}/api/pair/${code}/key`, { headers: { authorization: `Bearer ${token}` } }).catch(() => null);
    if (pairing !== mine) return;
    if (!res) continue; // offline for a moment
    if (res.status === 404) {
      $("pair-code").textContent = "";
      $("pair-status").textContent = "That code has expired. Choose New code.";
      return;
    }
    if (!res.ok) continue;
    const { sealed } = await res.json();
    if (!sealed) continue;
    apiKey = await open(sealed, keys);
    save();
    return goHome();
  }
}

$("pair-address").textContent = `${location.host}/setup`;
$("new-code").addEventListener("click", startPairing);
function drawModel() {
  $("model-name").textContent = `Model: ${model.name}`;
  $("model-note").textContent = model.note;
}
$("model").addEventListener("click", () => {
  model = MODELS[(MODELS.indexOf(model) + 1) % MODELS.length];
  save();
  drawModel();
});
$("open-settings").addEventListener("click", () => {
  drawModel();
  $("key-note").textContent = `Using the API key ending in ${apiKey.slice(-4)}.`;
  step("settings");
  show("settings", "settings-back");
});
$("settings-back").addEventListener("click", goHome);
$("change-key").addEventListener("click", startPairing);
$("forget").addEventListener("click", () => {
  apiKey = "";
  model = MODELS[0];
  messages = [];
  usedTopics = [];
  try {
    localStorage.removeItem(STORE);
  } catch {}
  goHome();
});

// --- Input

function submit(input) {
  const text = input.value.trim();
  if (!text) return;
  dropDraft();
  if (input.id !== "chat-input") messages = []; // only a reply continues the chat
  ask(text);
}

// While a box holds unsent text, Send sits beside it in place of its neighbours.
const send = document.createElement("button");
send.id = "send";
send.className = "control";
send.textContent = "Send";
send.addEventListener("click", () => submit(send.previousElementSibling));
let keyAt = 0; // when a real keyboard was last used

function dropDraft() {
  clearTimeout(send.timer);
  send.parentElement?.classList.remove("draft");
  send.remove();
  for (const input of document.querySelectorAll("input")) input.value = "";
}
function showDraft(input) {
  clearTimeout(send.timer);
  if (!input.value.trim()) {
    input.parentElement.classList.remove("draft");
    return send.remove();
  }
  if (send.previousElementSibling !== input) input.after(send);
  input.parentElement.classList.add("draft");
  // The glasses put finished text in all at once, without key presses, so go straight to Send.
  if (Date.now() - keyAt > 1000) send.timer = setTimeout(() => focus(send), 200);
}
for (const input of document.querySelectorAll("input")) {
  input.addEventListener("input", () => showDraft(input));
  input.addEventListener("change", () => movingFocus || submit(input));
}

// --- Topics for Surprise me and Quiz me

// Asked the same thing every time, Claude gives the same answer every time, so
// each press names a topic, skipping those used recently.
const TOPICS = [
  "bridges", "volcanoes", "chocolate", "maps", "trains", "clocks", "bees", "the Moon", "football", "cheese",
  "lighthouses", "the Olympics", "coffee", "castles", "money", "birds", "the human brain", "lifts", "deserts", "pianos",
  "ships", "trees", "cinema", "ancient Rome", "lightning", "cats", "glass", "the alphabet", "tunnels", "bread",
  "islands", "bicycles", "vaccines", "the pyramids", "famous paintings", "salt", "the London Underground", "whales", "toys", "stamps",
  "rivers", "computers", "gold", "chess", "aeroplanes", "spices", "Antarctica", "dinosaurs", "umbrellas", "The Beatles",
  "Mars", "tea", "elephants", "the Great Wall of China", "sleep", "bananas", "the Vikings", "snow", "spiders", "Shakespeare",
  "the Eiffel Tower", "honey", "sharks", "the Titanic", "blood", "potatoes", "Japan", "horses", "the Sun", "tennis",
  "bones", "the Great Fire of London", "ants", "diamonds", "the internet", "Iceland", "penguins", "wine", "space travel", "Napoleon",
  "tomatoes", "the Black Death", "dogs", "mountains", "photography", "Australia", "the speed of light", "bats", "libraries", "paper",
  "the Amazon rainforest", "eyes", "the Industrial Revolution", "ice cream", "Saturn", "turtles", "Leonardo da Vinci", "earthquakes", "pepper", "Venice",
];

function randomTopic() {
  const fresh = TOPICS.filter((t) => !usedTopics.includes(t));
  const topic = fresh[Math.floor(Math.random() * fresh.length)];
  usedTopics = [...usedTopics, topic].slice(-80);
  save();
  return topic;
}

for (const button of document.querySelectorAll("[data-ask]")) {
  button.addEventListener("click", () => {
    messages = [];
    ask(button.dataset.ask.replace("{topic}", randomTopic()));
  });
}
$("resume").addEventListener("click", () => {
  const last = messages.at(-1);
  page = 0;
  $("question").textContent = messages.at(-2)?.text ?? "";
  openChat();
  drawAnswer(last.text, { sources: last.sources });
});
$("new").addEventListener("click", goHome);
$("speak").addEventListener("click", () => {
  if (utterance) hush();
  else if (!request) speak(readable);
});
// Go quiet as soon as a reply starts, so dictation doesn't hear the answer.
$("chat-input").addEventListener("click", hush);

// Neural Band and touchpad gestures arrive as arrow keys and Enter.
document.addEventListener("keydown", (e) => {
  const input = document.activeElement?.matches("input") ? document.activeElement : null;
  if (input && (e.key.length === 1 || ["Backspace", "Delete", "Unidentified"].includes(e.key))) keyAt = Date.now();
  const typing = Boolean(input?.value);
  if (e.key === "Enter" && typing && keyAt) {
    e.preventDefault();
    return submit(input);
  }
  if (e.key === "Enter" && input?.id === "chat-input") hush();
  if (e.key === "Escape" || (e.key === "Backspace" && !input)) {
    e.preventDefault();
    if (history.state?.screen !== "home") history.back();
    return;
  }
  const vertical = { ArrowUp: -1, ArrowDown: 1 }[e.key];
  const sideways = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
  if (vertical) {
    e.preventDefault();
    if (current() === "chat") {
      page += vertical;
      drawPage();
    } else move(0, vertical);
  } else if (sideways && !(typing && keyAt)) {
    e.preventDefault();
    move(sideways, 0);
  }
});

addEventListener("popstate", arrive);

history.replaceState({ screen: "home" }, "");
arrive();
