# It as an MCP server

An agent drives It with the `it` command, and that is how every agent app with an add-on uses it. Some agents cannot run a command on your machine and can be given a Model Context Protocol server instead. For those, `it mcp` serves the same commands as MCP tools.

```sh
it mcp --session desk
```

The server speaks MCP on its standard input and output, so the agent app starts it and nothing listens on the network. It opens no port, needs no account, and reaches nothing but the It that already runs on this machine.

## What an agent gets

Each tool is one `it` command, and does what the command does.

| Tool | Command |
|---|---|
| `it_guide` | `it skill`, and `it help <topic>`: how to write a page and read what comes back |
| `it_status` | `it status` |
| `it_create` · `it_update` | `it create` and `it update`, with the page given as one HTML document |
| `it_state` · `it_patch` | `it state` and `it patch`, with `ifRevision` to change the state only where it is still at a revision |
| `it_say` | `it say` |
| `it_open` · `it_displays` | `it open` and `it displays`, with a display named or given by its id |
| `it_list` · `it_read` | `it list` and `it read` |
| `it_source` | `it read-source`: the HTML of a page's current version, where it is 65536 bytes or fewer |
| `it_wait` | `it wait`, for 50 seconds at most in one call |
| `it_actions` · `it_action` · `it_ack` | `it actions`, `it action` and `it ack` |

The server runs the `it` program for each tool and hands back what it printed, so a tool is refused exactly where the command is refused: a page under an id that belongs to another conversation answers `conflict`, and a stale revision does too.

A tool takes a page as text only. It takes no file and no folder from the agent, and saves no file an action carried.

## Which conversation the pages belong to

A page belongs to the conversation that made it. `--session <name>` names the server's conversation, so the pages it made are its own the next time the agent app starts it. Give each agent a name of its own. Without `--session`, the server is a new conversation each time it is started, and the pages of the last one are another conversation's to it.

## Hearing what you do on a page

The agent calls `it_wait` after it publishes, and calls it again when the time is up. That works in every MCP client.

A client that follows resources can subscribe to `it://page/<id>/actions` instead. The server then sends `notifications/resources/updated` for that address when you act on the page, and the agent reads the address, or calls `it_actions`, for what you did. The notification carries the page's address and nothing of the action. Watching in this way claims nothing, so `it_wait` and `it_ack` work as before. Few agent apps act on such a notification by themselves today, which is why `it_wait` is the way that always works.

## Connecting an agent

Any app that starts an MCP server from a command can use It. It is given the command `it` and the words `mcp --session <name>`, with a name of its own for each app.

Where the app does not find `it` on its PATH, give the whole path, `~/.it/bin/it` written out in full (on Windows, `%USERPROFILE%\.it\bin\it.exe`). An app started from the desktop rather than from a terminal often has a shorter PATH than your shell has, so the whole path is the safer one there.

Most apps read a JSON file with the servers under `mcpServers`:

```json
{
  "mcpServers": {
    "it": { "command": "it", "args": ["mcp", "--session", "desk"] }
  }
}
```

| Agent app | Where that goes |
|---|---|
| Claude's desktop app, in a chat | Settings, Developer, "Edit Config", which opens `claude_desktop_config.json`. Quit the app and start it again |
| Cursor | `~/.cursor/mcp.json`, or `.cursor/mcp.json` in one project |
| Windsurf | `~/.codeium/windsurf/mcp_config.json` |
| Cline | `cline_mcp_settings.json`, which its MCP Servers panel opens |
| Gemini CLI | `~/.gemini/settings.json` |
| GitHub Copilot's command line | `~/.copilot/mcp-config.json`, or `copilot mcp add it -- it mcp --session copilot` |

The others take the same command in a form of their own.

VS Code, for Copilot's chat, reads `.vscode/mcp.json` in a workspace, with the servers under `servers`:

```json
{
  "servers": {
    "it": { "type": "stdio", "command": "it", "args": ["mcp", "--session", "vscode"] }
  }
}
```

Zed reads `context_servers` in its settings file:

```json
{
  "context_servers": {
    "it": { "command": "it", "args": ["mcp", "--session", "zed"], "env": {} }
  }
}
```

Goose reads `extensions` in `~/.config/goose/config.yaml`:

```yaml
extensions:
  it:
    name: it
    type: stdio
    cmd: it
    args: [mcp, --session, goose]
    enabled: true
```

Three apps that It has an add-on for can be given the server too, each with a command of its own:

```sh
claude mcp add --scope user it -- it mcp --session claude-code
codex mcp add it -- it mcp --session codex
```

OpenCode reads `mcp` in `opencode.json`, with the command and its words as one list:

```json
{
  "mcp": {
    "it": { "type": "local", "command": ["it", "mcp", "--session", "opencode"], "enabled": true }
  }
}
```

An app with an add-on (Claude Code, Codex, OpenCode, Pi, Hermes) is better served by the add-on alone, which brings what you do on a page into the conversation by itself. [Agents](agents.md) says how to connect one. The server's conversation is not the add-on's: a page made through the tools belongs to the name given with `--session`, and what you do on it waits for `it_wait`.

### What has been tried

`it mcp` has been run with the protocol's own TypeScript client, against the 2025-06-18 revision: it published a page, heard a click on it, answered on the page and marked the click as handled. Claude Code 2.1.341 started it from the command above and listed it as connected. Codex 0.174.0 took the command above into its configuration. No agent in any app has yet called one of its tools, and every other app here is given as its own documentation describes it, not as something tried. The server speaks the protocol's 2025-06-18, 2025-03-26 and 2024-11-05 revisions, and answers a client that asks for a newer one with 2025-06-18.

## Agents that run on someone else's computers

ChatGPT and Grok run on their makers' computers, and neither can start a command on yours.

Grok's connectors reach an MCP server only at a public HTTPS address. `it mcp` serves no such address: It answers this machine alone until you turn the network on, and nothing of It is on the internet. Grok cannot use It through `it mcp` as it is.

ChatGPT reaches an MCP server at a public HTTPS address, or through OpenAI's Secure MCP Tunnel, whose client runs on your machine and starts a command there. `it mcp` has not been run behind that tunnel. Behind it, each page an agent publishes and each thing you do on a page that the agent reads would pass through OpenAI's service on its way to ChatGPT. ChatGPT is told of an event by a call to an address of its own rather than by `notifications/resources/updated`, and `it mcp` makes no such call, so behind the tunnel an agent would hear what you do only by asking.
