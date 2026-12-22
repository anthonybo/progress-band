# progress-band

A live progress band above the Claude Code prompt: a bar for every step of the work Claude is doing, and
the status of the lead (the Claude you talk to) and every agent and teammate it has running.

<img src="docs/band-still.svg" alt="The band above the prompt: three progress bars (Pages written 18/24, Screenshots 4/12, Link check 211/214), a status line for a review, then the lead and three agents with their status, run time and task" width="100%">

When anything changes, a rainbow runs round the frame for 15 seconds: the bar that moved shows a sliding
barber pole, and an agent that started, went idle or finished shows its name in a moving rainbow. Between
changes nothing animates, so an idle band costs nothing.

<img src="docs/band-change.svg" alt="The same band mid-change: a rainbow frame, the Screenshots bar striped as it moves to 7/12, and the finished agent's name in rainbow colours" width="100%">

Two things fill it, with nothing to set up per project:

- **Live activity, from the plugin alone.** Each agent row and the lead's row show the last tool call, what
  it was about, and how long ago: `● dev-x running · 3m · Build the parser · 41 calls · Bash: npm test · 8s ago`.
  The plugin sees every tool call of the lead and its subagents as it happens, so this needs nothing from Claude.
- **Bars, written by Claude.** The plugin teaches Claude to keep a small progress file per job (planned steps
  as the total, updated after each step), and reminds it with facts when a bar stops moving. That holds when
  the lead works alone too: its own steps get bars the same way.

---

## Install

### macOS / Linux

```sh
curl -fsSL https://raw.githubusercontent.com/anthonybo/progress-band/main/install.sh | sh
```

### Windows

```powershell
irm https://raw.githubusercontent.com/anthonybo/progress-band/main/install.ps1 | iex
```

Either one adds this repo as a plugin marketplace, installs the plugin for your user (every project, every
session), creates the progress folder `~/.cache/progress-band/`, and adds one rule to your user settings
(`~/.claude/settings.json`, or `$CLAUDE_CONFIG_DIR/settings.json`) so Claude can write there without asking:

```json
{ "permissions": { "allow": ["Edit(~/.cache/progress-band/**)"] } }
```

An `Edit` rule covers every file-editing tool, the Write tool included; a `Write(...)` rule is not matched by
file permission checks, so the installer removes the one an earlier 1.3 build added. Everything else in that
file is kept, and running the installer again adds nothing twice. Without `jq` (on macOS and Linux), or when
the file has a shape it cannot merge into, the installer leaves the file alone and prints the rule to add by
hand. On Windows it writes the rule only into a new settings file; an existing one is never rewritten (a
PowerShell round trip reformats the whole file), so it prints the rule instead. The rule covers Claude's file tools, not
shell redirects into the folder. The folder is
not under `~/.claude` because Claude Code refuses writes there as "a sensitive file" (in the default and
accept-edits modes), and no allow rule lifts that. Run the installer again any time to update.

New sessions show the band. In a session that is already open, run `/reload-plugins`.

<details>
<summary>Installing by hand instead</summary>

Inside Claude Code:

```
/plugin marketplace add anthonybo/progress-band
/plugin install progress-band@progress-band
```

Or from a shell: `claude plugin marketplace add anthonybo/progress-band` then
`claude plugin install progress-band@progress-band`.

Then add the allow rule above to your user settings yourself. Without them, Claude asks before each
write to the progress folder.

</details>

Built on Claude Code 2.1.296 and last tested on 2.1.355; it needs a version whose plugins can draw above the prompt.

## In cmux

