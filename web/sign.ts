// Sign page: on a button click (never automatically) ask Keychain to broadcast
// exactly the stored, validated operations. Then poll until the chain confirms.
import { $, setStatus, waitForKeychain, postJson } from "./common.js";

const box = $("sign");
const id = box.dataset.id!;
const kcBtn = $("kc-btn") as HTMLButtonElement;
const hsBtn = $("hs-btn") as HTMLAnchorElement;

function lock() {
  kcBtn.disabled = true;
  hsBtn.classList.add("hidden");
}

async function poll() {
  for (let i = 0; i < 40; i++) {
    const r = await fetch(`/sign/${id}/status`).then((x) => x.json()).catch(() => null);
    if (r?.status === "done") {
      setStatus("Confirmed on chain. You can close this tab and go back to the chat.", "ok");
      const a = document.createElement("a");
      a.href = r.link;
      a.target = "_blank";
      a.rel = "noopener";
      a.textContent = ` View transaction ${String(r.trx_id).slice(0, 12)}…`;
      $("status").append(a);
      return;
    }
    if (r?.status === "expired" || r?.status === "failed") {
      setStatus("This request expired.", "err");
      return;
    }
    await new Promise((res) => setTimeout(res, 3000));
  }
  setStatus("Signed, but the chain has not confirmed it yet. Ask the assistant to check the status in a minute.");
}

if (box.dataset.status === "submitted") {
  lock();
  poll();
}

kcBtn.addEventListener("click", async () => {
  kcBtn.disabled = true;
  setStatus("Looking for Hive Keychain…");
  const kc = await waitForKeychain();
  if (!kc) {
    kcBtn.disabled = false;
    setStatus("Hive Keychain was not found in this browser. Use HiveSigner, or open this link in the Keychain Mobile app's browser.", "err");
    return;
  }
  let data: any;
  try {
    data = await (await fetch(`/sign/${id}/data`)).json();
    if (data.status !== "pending") throw new Error(data.status === "expired" ? "This request expired." : "This request was already signed.");
  } catch (e) {
    setStatus((e as Error).message, "err");
    return;
  }
  setStatus("Approve it in the Keychain window…");
  kc.requestBroadcast(data.account, data.ops, data.key_type, async (res: any) => {
    if (!res?.success) {
      kcBtn.disabled = false;
      setStatus(res?.message || "Cancelled in Keychain. Nothing was sent.", "err");
      return;
    }
    lock();
    setStatus("Signed and broadcast. Waiting for the blockchain…");
    const trx = res.result?.id || res.result?.tx_id || null;
    try {
      const r = await postJson(`/sign/${id}/result`, { trx_id: trx });
      if (r.status === "done") return void poll();
    } catch {
      /* fall through to polling */
    }
    poll();
  });
});
