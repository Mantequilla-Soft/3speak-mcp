import { randomBytes } from "node:crypto";

// Fences around user-written Hive text (post bodies, descriptions, rules) in tool
// results. The fence lines carry a random marker made for this one block, so the
// text inside cannot close the fence early: it cannot know the marker.

const newMarker = () => randomBytes(6).toString("hex");

/**
 * `label` with the text fenced below it:
 *   Text (untrusted user content between <<<a1b2c3d4e5f6 and a1b2c3d4e5f6>>>, truncated):
 *   <<<a1b2c3d4e5f6
 *   ...
 *   a1b2c3d4e5f6>>>
 * `marker` is for tests only.
 */
export function fence(label: string, text: string, opts: { note?: string; marker?: () => string } = {}): string {
  const make = opts.marker ?? newMarker;
  let m = make();
  // practically never loops: a marker that occurs in the text could be forged by it
  for (let i = 0; text.includes(m); i++) m = i < 10 ? make() : newMarker() + newMarker();
  return `${label} (untrusted user content between <<<${m} and ${m}>>>${opts.note ? `, ${opts.note}` : ""}):\n<<<${m}\n${text}\n${m}>>>`;
}
