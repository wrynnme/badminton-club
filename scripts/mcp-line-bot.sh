#!/bin/sh
# Launches the LINE Bot MCP server (@line/line-bot-mcp-server) for this repo.
#
# Credentials are read from .env.local (gitignored) at spawn time, so no token
# is ever written into .mcp.json — which is committed.
#
#   LINE_MESSAGING_CHANNEL_ACCESS_TOKEN -> CHANNEL_ACCESS_TOKEN (required)
#   LINE_DESTINATION_USER_ID            -> DESTINATION_USER_ID  (optional,
#       default recipient when a tool call omits `userId`)
#
# Only those two variables are forwarded; the rest of .env.local stays out of
# the server's environment.

set -u

root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
env_file="$root/.env.local"

token=""
dest=""
if [ -f "$env_file" ]; then
  token=$(. "$env_file" >/dev/null 2>&1; printf %s "${LINE_MESSAGING_CHANNEL_ACCESS_TOKEN:-}")
  dest=$(. "$env_file" >/dev/null 2>&1; printf %s "${LINE_DESTINATION_USER_ID:-}")
fi

if [ -z "$token" ]; then
  echo "mcp-line-bot: LINE_MESSAGING_CHANNEL_ACCESS_TOKEN is not set in $env_file" >&2
  exit 1
fi

CHANNEL_ACCESS_TOKEN=$token
export CHANNEL_ACCESS_TOKEN
if [ -n "$dest" ]; then
  DESTINATION_USER_ID=$dest
  export DESTINATION_USER_ID
fi

exec npx -y @line/line-bot-mcp-server@0.5.0
