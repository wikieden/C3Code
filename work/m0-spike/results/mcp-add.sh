#!/bin/zsh
# Usage: mcp-add.sh <port> <text>. Adds a note through the local MCP endpoint.
H=(-H content-type:application/json -H "accept: application/json, text/event-stream" -H mcp-protocol-version:2025-06-18)
U=http://127.0.0.1:$1/mcp
SID=$(curl -s -D - -o /dev/null $H -X POST $U -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"m0-cli","version":"0"}}}' | awk 'tolower($1)=="mcp-session-id:"{print $2}' | tr -d '\r')
H+=(-H mcp-session-id:$SID)
curl -s -o /dev/null $H -X POST $U -d '{"jsonrpc":"2.0","method":"notifications/initialized"}'
curl -s $H -X POST $U -d "{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"tools/call\",\"params\":{\"name\":\"add_note\",\"arguments\":{\"text\":\"$2\"}}}"; echo
