#!/bin/sh
# Install or update progress-band for Claude Code (macOS / Linux):
#
#     curl -fsSL https://raw.githubusercontent.com/anthonybo/progress-band/main/install.sh | sh
#
# Adds this repo as a plugin marketplace, installs the plugin for your user (every project, every session),
# creates the folder Claude writes progress files to (~/.cache/progress-band), and allows Claude to write
# there without asking (one permission rule in your user settings). Running it again updates to the latest
# version and adds nothing twice.
set -eu

REPO="anthonybo/progress-band"
NAME="progress-band"

say() { printf '\033[1m==>\033[0m %s\n' "$*"; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }

command -v claude >/dev/null 2>&1 || die "the 'claude' command is not on your PATH. Install Claude Code first: https://claude.com/claude-code"

if claude plugin marketplace list --json 2>/dev/null | grep -q "\"name\": *\"$NAME\""; then
  say "updating the $NAME marketplace"
  claude plugin marketplace update "$NAME"
else
  say "adding the $NAME marketplace ($REPO)"
  claude plugin marketplace add "$REPO"
fi

if claude plugin list --json 2>/dev/null | grep -q "\"id\": *\"$NAME@$NAME\""; then
  say "updating the plugin"
  claude plugin update "$NAME@$NAME"
else
  say "installing the plugin"
  claude plugin install "$NAME@$NAME"
fi

dir="$HOME/.cache/progress-band"
mkdir -p "$dir"

# Claude Code asks before every write outside the project, so the band's folder is allowed once, here.
# (Not ~/.claude/progress: writes under ~/.claude are refused as sensitive, and no rule lifts that.)
settings="${CLAUDE_CONFIG_DIR:-$HOME/.claude}/settings.json"
# One Edit rule: Edit rules cover every file-editing tool, Write included. A Write(...) rule is not matched
# by file permission checks (Claude Code warns so), so an earlier installer's is taken out.
rules='["Edit(~/.cache/progress-band/**)"]'
stale='["Write(~/.cache/progress-band/**)"]'
manual() {
  cat <<EOF

  Add this rule to "permissions" > "allow" in $settings
  so Claude can update the band without asking each time:

      "Edit(~/.cache/progress-band/**)"
EOF
}
if ! command -v jq >/dev/null 2>&1; then
  say "jq is not installed, so your settings were not changed"
  manual
elif [ -s "$settings" ] && ! jq -e 'type == "object" and ((.permissions // {}) | type) == "object"
    and ((.permissions.allow // []) | type) == "array"' "$settings" >/dev/null 2>&1; then
  say "$settings is not a JSON object I can edit; it was left as it is"
  manual
elif [ -s "$settings" ] && jq -e --argjson rules "$rules" --argjson stale "$stale" \
  '(.permissions.allow // []) as $a | ($rules - $a) == [] and ($a - $stale) == $a' "$settings" >/dev/null 2>&1; then
  say "the permission rule is already in $settings"
else
  mkdir -p "$(dirname "$settings")"
  [ -s "$settings" ] || printf '{}\n' >"$settings"
  tmp="$settings.progress-band.$$"
  # Only a merge that succeeded and produced an object replaces the file; anything else leaves it as it was.
  if jq --argjson rules "$rules" --argjson stale "$stale" \
    '.permissions = ((.permissions // {}) | .allow = (((.allow // []) - $stale) as $a | $a + ($rules - $a)))' \
    "$settings" >"$tmp" 2>/dev/null && [ -s "$tmp" ] && jq -e 'type == "object"' "$tmp" >/dev/null 2>&1; then
    say "allowing Claude to write to $dir (one rule in $settings)"
    # Written over in place, so the file keeps its permissions (and a symlinked settings file stays a link).
    cat "$tmp" >"$settings"
  else
    say "your settings could not be merged; they were left as they are"
    manual
  fi
  rm -f "$tmp"
fi

say "done"
cat <<EOF

  progress-band is installed. New Claude Code sessions show the band; in a session that is
  already open, run /reload-plugins (in cmux, once in each pane you keep open).

  Claude now writes progress files to $dir/<session id>/
  on its own when it starts multi-step work. /progress hides or shows the band.
EOF
