import { randomBytes } from "node:crypto";

// Fences around user-written Hive text (post bodies, comments, descriptions,
// rules, operation memos) in tool results. The fence lines carry a random marker
// made for this one block, so the text inside cannot close the fence early: it
// cannot know the marker. On top of that, anything in the text that looks like a
// fence line ("<<<" or ">>>" touching other characters) is broken up with a
// space, so it cannot pass for a fence line either.
// Short user-written fields shown outside a fence (titles, names, tags) go
// through inline(): one line, markers broken up, length capped.

const newMarker = () => randomBytes(6).toString("hex");

/**
 * Breaks up fence-like markers: "<<<abc" becomes "<<< abc" and "abc>>>" becomes
 * "abc >>>". A marker standing alone or next to a space (">>> x" in a Python
 * session, "a >>> b") stays as it is.
 */
export function defuse(text: string): string {
  return text.replace(/<<<(?=[^\s<])/g, "<<< ").replace(/(?<=[^\s>])>>>/g, " >>>");
}

/**
 * `label` with the text fenced below it:
 *   Text (untrusted user content between <<<a1b2c3d4e5f6 and a1b2c3d4e5f6>>>, truncated):
 *   <<<a1b2c3d4e5f6
 *   ...
 *   a1b2c3d4e5f6>>>
 * `marker` is for tests only.
 */
export function fence(label: string, text: string, opts: { note?: string; marker?: () => string } = {}): string {
  const body = defuse(text);
  const make = opts.marker ?? newMarker;
  let m = make();
  // practically never loops: a marker that occurs in the text could be forged by it
  for (let i = 0; body.includes(m); i++) m = i < 10 ? make() : newMarker() + newMarker();
  return `${label} (untrusted user content between <<<${m} and ${m}>>>${opts.note ? `, ${opts.note}` : ""}):\n<<<${m}\n${body}\n${m}>>>`;
}

const LINE_BREAKS_AND_CONTROLS = /[\p{Cc}\p{Zl}\p{Zp}]+/gu;

/**
 * A short user-written field shown outside a fence (a title, a display name, a
 * tag, an app name): line breaks and control characters become one space, fence
 * markers are broken up, and it is cut at `max` characters. It cannot start a
 * line of its own in a tool result.
 */
export function inline(value: unknown, max = 300): string {
  const s = defuse(String(value ?? "").replace(LINE_BREAKS_AND_CONTROLS, " ")).trim();
  const chars = [...s];
  return chars.length > max ? chars.slice(0, max - 1).join("") + "…" : s;
}
