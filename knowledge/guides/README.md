# 3Speak help guides

The `help_3speak` tool answers from these files, the in-app FAQ and the changelog
of the production frontend (github.com/Mantequilla-Soft/new-3speak-tv, branch
`production`). `scripts/build-knowledge.mjs` turns them into `data/knowledge.json`.

## Format

One section per user task or question:

```
## How do I upload a Short?
keywords: short, shorts, vertical video, reel
category: shorts
The answer. Exact English UI labels in **bold**, where they are on desktop and
on mobile, and the direct link (https://3speak.tv/...).
```

- `category` is one of the changelog categories (see `CATEGORIES` in
  `src/tools-help.ts`). The tool uses it to attach newer changelog entries.
- The first line of each file says which frontend version it was checked
  against: `<!-- verified against 3speak.tv 2.0.244 -->`. The tool shows
  changelog entries newer than the OLDEST such version next to its answers, so
  a stale guide is corrected by the changelog until someone updates it. Bump the
  version only after re-checking the file against the code.
- Answers are for end users: no code, file paths or component names. Deep
  technical questions are not answered here; the tool sends people to Discord
  and Telegram.

## Updating

The frontend is pulled automatically (3speak-mcp-knowledge.timer, 4x a day,
only when `APP_VERSION` changed). The guides are NOT rewritten automatically:
when the changelog shows a button or page moved, update the section here and
deploy with `sudo deploy/update.sh`, which rebuilds the knowledge base.
