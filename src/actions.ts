import { config } from "./config.js";
import { db, now, randomToken } from "./db.js";
import { getAccount, getRecentOps, hiveCall, normalizeAccountName, parseAsset } from "./hive.js";
import { log } from "./log.js";

// Pending actions: unsigned Hive operations the USER signs on /sign/<id> with
// Keychain or HiveSigner. The server never holds a key and never broadcasts.

export class ActionError extends Error {}

export type KeyType = "Active" | "Posting";
export type ActionKind = "transfer" | "vote" | "comment" | "follow" | "unfollow";

export type ActionRow = {
  id: string;
  account: string;
  client_id: string;
  kind: ActionKind;
  summary: string;
  details: string; // JSON [label, value][]
  ops: string; // JSON
  key_type: KeyType;
  created_at: number;
  expires_at: number;
  status: "pending" | "submitted" | "done" | "expired" | "failed";
  trx_id: string | null;
  block_num: number | null;
  done_at: number | null;
};

export const signUrl = (id: string) => `${config.publicUrl}/sign/${id}`;

// --- validation helpers -----------------------------------------------------------

// WIF private keys (5H/5J/5K + 49 base58) and Hive master passwords (P5 + ~50 base58).
const PRIVATE_KEY_RE = /(^|[^1-9A-HJ-NP-Za-km-z])(5[HJK][1-9A-HJ-NP-Za-km-z]{49}|P5[1-9A-HJ-NP-Za-km-z]{49,51})(?![1-9A-HJ-NP-Za-km-z])/;

export function looksLikePrivateKey(s: string): boolean {
  return PRIVATE_KEY_RE.test(s);
}

function rateCheck(account: string) {
  const n = (db.prepare("SELECT COUNT(*) AS n FROM actions WHERE account = ? AND created_at > ?").get(account, now() - 3600) as { n: number }).n;
  if (n >= config.actionsPerHour) throw new ActionError(`Too many prepared actions for @${account} in the last hour (limit ${config.actionsPerHour}). Try again later.`);
}

async function requireExistingAccount(input: string, role: string): Promise<string> {
  const name = normalizeAccountName(input);
  if (!name) throw new ActionError(`"${input}" is not a valid Hive account name (${role}).`);
  if (!(await getAccount(name))) throw new ActionError(`@${name} does not exist on Hive. Check the exact spelling; nothing was prepared.`);
  return name;
}

function store(account: string, clientId: string, kind: ActionKind, summary: string, details: [string, string][], ops: unknown[], keyType: KeyType): ActionRow {
  rateCheck(account);
  const t = now();
  const row: ActionRow = {
    id: randomToken(15),
    account,
    client_id: clientId,
    kind,
    summary,
    details: JSON.stringify(details),
    ops: JSON.stringify(ops),
    key_type: keyType,
    created_at: t,
    expires_at: t + config.actionTtl,
    status: "pending",
    trx_id: null,
    block_num: null,
    done_at: null,
  };
  db.prepare(
    `INSERT INTO actions (id, account, client_id, kind, summary, details, ops, key_type, created_at, expires_at, status)
     VALUES (@id, @account, @client_id, @kind, @summary, @details, @ops, @key_type, @created_at, @expires_at, @status)`,
  ).run(row);
  log.info("action prepared", { id: row.id, account, kind });
  return row;
}

// --- builders --------------------------------------------------------------------

export async function prepareTransfer(account: string, clientId: string, input: { to: string; amount: string | number; asset: string; memo?: string }) {
  const asset = String(input.asset || "").toUpperCase();
  if (asset !== "HIVE" && asset !== "HBD") throw new ActionError("Asset must be HIVE or HBD.");
  const rawAmount = String(input.amount).trim();
  if (!/^\d+(\.\d{1,3})?$/.test(rawAmount)) throw new ActionError("Amount must be a positive number with at most 3 decimals, e.g. 1.000.");
  const amountNum = Number(rawAmount);
  if (!(amountNum > 0)) throw new ActionError("Amount must be more than 0.");
  const cap = asset === "HIVE" ? config.transferCapHive : config.transferCapHbd;
  if (amountNum > cap) throw new ActionError(`A single prepared transfer is capped at ${cap.toFixed(3)} ${asset}. Use your wallet directly for larger amounts.`);
  const amount = `${amountNum.toFixed(3)} ${asset}`;

  const memo = String(input.memo ?? "");
  if (Buffer.byteLength(memo, "utf8") > 2048) throw new ActionError("Memo is longer than 2048 bytes.");
  if (looksLikePrivateKey(memo)) {
    throw new ActionError(
      "REFUSED: the memo looks like a Hive private key or master password. Memos are public on the blockchain forever. Never put a key in a memo. If this was a real key, change your keys now.",
    );
  }
  if (memo.startsWith("#")) throw new ActionError("Encrypted memos (starting with #) are not supported here. Use your wallet directly.");

  const to = await requireExistingAccount(input.to, "recipient");
  const acct = await getAccount(account, true);
  if (!acct) throw new ActionError(`Could not load @${account} from Hive.`);
  const balance = parseAsset(asset === "HIVE" ? acct.balance : acct.hbd_balance).amount;
  if (amountNum > balance) throw new ActionError(`@${account} has only ${balance.toFixed(3)} ${asset} liquid, less than ${amount}.`);

  const op = ["transfer", { from: account, to, amount, memo }];
  const summary = `Transfer ${amount} from @${account} to @${to}`;
  const details: [string, string][] = [
    ["From", `@${account}`],
    ["To", `@${to}`],
    ["Amount", amount],
    ["Memo", memo || "(none)"],
    ["Key", "Active"],
  ];
  return store(account, clientId, "transfer", summary, details, [op], "Active");
}

