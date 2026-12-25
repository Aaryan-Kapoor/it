# It as an MCP server

An agent drives It with the `it` command, and that is how every agent app with an add-on uses it. Some agents cannot run a command on your machine and can be given a Model Context Protocol server instead. For those, `it mcp` serves the same commands as MCP tools.

```sh
it mcp --session desk
```

The server speaks MCP on its standard input and output, so the agent app starts it and nothing listens on the network. It opens no port and needs no account. It reaches the It this machine already uses, and, only where the agent app subscribes to what you do, [the address that app gives](#waking-an-agent-with-a-click).

## What an agent gets

Each tool is one `it` command.

| Tool | Command |
|---|---|
| `it_guide` | `it skill`, and `it help <topic>`: how to write a page and read what comes back, with what is different for an agent that has tools said first |
| `it_status` | `it status` |
| `it_create` · `it_update` | `it create` and `it update`, with the page given as one HTML document |
| `it_state` · `it_patch` | `it state` and `it patch`, with `ifRevision` to change the state only where it is still at a revision, and `ack` to mark the action it answers as handled |
| `it_say` | `it say` |
| `it_open` · `it_displays` | `it open` and `it displays`, with a display named or given by its id |
| `it_look` · `it_view` | `it look` and `it view`: what a display shows, and zooming, scrolling and pointing there |
| `it_notify` | `it notify`, with its text and the page it is about |
| `it_list` · `it_read` | `it list` and `it read`. The list has the 40 pages changed last, or the ones that have the words an agent gives as `find` |
| `it_source` | `it read-source`: the HTML of a page's current version, where it is 65536 bytes or fewer |
| `it_wait` | `it wait`, for 50 seconds at most in one call |
| `it_actions` · `it_action` · `it_ack` | `it actions`, `it action` and `it ack` |

The server runs the `it` program for each tool and hands back what it printed, so It decides what a tool may do where it decides it for the command: a page under an id that belongs to another conversation answers `conflict`, and a stale revision does too.

Three things are not as the command has them.

- **A tool takes a page as text only.** It takes no file and no folder from the agent, and saves no file an action carried. A page's starting state is held to 24,000 characters, and a larger one is given with `it_patch` once the page is published.
- **`it_open` shows a page and leaves it whose it was.** The command makes a page the conversation's that shows it. The tool does that only where the agent gives `take`, so an agent asked to put another agent's page on a screen does not take what you do on it away from the agent that made it.
- **There is no tool for `it save`, `it delete`, `it site` or the tour.**

## Which conversation the pages belong to

A page belongs to the conversation that made it. `--session <name>` names the server's conversation. Without it, the conversation is named after the agent app, by the name the app gives for itself as it connects, so the pages it made are its own the next time the app starts the server. Where the app gives no name, each start is a new conversation.

One server is one conversation, however many chats the agent app has open. Two chats of the same app share its pages, and `it_wait` without a page's id takes the next thing you do on any of them, so an agent gives the id of the page it is waiting on. An event goes to one chat: the one that subscribed to that very page, or else the one that last subscribed to every page. An agent that publishes while another chat is subscribed to every page is told so, and how to hear its own page itself.

## Hearing what you do on a page

An agent app that takes MCP Events, as ChatGPT does, can subscribe to what you do, and a click then wakes the agent by itself: [below](#waking-an-agent-with-a-click) says how. In any other app nothing you do on a page arrives by itself. The agent calls `it_wait` after it publishes, and calls it again when the time is up.

An action is handed over once. If the agent app gives a call up just as you act, the server keeps the action and hands it to the next `it_wait`, so it is not lost with the call. `it_actions` lists what waits and takes nothing.

## Connecting an agent

Any app that starts an MCP server from a command can use It. It is given the command `it` and the words `mcp --session <name>`, with a name of its own for each app.

Where the app does not find `it` on its PATH, give the whole path, `~/.it/bin/it` written out in full (on Windows, `%USERPROFILE%\.it\bin\it.exe`). An app started from the desktop rather than from a terminal often has a shorter PATH than your shell has, so the whole path is the safer one there.

`it mcp` has been run with the protocol's own TypeScript client, which published a page, heard a click on it, answered on the page and marked the click as handled. Claude Code 2.1.341 started it and listed it as connected. No agent in an app has called one of its tools yet. What follows is each app's configuration as its own documentation describes it, and none of it has been tried.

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

An agent app with an add-on (Claude Code, Codex, OpenCode, Pi, Hermes) is served by the add-on, which brings what you do on a page into the conversation by itself, and is not given the server as well. [Agents](agents.md) says how to connect one.

The server answers a client that begins with a handshake, in the protocol's 2025-11-25, 2025-06-18, 2025-03-26 and 2024-11-05 revisions, and one that has none and says its revision in each request, in 2026-07-28.

## Agents that run on someone else's computers

ChatGPT and Grok run on their makers' computers, and neither can start a command on yours.

Grok's connectors reach an MCP server only at a public HTTPS address. `it mcp` serves no such address: It answers this machine alone until you turn the network on, and nothing of It is on the internet. Grok cannot use It through `it mcp` as it is.

ChatGPT reaches an MCP server at a public HTTPS address, or through OpenAI's [Secure MCP Tunnel](https://developers.openai.com/api/docs/guides/secure-mcp-tunnels), whose client runs on your machine and starts a command there. The command is `it mcp --session dot`, with the name given so that the server goes on from where it was when it is started again. Behind the tunnel, each page the agent publishes, each page and state it reads and each thing you do on its pages passes through OpenAI's service on its way to ChatGPT. After the server has changed, "Refresh tools" in the plugin's settings has ChatGPT read its tools again.

## Waking an agent with a click

The server has one event, `it.action`: you did something on a page of the agent's. An agent app that takes MCP Events subscribes to it with an address of its own and a secret. From then on the server sends each thing you do on this conversation's pages to that address, and the app starts a turn with it. The agent asks for one page, or, with no page named, for every page it has and will have.

- **What is sent** is the action as `it wait` prints it, with the page's state as it is then, so that the agent can answer at once. It is signed with the secret the app gave, as Standard Webhooks says.
- **Where it is sent** is an https address of a named host on the public internet, and only once that address has said back a challenge the server sent it. An address on your own network or machine is refused.
- **For how long**: a day at most, unless the app renews the subscription. An app can end one at any time.
- **Until it is taken**, it is It's to keep, as every click that waits is. The server sends it again four times over about a minute and a half. If the address still takes nothing, the click waits on its page, which says that it does, and is tried again within two minutes, for as long as the subscription lasts. Nothing is lost while your network is away. One that the address refuses for good is shown as something your agent could not do.
- **What is kept** is the subscriptions with their secrets, in `mcp/` in It's folder, in a file only you can read, so that the server goes on when it is started again. Two servers of one conversation share it.
- **While nobody runs the server, nothing is sent.** A click waits in the inbox, and goes as soon as the server is started again.

A click on a page that another agent made goes to that agent, and to no subscription here.
