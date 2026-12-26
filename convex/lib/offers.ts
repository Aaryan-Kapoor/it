// What the starts of each machine offer to choose: the models of each agent app there, as the app
// itself lists them, and its efforts (`machineModels`).
import { type StartModels, startModelsBefore, startModelsOf } from '@it/protocol'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'

const recordOf = (ctx: QueryCtx, machineId: Id<'machines'>) =>
  ctx.db
    .query('machineModels')
    .withIndex('by_machine', (q) => q.eq('machineId', machineId))
    .first()

/** What a machine offers. One that has said nothing since It kept this by itself has it in its own record. */
export async function offersOf(ctx: QueryCtx, machine: Doc<'machines'>): Promise<StartModels> {
  return startModelsOf((await recordOf(ctx, machine._id))?.startModels ?? machine.startModels)
}

/**
 * Keeps what a machine said it offers, in place of what it said before, and whether it asked the
 * apps for it. Where an app did not
 * answer just now, or answered with an error, and the machine has none of its models to say, as
 * one whose connector has only just started, the models the app named before stay, beside why
 * there are no newer ones: an app that is slow to answer has not lost its models.
 */
export async function keepOffers(ctx: MutationCtx, machine: Doc<'machines'>, said: unknown, asked: boolean): Promise<StartModels> {
  const had = await recordOf(ctx, machine._id)
  // Only names that an app gave: what a connector from before said of Claude Code was a list of It's own
  const before = had?.asked ? startModelsOf(had.startModels) : {}
  const kept = startModelsOf(said)
  for (const [route, offer] of Object.entries(kept)) {
    const last = before[route]
    if ((offer.why === 'late' || offer.why === 'failed') && !offer.models.length && last?.models.length) kept[route] = { ...last, why: offer.why }
  }
  if (!had) await ctx.db.insert('machineModels', { userId: machine.userId, machineId: machine._id, startModels: kept, asked })
  else if (had.asked !== asked || JSON.stringify(kept) !== JSON.stringify(had.startModels)) await ctx.db.patch(had._id, { startModels: kept, asked })
  const older = startModelsBefore(kept)
  if (JSON.stringify(older) !== JSON.stringify(machine.startModels ?? {})) await ctx.db.patch(machine._id, { startModels: older })
  return kept
}

/** A machine that is one of the person's no more offers nothing. */
export async function forgetOffers(ctx: MutationCtx, machineId: Id<'machines'>): Promise<void> {
  const had = await recordOf(ctx, machineId)
  if (had) await ctx.db.delete(had._id)
}