type ParentPost = { author: string; permlink: string; title: string; body: string; depth: number; is_paidout?: boolean; category?: string; json_metadata?: any };

async function loadPost(author: string, permlink: string): Promise<ParentPost> {
  let post: ParentPost | null = null;
  try {
    post = await hiveCall("bridge.get_post", { author, permlink, observer: "" });
  } catch {
    post = null;
  }
  if (!post || post.author !== author) throw new ActionError(`No Hive post or comment @${author}/${permlink} found. Check the link.`);
  return post;
}

/** "Title" for posts, "comment by @x: first words" for comments. */
function label(p: ParentPost): string {
  if (p.depth === 0 && p.title) return `"${p.title.slice(0, 100)}" by @${p.author}`;
  const words = String(p.body || "").replace(/\s+/g, " ").trim().slice(0, 60);
  return `comment by @${p.author}: "${words}${words.length >= 60 ? "…" : ""}"`;
}

export async function prepareVote(account: string, clientId: string, input: { author: string; permlink: string; weightPercent: number }) {
  const w = Number(input.weightPercent);
  if (!Number.isFinite(w) || w < 1 || w > 100) throw new ActionError("Vote weight must be between 1 and 100 percent.");
  const weight = Math.round(w * 100);
  const author = normalizeAccountName(input.author);
  if (!author) throw new ActionError("Invalid author.");
  const permlink = String(input.permlink);
  const post = await loadPost(author, permlink);
  if (post.is_paidout) throw new ActionError("That post's 7-day reward window is over, so a vote would have no effect.");
  const op = ["vote", { voter: account, author, permlink, weight }];
  const summary = `Upvote ${label(post)} at ${weight / 100}% as @${account}`;
  const details: [string, string][] = [
    ["Voter", `@${account}`],
    [post.depth === 0 ? "Post" : "Comment", label(post)],
    ["Link", `https://peakd.com/@${author}/${permlink}`],
    ["Weight", `${weight / 100}%`],
    ["Key", "Posting"],
  ];
  return store(account, clientId, "vote", summary, details, [op], "Posting");
}

const MAX_COMMENT_BYTES = 60_000;

function replyPermlink(parentAuthor: string): string {
  const stamp = new Date().toISOString().replace(/[-:.TZ]/g, "").toLowerCase();
  return `re-${parentAuthor.replace(/\./g, "-")}-${stamp}${Math.random().toString(36).slice(2, 6)}`.slice(0, 255);
}

export async function prepareComment(account: string, clientId: string, input: { author: string; permlink: string; body: string }) {
  const body = String(input.body ?? "").trim();
  if (!body) throw new ActionError("The comment text is empty.");
  if (Buffer.byteLength(body, "utf8") > MAX_COMMENT_BYTES) throw new ActionError(`The comment is too long (max ${MAX_COMMENT_BYTES} bytes).`);
  if (looksLikePrivateKey(body)) {
    throw new ActionError("REFUSED: the text looks like a Hive private key or master password. Comments are public forever. If this was a real key, change your keys now.");
  }
  const author = normalizeAccountName(input.author);
  if (!author) throw new ActionError("Invalid author.");
  const parent = await loadPost(author, String(input.permlink));
  const md = parent.json_metadata || {};
  const tags = Array.isArray(md.tags) && md.tags.length ? md.tags.slice(0, 1).map(String) : parent.category ? [parent.category] : [];
  const op = [
    "comment",
    {
      parent_author: parent.author,
      parent_permlink: parent.permlink,
      author: account,
      permlink: replyPermlink(parent.author),
      title: "",
      body,
      json_metadata: JSON.stringify({ app: `mcp.3speak.tv/${config.version}`, format: "markdown", tags }),
    },
  ];
  const summary = `Comment as @${account} on ${label(parent)}`;
  const details: [string, string][] = [
    ["As", `@${account}`],
    ["Reply to", label(parent)],
    ["Link", `https://peakd.com/@${parent.author}/${parent.permlink}`],
    ["Text", body],
    ["Key", "Posting"],
  ];
  return store(account, clientId, "comment", summary, details, [op], "Posting");
}

