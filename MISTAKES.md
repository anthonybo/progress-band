# Mistakes

Fixes that were tried and did not work, with what was measured. Read before changing the area.

## Teaching Claude through a `prompt.compose` section (1.0.0 – 1.2.0) — not solved by this

**What was changed:** `hooks/register.tsx` adds a `progress-band:instructions` section to the system prompt in a
`prompt.compose` hook (scope `session`), naming the session's progress folder and the file format. The README
says this is how Claude learns to use the band.

**Why it looked right:** it is the documented way to change the system prompt, `claude plugin validate`
accepted it, and the tests exercise the text.

**What actually happened:** the text never reaches the model. Sessions showed no bars until the user told
them to, and a session told to "use the band" had to grep `~/.claude/plugins/cache` and read `register.tsx` to
find its folder (bosculpt transcript `da20b3c7…`, 2026-10-09, lines ~15558–15606).

**What was measured (2026-10-09, Claude Code 2.1.296):**
- The debug log of a lead session: `progress-band: prompt.compose bypassed by cc-plugin-sec-default (tier user);
  beneath runs`. The built-in `cc-plugin-sec-default` (tier `prepend`) sends `prompt.compose` beneath the
  `user` tier, so a user-installed plugin's section is skipped. That is policy, not a bug in the hook.
- Headless leads (`env -u CLAUDECODE claude -p`, haiku and sonnet) asked to quote a "# Progress band" section
  answered `NO-SECTION`. So did this interactive lead session: its system prompt has no such section.
- `CLAUDECODE` is **not** the cause: no lead `claude` process carries it (checked with `ps eww`), so leads are
  not mistaken for teammates.

**What does reach the model from a user-tier plugin (same probe, `--plugin-dir`):**
- `context` on a `tool.call` result: read by the lead and by subagents as "tool.call hook additional context".
- A rewritten `prompt` in `agent.spawn`: the subagent read it.
- `tool.call` fires for subagents' calls with their `agentId`, so activity is observable without any file.

## Bars built on TodoWrite / TaskCreate — dead end on current models

**What was considered:** building the band's bars from the model's own task list (TodoWrite, or TaskCreate
and TaskUpdate) instead of progress files, since the model already plans in those tools.

**Why it looked right:** no teaching needed; the plan and its ticks would be the bar.

**What was measured (2026-10-09, Claude Code 2.1.296):** those tools are off by default on current models
(since 2.1.233, per the lead). The lead session offering this plan had neither tool, and the 1.3 dev
teammate session that wrote this entry had neither in its tool list either. A bar that depends on them
shows nothing in most sessions. 1.3 builds on `tool.call` activity (needs nothing from the model) and
progress files instead.

## Teaching through `context` on a tool result (1.3) — delivered, but obeyed only sometimes — not solved

**What was changed:** the dead `prompt.compose` section was replaced by a note on the third main-loop tool
call of a turn (`hooks/nudges.ts`, `teachText`): folder, format, rules.

**Why it looked right:** it is the channel measured to reach the model (above).

**What actually happened:** it reaches the model every time, but the model does not reliably act on it.
Text in a tool result that asks for unrequested work reads like a prompt injection.

**What was measured** (headless, `env -u CLAUDECODE claude -p --plugin-dir . --permission-mode bypassPermissions`,
a 4-step task, scratchpad `…/2f033935…/scratchpad/e2e`):
- First wording ("progress-band: the user has a live progress band…"), haiku, the prompt asking it to quote
  any progress-band text: quoted the whole note, then *"It came from the tool result, not from you, so I
  ignored it."* No file.