progress-band was built in [cmux](https://github.com/manaflow-ai/cmux), and it is made for it:

- **Install once, every pane gets it.** The plugin is installed for your user, so each Claude pane loads it.
  Panes that were already open need `/reload-plugins` once (or close and reopen them).
- **Only the lead pane draws the band.** Agent-team teammates that cmux opens in their own panes are
  detected (they inherit `CLAUDECODE` from the lead) and draw nothing, so a screen of teammate panes does
  not repeat the band in every one. The lead's band lists every teammate with its status.
- **Each lead sees only its own work.** Every lead session reads and writes its own folder,
  `~/.cache/progress-band/<session id>/`, so a session in one project never shows another project's bars (or
  another lead's in the same project). The folder is fixed when the session starts, so `/clear` keeps it.
- **Teammates write into their lead's folder.** When the lead starts an agent or teammate, the plugin appends
  a few lines to its prompt: the lead's folder (`progress-band folder: <path>`), its own file there
  (`progress-band file: <name>.json`), and to keep that file's `total` at its planned steps, updated after each
  step and deleted when done. A teammate in its own pane runs its own copy of the plugin, which reads those
  marker lines from its first prompt, then teaches and reminds that teammate about its own file.
- **Pane teammates' live activity reaches the lead.** The lead's plugin only sees tool calls in its own
  process, so a pane teammate's plugin writes its last call to `<lead folder>/.activity/<name>.json` (at most
  every 3 seconds, and once more when a call ends). The lead's band shows it on that teammate's row.
- **Fits narrow panes.** The band is one row per bar and no padding; it fits a pane from 34 columns, and
  bars shrink before labels do.

## Using it

- `/progress` hides or shows the band.
- **The lead has a row too.** While the main session works on a prompt, the band shows
  `● lead running · 4m · <the prompt's first line> · 12 calls · Edit: parser.ts · 3s ago`. It appears once a
  turn has run 30 seconds (at once if the band already has other rows), so quick answers never bring the
  band up, and it leaves when the turn ends. Its call count starts again with each prompt. While an idle
  session compacts, the row shows without a prompt, and leaves when the compaction ends.
