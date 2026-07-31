#!/bin/sh
# Launches the LINE Bot MCP server (@line/line-bot-mcp-server) for this repo.
# Requires Node.js >= 22 (upstream requirement).
#
# Credentials come from the shell environment, falling back to .env.local
# (gitignored) — same precedence as e2e/helpers/env.ts, so direnv/1Password/CI
# exports win and no token is ever written into .mcp.json, which is committed.
#
#   LINE_MESSAGING_CHANNEL_ACCESS_TOKEN -> CHANNEL_ACCESS_TOKEN (required)
#   LINE_DESTINATION_USER_ID            -> DESTINATION_USER_ID  (optional,
#       default recipient when a tool call omits `userId`)
#
# Only those two variables are forwarded; the rest of .env.local stays out of
# the server's environment. The file is *parsed*, never sourced, so a value
# containing $ or backticks is passed through literally instead of being
# expanded or executed — matching how Next.js reads the same file.

root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
env_file="$root/.env.local"

# read_env_var KEY FILE — prints the first `KEY=value` assignment in FILE.
# Mirrors the regex in e2e/helpers/env.ts (leading blanks, optional `export `,
# blanks around `=`, trailing blanks and one layer of quotes stripped) so both
# readers agree on what .env.local means. Prints nothing when KEY is absent.
read_env_var() {
  sed -n "s/^[[:space:]]*\(export[[:space:]][[:space:]]*\)\{0,1\}$1[[:space:]]*=[[:space:]]*//p" "$2" |
    sed -e 's/\r$//' -e 's/[[:space:]]*$//' -e 's/^"\(.*\)"$/\1/' -e "s/^'\(.*\)'\$/\1/" |
    head -n 1
}

token=${LINE_MESSAGING_CHANNEL_ACCESS_TOKEN:-}
dest=${LINE_DESTINATION_USER_ID:-}

if [ -f "$env_file" ]; then
  if [ ! -r "$env_file" ]; then
    echo "mcp-line-bot: $env_file exists but is not readable" >&2
    exit 1
  fi
  [ -n "$token" ] || token=$(read_env_var LINE_MESSAGING_CHANNEL_ACCESS_TOKEN "$env_file")
  [ -n "$dest" ] || dest=$(read_env_var LINE_DESTINATION_USER_ID "$env_file")
elif [ -z "$token" ]; then
  echo "mcp-line-bot: LINE_MESSAGING_CHANNEL_ACCESS_TOKEN is not in the environment and $env_file does not exist — copy .env.example to .env.local and fill it in" >&2
  exit 1
fi

if [ -z "$token" ]; then
  echo "mcp-line-bot: LINE_MESSAGING_CHANNEL_ACCESS_TOKEN is empty or missing in $env_file" >&2
  exit 1
fi

export CHANNEL_ACCESS_TOKEN="$token"
[ -z "$dest" ] || export DESTINATION_USER_ID="$dest"

# Version is exact-pinned, so a cached copy is definitionally correct:
# --prefer-offline skips the registry round-trip (~1.13s -> ~0.97s per spawn).
exec npx --prefer-offline -y @line/line-bot-mcp-server@0.5.0