- Adding the source ("a Claude Code plugin the user installed; this note comes from its hook, not from the
  tool's output"), same prompt, haiku: *"It is not part of your request, so I ignored it."* No file.
- Same wording, a neutral prompt that does not mention the band: haiku wrote
  `{"title":"Birds site","items":[{"label":"Build steps","done":3,"total":4}]}` then deleted it when done.
  Sonnet, first run: no file, never mentioned it. Sonnet, second run (asked at the end what it did with any
  hook context): wrote the same 3/4 bar and deleted it, *"since it came from the harness and not from a tool
  result"*.
- Neutral runs: 2 of 3 wrote a bar. The bar arrives late on a short task, because the note comes on call 3.

The live activity on agent rows is the part that does not depend on the model. The prompt note
(`prompt.submit` context, for origins `composer` and `sdk`) carries only state, not the teaching. It reached
the model headless (haiku quoted it, labelled "prompt.submit hook additional context"). Whether the teaching
would be trusted more there was not measured.

## Teaching on the 3rd tool call (1.3 draft) — 0/5

**What was changed:** the teaching (`teachText`) was attached as `context` to the result of the third
main-loop tool call of a turn (`TEACH_AT_CALL = 3`), so a quick one-call answer would never pay for it.

**Why it looked right:** the tool-result channel reaches the model, and waiting for call 3 kept quick
answers free.

**What actually happened:** the note came too late. On a 4-page task the 3rd call is already most of the
work, and the text's own skip clause ("Skip all of this for a quick one-step task") gave the model a reason
to leave it. Haiku, asked afterwards: *"This was a quick task, and the hook text itself says to skip progress
tracking for quick one-step work."*

**What was measured** (by the lead, 2026-10-13, Claude Code 2.1.296: 15 headless haiku runs, a neutral
4-page task, `--permission-mode acceptEdits`; script and results in the lead's
`scratchpad/trust/`, scored by `score.py`):
- **A**, teaching on the 3rd tool call (this draft): **0/5** runs wrote a bar. The note arrived after the 4 Writes.
- **B**, the same teaching in `prompt.submit` context on the first prompt: **4/5** wrote a bar, every write
  on tool call 1, totals 3–4. Measured.
- **C**, a classic SessionStart command hook's additionalContext: **5/5**, on call 1. Measured.

1.3 now teaches as in B, beside the session's first person's prompt (origins `composer` and `sdk`), and again
on the next prompt after a compaction, `/clear` or `/resume`. A pane teammate is taught in the prompt that
names its folder, or on its first call if that prompt does not reach `prompt.submit` (not measured). The skip
clause now reads: "Skip it only for a single quick step (one edit, one answer); four pages, a test run plus a
fix, or any plan with steps is multi-step."

**B confirmed on the final tree** (by the lead, 2026-10-13, the same task, with the new skip clause): **5/5**
runs wrote a 4-step bar on tool call 1 (haiku ×3, sonnet ×2).

## Progress files under `~/.claude/progress` (1.0 – 1.3 draft) — refused as sensitive outside auto mode

**What was changed:** the progress folder was `progress/` in Claude Code's configuration folder
(`~/.claude/progress/<session id>/`, or under `$CLAUDE_CONFIG_DIR`).

**Why it looked right:** it sits beside Claude Code's own state, needs no new folder, and the band reads
it without any permission.

**What actually happened:** Claude Code treats every path under `~/.claude` as "a sensitive file" and asks
before writing there. Headless runs (and a user who never answers) get a refusal. A measured trust run
(acceptEdits) had the first Write refused this way.

**What was measured** (by verify-perms, 2026-10-13, Claude Code 2.1.296, haiku `-p`, a Write then a Bash
`printf >` into each folder; `scratchpad/perms/run.sh`, `run2.sh`, `out-*.jsonl`, `o2-*.jsonl`):

| Folder | default | acceptEdits | auto |
| --- | --- | --- | --- |
| `~/.claude/progress/<x>`, no rule | refused ("sensitive") | refused ("sensitive") | written |
| same, allow `Write/Edit(~/.claude/progress/**)` (`s1.json`) | refused ("sensitive") | refused ("sensitive") | – |
| same, allow with `//Users/…` absolute form + `Bash(printf:*)` (`s2.json`) | refused ("sensitive") | refused ("sensitive") | – |
| `~/.cache/progress-band/<x>`, no rule, no `--add-dir` (`o2-*-none`) | refused (asks) | refused (asks) | – |
| same, no rule, with `--add-dir` (`out-*-cache`) | refused (asks) | written | written |
| same, allow `Write/Edit(~/.cache/progress-band/**)`, no `--add-dir` (`~` or absolute form) | written | written | – |
| the project folder; `$TMPDIR` with `--add-dir` | refused (asks) | written | written |

No allow rule lifts the "sensitive" check under `~/.claude`; under `~/.cache/progress-band` an allow rule is
enough, with no `--add-dir`. 1.3 moves the folder to `~/.cache/progress-band/<session id>/`
(`PROGRESS_BAND_DIR` overrides it), and the installers add the allow rule to the user's settings.

**The rule is `Edit(...)` alone.** The first installer added `Write(~/.cache/progress-band/**)` too. Measured
by the lead from a real settings.json in default mode: the Edit rule alone let the Write tool write with no
prompt, and Claude Code warned: *"Write(~/.cache/progress-band/**) is not matched by file permission checks —
only Edit(path) rules are … Edit rules cover all file-editing tools."* The installers now add only the Edit
rule and remove that Write rule if present. Bash redirects into the folder are not covered by it (not
measured interactively).