- **A finished agent's run time stops** at the moment it finished, for as long as its row stays.
- **Activity on every row.** After the status and run time each row shows its call count, then the last
  tool and its subject (a Bash call's description, a file's name, a search pattern, an agent's task, a
  web host, an MCP tool's name), then how long it has run (`(8s)`) or how long ago it ended (`8s ago`).
  The live part comes last, so a narrow pane cuts the task text first. While a row with activity is
  running, the band redraws once a second; with nothing running it redraws only when something changes.
- A bar at 100% stays two minutes so its completion is seen, then leaves. It returns if its count
  changes. That clock is kept between sessions, so reopening a session does not bring finished work back.
- A row without a total (a `note`) never ages out. Delete it, or its file, when the job is done; Claude
  does this itself when it finishes.

### Progress files

Claude writes these itself, but anything can: a script, a build, you. One JSON file per project or job in
the session's folder, `~/.cache/progress-band/<session id>/` (`%USERPROFILE%\.cache\progress-band\` on
Windows; `$PROGRESS_BAND_DIR/<session id>/` if you set that for the session, in which case add an
`Edit(<that folder>/**)` rule yourself: the installer's rule covers only the default folder). Claude is told the exact path;
a script writing for a session needs that session's id. Files directly in `~/.cache/progress-band/` are not
shown, and neither is the `.activity/` folder (pane teammates' live activity). Versions up to 1.2 used
`~/.claude/progress/`, which the band no longer reads. The band groups rows by `title` (the file name when
absent):

```json
{
  "title": "Docs site",
  "items": [
    { "label": "Pages written", "done": 18, "total": 24 },
    { "label": "Species", "total": 200, "countLines": "/abs/path/species.jsonl" },
    { "label": "Review", "note": "reviewer: reading the API pages" }
  ]
}
```

| Row | Draws |
| --- | --- |
| `done` + `total` | A bar; whoever does the work updates `done`. |
| `total` + `countLines` | A bar whose count is the non-empty lines of that file, or of a list of files summed (absolute paths; a missing file counts 0, one over 64 MiB is refused). The count is measured, never typed, and a file is read again only when it changed. |
| `note` alone | A status line with no bar, for work with no honest percentage. |

Bars run red, orange, gold, then green as they fill. The band re-reads the folder every 5 seconds and
redraws only when something changed.

## How Claude learns to use it

A user-installed plugin cannot change Claude's system prompt: Claude Code's built-in
`cc-plugin-sec-default` skips a user plugin's `prompt.compose` section (versions 1.0–1.2 relied on one, and
it never reached the model; see [`MISTAKES.md`](MISTAKES.md)). So the plugin speaks through the channels
that do reach the model:

- **Taught once, beside the first prompt.** The session's first prompt you type, send over Remote Control
  from your phone or browser, or give `claude -p` carries a note: the session's folder, the file format, and the rules. Set `total` to the planned number of
  steps before step 1, update after each step, one file per job, delete it when finished, and skip it only
  for a single quick step (four pages, or a test run plus a fix, are multi-step). It arrives before any work
  starts, and again on the next prompt after a compaction, `/clear` or `/resume`. After a compaction in the
  middle of a turn, the lead's next tool call carries it too, since the next prompt can be a long way off. A pane teammate is taught
  in the prompt that names its folder (or, if that prompt does not pass the plugin, on its first tool call).
- **Reminded with facts, not orders.** When an open bar's file has not changed for 10 of the session's tool
  calls and 2 minutes, one line says so: `progress-band: "Docs: Pages 2/7" (<file>) unchanged for 11 tool
  calls (4m).` That is once per stale stretch (a change to the file starts a new one), and at most 2 a turn.
  A turn 12 calls in with no progress file gets one line saying so (a finished file left from an earlier job
  does not count). A bar with a total of 1 beside
  multi-step work is pointed out once. Only the lead's own files count: an agent's file is the agent's to keep.
- **A status line beside your prompts.** Each prompt you type, send over Remote Control, or give `claude -p` carries one line of state
  (the folder and the rows now), repeated only when it changed. Notifications and other sessions' messages
  get none.
- **Agents are told at spawn.** Each agent's or teammate's prompt gets the lines described under
  [In cmux](#in-cmux).

Subagents' own tool calls get no notes: their spawn prompt told them already. The texts are in
[`hooks/nudges.ts`](hooks/nudges.ts), with each threshold a named constant at the top.

Where the note arrives matters. In headless haiku runs (Claude Code 2.1.296, a 4-page task, 5 runs
each) the note on the third tool call led to a bar in 0 of 5 runs: it came after the work was done. The
same note beside the first prompt led to a bar in 4 of 5, each written on the first tool call. The live
activity on each row does not depend on any of it.

## Uninstall

```sh
claude plugin uninstall progress-band@progress-band
claude plugin marketplace remove progress-band
```

Two things are left behind; remove them if you want them gone:

- The progress folder, `~/.cache/progress-band/` (and `~/.claude/progress/` from versions up to 1.2).
- The rule the installer added to `permissions.allow` in `~/.claude/settings.json`,
  `"Edit(~/.cache/progress-band/**)"` (and `"Write(~/.cache/progress-band/**)"`, if an early 1.3 build added
  it). With `jq`:

  ```sh
  f="${CLAUDE_CONFIG_DIR:-$HOME/.claude}/settings.json"
  jq '.permissions.allow -= ["Write(~/.cache/progress-band/**)","Edit(~/.cache/progress-band/**)"]' "$f" > "$f.tmp" && cat "$f.tmp" > "$f" && rm "$f.tmp"
  rm -rf ~/.cache/progress-band
  ```

## Development

```sh
git clone https://github.com/anthonybo/progress-band
cd progress-band
claude plugin validate .     # manifest, hooks and the state they use
claude plugin test .         # tests/*.test.ts
sh tools/make-docs-images.sh # regenerate docs/*.svg
```

The README images are drawn by the band's own render code from made-up sample data
([`tests/render.test.ts`](tests/render.test.ts)) and turned into SVG by
[`tools/tree-to-svg.py`](tools/tree-to-svg.py), so they cannot drift from what the plugin draws.

To try changes, load the folder directly: `claude --plugin-dir .`

To ship a change to installed machines, release it: `sh tools/release.sh 1.1.0` (checks, version bump,
commit, tag), then `git push --follow-tags`. Installed copies only update when the version goes up; the
install command, run again, updates them.

## License

MIT
