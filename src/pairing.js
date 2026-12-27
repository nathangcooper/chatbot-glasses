// Encrypts the API key on the phone so only the glasses that showed the code can read it.
const CURVE = { name: "ECDH", namedCurve: "P-256" };
const toBase64 = (buffer) => btoa(String.fromCharCode(...new Uint8Array(buffer)));
const fromBase64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

export const makeKeys = () => crypto.subtle.generateKey(CURVE, false, ["deriveKey"]);
export const exportPublic = async (keys) => toBase64(await crypto.subtle.exportKey("raw", keys.publicKey));

async function sharedKey(keys, theirPublic) {
  const theirs = await crypto.subtle.importKey("raw", fromBase64(theirPublic), CURVE, false, []);
  return crypto.subtle.deriveKey(
    { name: "ECDH", public: theirs },
    keys.privateKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

export async function seal(text, theirPublic) {
  const keys = await makeKeys(); // used once
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await sharedKey(keys, theirPublic);
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(text));
  return { publicKey: await exportPublic(keys), iv: toBase64(iv), data: toBase64(data) };
}
export async function open({ publicKey, iv, data }, keys) {
  const key = await sharedKey(keys, publicKey);
  const text = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromBase64(iv) }, key, fromBase64(data));
  return new TextDecoder().decode(text);
}
