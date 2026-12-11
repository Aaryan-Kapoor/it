// What the build before calls kept of a workspace's questions, written through that build's own
// schema (schema.ts beside this, which is its schema as it was): a workspace with a question
// open, and among its messages an answer the person chose to an earlier one. Answers the ids.
import { internalMutationGeneric } from 'convex/server'

export const questions = internalMutationGeneric({
  args: {},
  handler: async (ctx) => {
    const now = Date.now()
    const userId = await ctx.db.insert('users', { subject: 'owner', createdAt: now })
    const machineId = await ctx.db.insert('machines', {
      userId,
      name: 'laptop',
      publicKey: { kty: 'EC', crv: 'P-256', x: 'x', y: 'y' },
      revoked: false,
      createdAt: now,
      lastSeenAt: now,
    })
    const page = await ctx.db.insert('artifacts', {
      userId,
      slug: '.wbeforecallsbeforecall',
      title: '',
      lastVersion: 0,
      bytes: 0,
      createdAt: now,
      updatedAt: now,
      machineId,
      session: { harness: 'codex', id: 'thread-1' },
      agent: 'codex',
      tour: null,
    })
    const workspaceId = await ctx.db.insert('workspaces', {
      userId,
      key: 'wbeforecallsbeforecall',
      machineId,
      harness: 'codex',
      conversation: 'thread-1',
      folder: '/home/ana/files',
      title: 'Tidy my downloads',
      page,
      clientId: 'start-before-calls',
      createdAt: now,
      updatedAt: now,
    })
    await ctx.db.patch(page, { workspace: workspaceId })
    const open = await ctx.db.insert('workspaceNow', {
      userId,
      workspaceId,
      said: { text: 'I found 312 old files.', at: now },
      messages: 3,
      ask: {
        id: 'qopenopenopenopen',
        question: 'May I move 312 files to the Trash?',
        detail: 'They come to 4.1 GB.',
        code: 'mv ~/Downloads/old/* ~/.Trash/',
        options: [
          { value: 'move', label: 'Move them', primary: true },
          { value: 'keep', label: 'Keep them' },
        ],
        at: now,
      },
    })
    const asked = await ctx.db.insert('workspaceMessages', { userId, workspaceId, who: 'person', text: 'Tidy my downloads', at: now - 3000 })
    const answered = await ctx.db.insert('workspaceMessages', {
      userId,
      workspaceId,
      who: 'person',
      text: 'In the Documents folder',
      at: now - 2000,
      answers: { ask: 'qearlierearlier0', question: 'Where do the invoices go?', value: 'documents' },
    })
    const said = await ctx.db.insert('workspaceMessages', { userId, workspaceId, who: 'agent', text: 'I found 312 old files.', at: now - 1000 })
    return { open, asked, answered, said }
  },
})
