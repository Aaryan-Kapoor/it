// What a person is told of the conversation their agent ran It in, as the native program has it.
// Said here in its own words, so that a change of them is a change here.
const TYPE_IT =
  'Type /reload-plugins in this chat, so that what you do on It’s pages reaches me without you telling me. If I’m still replying, it takes effect when I’m done.'
const REACHES = 'What you do on It’s pages already reaches this thread through T3 Code.'

/** In Claude Code: outside T3 Code, in one of its threads, and where It cannot tell which. The second of each is for one too old to load an add-on into an open conversation. */
export const CLAUDE = {
  alone: TYPE_IT,
  thread: `${REACHES} Type /reload-plugins here too, so it also reaches me in the middle of a reply.`,
  either: `${TYPE_IT} In a T3 Code thread it reaches me already, and typing it lets it reach me in the middle of a reply too.`,
}
export const OLD_CLAUDE = {
  alone: 'Start a new Claude Code chat to use It. This Claude Code is too old to load It’s add-on into this one.',
  thread: REACHES,
  either:
    'Start a new Claude Code chat to use It: this Claude Code is too old to load It’s add-on into this one. In a T3 Code thread there’s no need: what you do on It’s pages reaches the thread through T3 Code.',
}
export const CODEX = {
  alone:
    'Quit Codex and start it again now, then choose “Trust all and continue” when it asks to review hooks. Until then, Codex may ask you to approve every `it` command I run, and It’s hooks don’t run. In a terminal, `codex resume --last` brings this chat back.',
  thread:
    'What you do on It’s pages reaches this thread through T3 Code, even while I’m replying. Codex never asks about It’s hooks here, so there’s nothing to approve.',
  either:
    'If you’re using Codex in a terminal or its desktop app, quit it and start it again now, then choose “Trust all and continue” when it asks to review hooks: until then it may ask you to approve every `it` command I run. In a T3 Code thread there’s nothing to approve: what you do on It’s pages reaches the thread through T3 Code.',
}
export const PI = 'Type /reload in this chat, so that what you do on It’s pages reaches me.'
export const OPENCODE = 'Quit OpenCode and start it again, then open this chat and send me a message, so that what you do on It’s pages reaches me.'
