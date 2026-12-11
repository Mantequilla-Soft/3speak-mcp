// Login page: prove control of a Hive account by signing a one-time challenge
// with the posting key, via Hive Keychain or HiveAuth (QR / phone).
import HAS from "hive-auth-wrapper";
import QRCode from "qrcode";
import { isAllowedRedirectUri } from "../src/auth/redirect.js";
import { $, setStatus, waitForKeychain, postJson } from "./common.js";

const box = $("login");
const reqId = box.dataset.req!;
const hasServer = box.dataset.has!;
const input = $("username") as HTMLInputElement;
const buttons = [...box.querySelectorAll("button")] as HTMLButtonElement[];

try {
  const last = localStorage.getItem("hive-user");
  if (last && !input.value) input.value = last;
} catch {
  /* storage blocked: fine */
}

function busy(on: boolean) {
  buttons.forEach((b) => (b.disabled = on));
}

function username(): string | null {
  const u = input.value.trim().replace(/^@/, "").toLowerCase();
  if (!u) {
    setStatus("Enter your Hive username first.", "err");
    input.focus();
    return null;
  }
  try {
    localStorage.setItem("hive-user", u);
  } catch {
    /* ignore */
  }
  return u;
}

async function getChallenge(u: string): Promise<{ id: string; challenge: string; username: string }> {
  return postJson("/oauth/challenge", { req: reqId, username: u });
}

async function finish(id: string, signature: string) {
  setStatus("Checking the signature…");
  const r = await postJson<{ redirect: string }>("/oauth/verify", { id, signature });
  // The server checks this too; never navigate to anything but a return address.
  if (!isAllowedRedirectUri(r.redirect)) throw new Error("The app's return address is not allowed.");
  setStatus("Signed in. Returning to the app…", "ok");
  window.location.href = r.redirect;
}

$("kc-btn").addEventListener("click", async () => {
  const u = username();
  if (!u) return;
  busy(true);
  setStatus("Looking for Hive Keychain…");
  const kc = await waitForKeychain();
  if (!kc) {
    busy(false);
    setStatus("Hive Keychain was not found in this browser. Install it, or use HiveAuth with your phone.", "err");
    return;
  }
  try {
    const ch = await getChallenge(u);
    setStatus("Approve the login message in Keychain…");
    kc.requestSignBuffer(ch.username, ch.challenge, "Posting", async (res: any) => {
      if (!res?.success) {
        busy(false);
        setStatus(res?.message || "Cancelled in Keychain.", "err");
        return;
      }
      try {
        await finish(ch.id, String(res.result));
      } catch (e) {
        busy(false);
        setStatus((e as Error).message, "err");
      }
    });
  } catch (e) {
    busy(false);
    setStatus((e as Error).message, "err");
  }
});

$("has-btn").addEventListener("click", async () => {
  const u = username();
  if (!u) return;
  busy(true);
  try {
    const ch = await getChallenge(u);
    setStatus("Connecting to HiveAuth…");
    HAS.setOptions({ host: hasServer });
    const auth: any = { username: ch.username };
    const app = { name: "3Speak MCP", description: "Sign in to 3Speak in ChatGPT or Claude", icon: "https://3speak.tv/favicon.ico" };
    const ack: any = await HAS.authenticate(auth, app, { key_type: "posting", challenge: ch.challenge }, async (evt: any) => {
      const payload = { account: ch.username, uuid: evt.uuid, key: evt.key, host: hasServer };
      const uri = "has://auth_req/" + btoa(JSON.stringify(payload));
      const qr = $("has-qr");
      qr.textContent = "";
      const canvas = document.createElement("canvas");
      await QRCode.toCanvas(canvas, uri, { width: 240, margin: 1 });
      qr.append(canvas);
      ($("has-link") as HTMLAnchorElement).href = uri;
      $("has-box").classList.remove("hidden");
      setStatus("Approve the login in your HiveAuth wallet (Keychain Mobile)…");
    });
    $("has-box").classList.add("hidden");
    const sig = ack?.data?.challenge?.challenge;
    if (!sig) throw new Error("The wallet did not return a signature. Try again.");
    await finish(ch.id, String(sig));
  } catch (e: any) {
    busy(false);
    $("has-box").classList.add("hidden");
    const msg = e?.message || (e?.cmd ? `HiveAuth: ${String(e.cmd).replace("_", " ")}` : "HiveAuth sign-in failed.");
    setStatus(msg === "expired" ? "The HiveAuth request expired. Try again." : msg, "err");
  }
});

document.getElementById("hs-btn")?.addEventListener("click", () => {
  window.location.href = `/oauth/hivesigner/start?req=${encodeURIComponent(reqId)}`;
});
