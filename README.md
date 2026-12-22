<h1 align="center">progress-band</h1>

<p align="center"><strong>See what Claude Code is doing, and how far along it is.</strong></p>

<p align="center">
  <sub>A live band above the prompt: a progress bar for each step of the work,<br>and what every agent is doing right now.</sub>
</p>

<p align="center">
  <a href="https://github.com/anthonybo/progress-band/tags"><img src="https://img.shields.io/github/v/tag/anthonybo/progress-band?style=flat-square&label=version&color=3fb950" alt="Latest version"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-d29922?style=flat-square" alt="MIT license"></a>
  <img src="https://img.shields.io/badge/Claude%20Code-plugin-d77757?style=flat-square" alt="Claude Code plugin">
  <img src="https://img.shields.io/badge/macOS%20%C2%B7%20Linux%20%C2%B7%20Windows-8b949e?style=flat-square" alt="macOS, Linux and Windows">
</p>

<p align="center">
  <img src="docs/band-still.svg" alt="The band above the prompt: three progress bars and a review note, then the lead and three agents, each with its status, run time, task and last tool call" width="100%">
</p>

- **Progress bars** for multi-step work. Claude keeps them current itself.
- **Live activity** for the main session and every agent: status, run time, tool calls, and the latest one.
- **No setup per project.** Install once, and every session has it.
- **Quiet when idle.** It animates only when something changes, and leaves when there is nothing to show.

## Install

**macOS / Linux**

```sh
curl -fsSL https://raw.githubusercontent.com/anthonybo/progress-band/main/install.sh | sh
```

**Windows** (PowerShell)

```powershell
irm https://raw.githubusercontent.com/anthonybo/progress-band/main/install.ps1 | iex
```

Then run `/reload-plugins` in any Claude Code session that is already open. New sessions have it already.

The installer adds the plugin and one permission rule, so Claude can update its bars without asking. If it can't
add the rule safely, it prints the rule for you to paste. To do it all yourself, see
[Install by hand](docs/how-it-works.md#install-by-hand).

## Update

1. Run the [install command](#install) again. It updates the copy you have, or installs it if it is missing.
2. In each open Claude Code session, run `/reload-plugins`.

Or update through the marketplace, then run `/reload-plugins`:

```sh
claude plugin marketplace update progress-band
claude plugin update progress-band@progress-band
```

If that says "not found", your copy is a git clone: [switch it once](#switching-from-a-git-clone), and these work from
then on. `claude plugin list` shows the version you have.

**To update automatically:** run `/plugin`, open **Marketplaces**, select **progress-band**, and choose
**Enable auto-update**.

### Switching from a git clone

A copy you cloned yourself shows under plugins, but the update commands can't find it. Replace it with the
marketplace copy:

1. Install from the marketplace. The [install command](#install) does the same, and adds the permission rule.

   ```sh
   claude plugin marketplace add anthonybo/progress-band
   claude plugin install progress-band@progress-band
   ```

2. Find the old copy. `claude plugin list` now shows it as `progress-band@skills-dir`, "Not loaded", with its folder,
   usually `~/.claude/skills/progress-band`.

3. Check it for changes of your own, then delete it:

   ```sh
   git -C ~/.claude/skills/progress-band status -sb   # lists changed files, and "ahead" if you have unpushed commits
   rm -rf ~/.claude/skills/progress-band
   ```

4. Run `/reload-plugins` in each open session. `claude plugin list` now shows one copy, `progress-band@progress-band`.

If you start Claude with `--plugin-dir` instead, there is nothing to delete: stop using that flag, which overrides the
installed copy.

## Use

Give Claude something with several steps, and the bars appear. Type `/progress` to hide or show the band.

When something changes, a rainbow runs round the frame for 15 seconds, and the bar or agent that changed is
animated:

<p align="center">
  <img src="docs/band-change.svg" alt="The same band just after a change: a rainbow frame, the Screenshots bar striped, and the finished agent's name in rainbow colors" width="100%">
</p>

Your own scripts can draw bars too. See [Progress files](docs/how-it-works.md#progress-files).

## Troubleshooting

| Problem | Try |
| --- | --- |
| No band | It shows only while there is work to show. Type `/progress` in case it is hidden, then `/reload-plugins`. |
| Activity but no bars | Claude skips bars for quick, one-step work. Otherwise, ask it to "use the progress band". |
| Claude asks before writing a bar | The permission rule is missing. Run the install command again. |
| Still on the old version | Run the install command again, then `/reload-plugins`. If that does not do it, restart the session. |
| Update says "not found" | That copy is a git clone. See [Switching from a git clone](#switching-from-a-git-clone). |

## Uninstall

```sh
claude plugin uninstall progress-band@progress-band
claude plugin marketplace remove progress-band
```

This leaves the progress folder and the permission rule behind. See
[how to remove them](docs/how-it-works.md#remove-everything).

## More

- [How it works](docs/how-it-works.md): progress files, agent teams, cmux, and what Claude is told
- [Development](docs/how-it-works.md#development): tests, images and releases
- [MISTAKES.md](MISTAKES.md): what was tried and did not work

Last tested on Claude Code 2.1.355. [MIT](LICENSE) licensed.