export async function prepareFollow(account: string, clientId: string, input: { username: string; unfollow?: boolean }) {
  const following = await requireExistingAccount(input.username, "account to follow");
  if (following === account) throw new ActionError("You cannot follow yourself.");
  const unfollow = !!input.unfollow;
  const json = JSON.stringify(["follow", { follower: account, following, what: unfollow ? [] : ["blog"] }]);
  const op = ["custom_json", { required_auths: [], required_posting_auths: [account], id: "follow", json }];
  const summary = `${unfollow ? "Unfollow" : "Follow"} @${following} as @${account}`;
  const details: [string, string][] = [
    ["Account", `@${account}`],
    [unfollow ? "Unfollow" : "Follow", `@${following}`],
    ["Key", "Posting"],
  ];
  return store(account, clientId, unfollow ? "unfollow" : "follow", summary, details, [op], "Posting");
}

// --- reading / confirming ---------------------------------------------------------

export function getAction(id: string): ActionRow | null {
  const row = db.prepare("SELECT * FROM actions WHERE id = ?").get(id) as ActionRow | undefined;
  if (!row) return null;
  if (row.status === "pending" && row.expires_at < now()) {
    db.prepare("UPDATE actions SET status = 'expired' WHERE id = ? AND status = 'pending'").run(id);
    row.status = "expired";
  }
  return row;
}

/** HiveSigner link built only from the validated op, never from caller input. */
export function hivesignerUrl(a: ActionRow): string {
  const [[name, op]] = JSON.parse(a.ops) as [string, any][];
  const ret = `${signUrl(a.id)}?via=hivesigner`;
  let u: URL;
  if (name === "transfer") {
    u = new URL("https://hivesigner.com/sign/transfer");
    u.searchParams.set("from", op.from);
    u.searchParams.set("to", op.to);
    u.searchParams.set("amount", op.amount);
    u.searchParams.set("memo", op.memo);
  } else if (name === "vote") {
    u = new URL("https://hivesigner.com/sign/vote");
    u.searchParams.set("voter", op.voter);
    u.searchParams.set("author", op.author);
    u.searchParams.set("permlink", op.permlink);
    u.searchParams.set("weight", String(op.weight));
  } else if (name === "comment") {
    u = new URL("https://hivesigner.com/sign/comment");
    for (const k of ["parent_author", "parent_permlink", "author", "permlink", "title", "body", "json_metadata"]) u.searchParams.set(k, op[k]);
  } else {
    u = new URL("https://hivesigner.com/sign/custom-json");
    u.searchParams.set("authority", "posting");
    u.searchParams.set("required_auths", JSON.stringify(op.required_auths));
    u.searchParams.set("required_posting_auths", JSON.stringify(op.required_posting_auths));
    u.searchParams.set("id", op.id);
    u.searchParams.set("json", op.json);
  }
  u.searchParams.set("redirect_uri", ret);
  return u.toString();
}

function sameOp(a: [string, any], b: [string, any]): boolean {
  if (a[0] !== b[0]) return false;
  const x = a[1];
  const y = b[1];
  switch (a[0]) {
    case "transfer":
      return x.from === y.from && x.to === y.to && x.amount === y.amount && x.memo === y.memo;
    case "vote":
      return x.voter === y.voter && x.author === y.author && x.permlink === y.permlink && x.weight === y.weight;
    case "comment":
      return x.author === y.author && x.permlink === y.permlink && x.parent_author === y.parent_author && x.parent_permlink === y.parent_permlink;
    case "custom_json":
      return x.id === y.id && x.json === y.json && JSON.stringify(x.required_posting_auths) === JSON.stringify(y.required_posting_auths);
  }
  return false;
}

/**
 * Looks for the action's operation in the account's recent history. A match
 * after the action was created marks it done with the real trx id. A trx id
 * reported by the sign page is only a hint; the chain is the source of truth.
 */
export async function confirmOnChain(a: ActionRow, hintTrxId?: string): Promise<ActionRow> {
  if (a.status === "done") return a;
  const [want] = JSON.parse(a.ops) as [string, any][];
  const history = await getRecentOps(a.account, 100);
  const after = (a.created_at - 10) * 1000;
  const match = history
    .filter((e) => Date.parse(e.timestamp + "Z") >= after && sameOp(e.op, want))
    .sort((x, y) => (x.trx_id === hintTrxId ? -1 : y.trx_id === hintTrxId ? 1 : 0))[0];
  if (match) {
    db.prepare("UPDATE actions SET status = 'done', trx_id = ?, block_num = ?, done_at = ? WHERE id = ?").run(match.trx_id, match.block, now(), a.id);
    log.info("action confirmed", { id: a.id, account: a.account, kind: a.kind, trx_id: match.trx_id });
    return getAction(a.id)!;
  }
  return a;
}

export function markSubmitted(a: ActionRow, trxId: string | null) {
  if (a.status !== "pending") return;
  db.prepare("UPDATE actions SET status = 'submitted', trx_id = ? WHERE id = ? AND status = 'pending'").run(trxId, a.id);
}

export function publicView(a: ActionRow) {
  return {
    id: a.id,
    kind: a.kind,
    account: a.account,
    summary: a.summary,
    details: JSON.parse(a.details) as [string, string][],
    key_type: a.key_type,
    status: a.status,
    trx_id: a.trx_id,
    block_num: a.block_num,
    expires_at: new Date(a.expires_at * 1000).toISOString(),
    sign_url: signUrl(a.id),
  };
}
