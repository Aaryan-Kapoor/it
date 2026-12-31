import { defineSchema, defineTable } from 'convex/server'
import { v } from 'convex/values'

export const addonRuntime = v.object({
  state: v.union(v.literal('active'), v.literal('inactive'), v.literal('unverified'), v.literal('incompatible')),
  version: v.optional(v.string()),
  idle: v.optional(v.boolean()),
  /** The app runs an earlier build of the add-on than the one installed, which still takes clicks until the app is restarted. */
  outdated: v.optional(v.boolean()),
  detail: v.string(),
})
export const session = v.object({ harness: v.string(), id: v.string() })
export const fileEntry = v.object({ path: v.string(), size: v.number(), sha256: v.string() })
export const button = v.object({ label: v.string(), action: v.string() })
/**
 * What made a code, and so what made the session or the machine that came of it. `byMachine`
 * is the machine it descends from: the machine that asked for the code, or the one the session
 * that asked for it descends from in its turn. `bySession` is there when it was a session that
 * asked. Revoking a machine ends everything that names it here, and so does the owner ending
 * a session. A session's record goes a day after it ends, and what it let in may stay: that
 * still names the machine the session descended from, which is how it is found from above.
 * Only the machine the service enrols for itself names nothing: nobody invited it.
 */
const invitedBy = { byMachine: v.optional(v.id('machines')), bySession: v.optional(v.id('sessions')) }

export const expectedOwner = v.object({ machineId: v.id('machines'), session })
export const publicationResult = v.object({
  slug: v.string(),
  version: v.number(),
  url: v.string(),
  superseded: v.boolean(),
  anothers: v.optional(v.boolean()),
  ownerChanged: v.optional(v.boolean()),
  tourConflict: v.optional(v.boolean()),
  elsewhere: v.optional(v.boolean()),
  took: v.optional(v.boolean()),
})

/**
 * What one tab of a display last said of itself (`displays.report`), by the backend's clock:
 * whether it was visible, and what it showed, as a showing of the display's own and its page's
 * version. The shape is the one earlier local builds of It wrote, so that a database of theirs loads.
 */
const tabReport = v.object({
  tab: v.string(),
  sequence: v.number(),
  at: v.number(),
  epoch: v.number(),
  phase: v.union(v.literal('none'), v.literal('loading'), v.literal('shown'), v.literal('failed')),
  visible: v.boolean(),
  artifactId: v.optional(v.id('artifacts')),
  version: v.optional(v.number()),
})

/** What a machine offers to choose for one way of starting: its models, each as the app's command takes it and as a person reads it, and its efforts. */
export const startModelOffer = v.object({
  models: v.array(v.object({ id: v.string(), label: v.string(), efforts: v.optional(v.array(v.string())) })),
  efforts: v.array(v.string()),
})

export default defineSchema({
  // A person. There is one, whose subject is `owner`, made when the first machine is enrolled.
  users: defineTable({
    subject: v.string(),
    createdAt: v.number(),
    deletedAt: v.optional(v.number()),
    /** Where a build that was never released kept how things stand with the tour. It is in `tours` now, and this is neither read nor written. */
    tour: v.optional(v.any()),
  })
    .index('by_subject', ['subject'])
    .index('by_deleted', ['deletedAt']),

  // A person's running totals, kept apart from the person's own record (see lib/tally.ts):
  // clicks not yet handed to an agent, and publishes begun and not finished, by number and by
  // the bytes they declared. Both of the latter count against the quota.
  tallies: defineTable({
    userId: v.id('users'),
    waiting: v.number(),
    stagingCount: v.number(),
    stagingBytes: v.number(),
    /** The bytes of the files sent with actions that It holds for the person, kept or still arriving. */
    fileBytes: v.optional(v.number()),
    /** The last number given out in the one order the person's clicks and stops are written in (see lib/tally.ts). None until the first is. */
    sequence: v.optional(v.number()),
  }).index('by_user', ['userId']),

  // How things stand with the tour an agent gives of It, kept apart from the person's own
  // record as their totals are. Every function reads that record to know who is asking, and an
  // agent that waits to give the tour says so every few seconds: written there, each saying
  // would have had everything a display shows asked for again, and stood in the way of
  // whatever else was being written for the person at that moment. Until when an agent has
  // said it is waiting, and which agent app that is; when the person last asked for the tour
  // on the site, and when an agent last took such an asking up; and when a tour was last
  // finished, or the person said they wanted none.
  tours: defineTable({
    userId: v.id('users'),
    waitingUntil: v.optional(v.number()),
    waitingId: v.optional(v.string()),
    waitingCancelled: v.optional(v.boolean()),
    by: v.optional(v.string()),
    askedAt: v.optional(v.number()),
    takenAt: v.optional(v.number()),
    doneAt: v.optional(v.number()),
  }).index('by_user', ['userId']),

  // Whether the agent a page belongs to is at work: since when a turn of a conversation has
  // been running, as the machine it runs on said, and when that turn ended. A machine says so
  // of a conversation it has handed something done on a page to, and of one whose add-on says a
  // turn of it is running, and each conversation on a machine has one record, written again in
  // place. Both times are this backend's own, taken as it is told. Kept apart from the machine's
  // record, which every page that is open and the list of machines read: a turn begins and ends
  // far oftener than anything else about a machine changes, and written there, each would have
  // had all of that asked for again.
  turns: defineTable({
    userId: v.id('users'),
    machineId: v.id('machines'),
    harness: v.string(),
    sessionId: v.string(),
    since: v.number(),
    endedAt: v.optional(v.number()),
    // Where the turn was running when the machine's connector started again knowing nothing of
    // it: It had stopped there, and the turn is taken to have ended then (`forgetTurns`). Or where
    // the connector said itself that a run It made was cut off so, as of an app that tells no turns
    cut: v.optional(v.boolean()),
  })
    .index('by_conversation', ['machineId', 'harness', 'sessionId'])
    .index('by_user', ['userId'])
    .index('by_ended', ['endedAt']),

  // When a conversation was last heard from again on a machine, as that machine numbers such
  // times (`returns` on the machine). What the machine set aside for the conversation before then
  // is given back, and a setting aside that was decided before then sets nothing aside: a
  // delivery that gives up just as its conversation comes back is told apart from one that
  // gives up after, by the number each taking of a click is made under. One record for each
  // conversation a machine has heard from again, kept for a month after the last time. Kept
  // apart from the machine's record for what `turns` is kept apart for.
  deliveryReturns: defineTable({
    userId: v.id('users'),
    machineId: v.id('machines'),
    harness: v.string(),
    sessionId: v.string(),
    generation: v.number(),
    at: v.number(),
  })
    .index('by_user', ['userId'])
    .index('by_machine_session', ['machineId', 'harness', 'sessionId'])
    .index('by_at', ['at']),

  // A browser that was paired, for as long as it stays paired. What its cookie holds is a
  // secret that is never kept here: only the hash of it, which is what it is found by.
  sessions: defineTable({
    userId: v.id('users'),
    secretHash: v.string(),
    /** `owner` is a browser paired with `it site`, which may do all a person can. `screen` is another display the owner paired, which may show pages and answer them. */
    role: v.union(v.literal('owner'), v.literal('screen')),
    createdAt: v.number(),
    /** When the browser last asked for a token, to within the hour. A session nothing has asked with for a year is ended. */
    lastSeenAt: v.number(),
    /** When the browser was last given its cookie, which lasts a year from then: at pairing, and again whenever it asks for a token with one more than a day old. */
    cookieAt: v.number(),
    /** Server-issued replay deadlines. One per UTC day, at most seven active deadlines. */
    replayUntil: v.optional(v.array(v.number())),
    /** Set when the session ends, however it ends. From then on the session is nobody. */
    endedAt: v.optional(v.number()),
    ...invitedBy,
  })
    .index('by_secret', ['secretHash'])
    // Those of a person that have not ended are read with `endedAt` given as nothing
    .index('by_user', ['userId', 'endedAt'])
    .index('by_ended', ['endedAt'])
    .index('by_seen', ['lastSeenAt'])
    .index('by_machine', ['byMachine', 'endedAt'])
    .index('by_session', ['bySession', 'endedAt']),

  // A code that lets one browser in, or one machine. Kept only as its hash, good for ten
  // minutes, and used once.
  invites: defineTable({
    userId: v.id('users'),
    codeHash: v.string(),
    role: v.union(v.literal('owner'), v.literal('screen'), v.literal('machine')),
    createdAt: v.number(),
    expiresAt: v.number(),
    usedAt: v.optional(v.number()),
    ...invitedBy,
  })
    .index('by_code', ['codeHash'])
    .index('by_user', ['userId'])
    .index('by_expiry', ['expiresAt'])
    .index('by_machine', ['byMachine', 'expiresAt'])
    .index('by_session', ['bySession', 'expiresAt']),

  // A browser the person has paired, as the display it is. `key` only selects it; it is never a credential.
  displays: defineTable({
    userId: v.id('users'),
    key: v.string(),
    name: v.optional(v.string()),
    generatedName: v.string(),
    createdAt: v.number(),
    lastSeenAt: v.number(),
    /** Raised when the display is signed out, which it is whenever its session ends, and when it is forgotten. Showings opened before it stop working. */
    epoch: v.number(),
    /** What an agent asked this display to show, and when. */
    showing: v.optional(v.object({ artifactId: v.id('artifacts'), at: v.number() })),
    push: v.optional(v.object({ endpoint: v.string(), p256dh: v.string(), auth: v.string() })),
    /** What each tab of it last said of itself, where an earlier build kept that here. It is read where `presence` has nothing, and is no longer written. */
    reports: v.optional(v.array(tabReport)),
    /** When the newest of `reports` was said, so that the hourly cleaning finds the displays whose every report has run out. */
    reportedAt: v.optional(v.number()),
    /** When the display was registered, by someone standing at it. Later uses are kept in `presence`, as are what its tabs say now: `reports` and `reportedAt` here are only what an earlier build wrote. */
    usedAt: v.optional(v.number()),
    /** Set where the person said that agents may not show pages or send notifications on this display. */
    agentsOff: v.optional(v.boolean()),
    /** When the person last changed that, so that an older press of the switch, which waited in a browser, does not undo it. */
    agentsAt: v.optional(v.number()),
    /**
     * The page this display is locked to, and when: it keeps to that page, and no agent brings
     * another up here. Every display of one browser's pairing has the same lock.
     */
    lockedTo: v.optional(v.object({ artifactId: v.id('artifacts'), at: v.number() })),
    /** When the page this display was locked to was deleted, which ended the lock, until whoever is at the display has read that, or another page is asked onto it. */
    lockEnded: v.optional(v.number()),
    /** The session of the browser that registered it: forgetting the display ends that session, and that session ending signs the display out. */
    sessionId: v.id('sessions'),
    /** Earlier pairings of this display, whose invitations are ended when it is forgotten. */
    previousSessions: v.optional(v.array(v.id('sessions'))),
    /** What kind of screen it is, as its browser's own name for itself said when it registered, whether it reached It at this machine's own address, and when it last said that it had the site open. For the counts of how It is used, and nothing else. */
    screen: v.optional(v.union(v.literal('phone'), v.literal('tablet'), v.literal('computer'), v.literal('tv'))),
    local: v.optional(v.boolean()),
    reachedAt: v.optional(v.number()),
  })
    .index('by_user', ['userId'])
    .index('by_user_key', ['userId', 'key'])
    .index('by_session', ['sessionId'])
    .index('by_push_endpoint', ['push.endpoint'])
    .index('by_reported', ['reportedAt']),

  // What a display says of itself as it is used (`displays.report`), apart from the display's own
  // record. That record is read by a tray and by much of the site, and a report written onto it a
  // few times a minute would have every one of those read again each time. One per display.
  presence: defineTable({
    userId: v.id('users'),
    displayId: v.id('displays'),
    /** What each of its tabs last said, at most sixteen, and only of the sign-out number they were said under. */
    reports: v.optional(v.array(tabReport)),
    /** When the newest of `reports` was said, so that the hourly cleaning finds the ones whose every report has run out. */
    reportedAt: v.optional(v.number()),
    /** When the person last clicked, tapped or typed on the site there, to within ten seconds. */
    usedAt: v.optional(v.number()),
    /** How large the site's window there was, in CSS pixels, as its newest tab to say so said, and when: what the site draws the display as (`screenShape`). Kept when its reports run out. */
    viewport: v.optional(v.object({ width: v.number(), height: v.number(), at: v.number() })),
  })
    .index('by_display', ['displayId'])
    .index('by_user', ['userId'])
    .index('by_reported', ['reportedAt']),

  // A display the person told It to forget. Its key is refused from then on, so a browser that
  // was closed at the time cannot quietly register itself again when it is next opened.
  forgotten: defineTable({ userId: v.id('users'), key: v.string(), at: v.number() })
    .index('by_user_key', ['userId', 'key'])
    .index('by_at', ['at']),

  // A machine where agents run, tied to the key its connector made at enrollment.
  machines: defineTable({
    userId: v.id('users'),
    name: v.string(),
    publicKey: v.object({ kty: v.literal('EC'), crv: v.literal('P-256'), x: v.string(), y: v.string() }),
    revoked: v.boolean(),
    /** When it was revoked, or when cleanup last left its record in place because a page still names it. */
    revokedAt: v.optional(v.number()),
    createdAt: v.number(),
    lastSeenAt: v.number(),
    connectorVersion: v.optional(v.string()),
    /** The system it runs on, as its connector names it: `linux`, `darwin`, `win32`. */
    system: v.optional(v.string()),
    /** That it reopens closed conversations on its system, as a machine on Windows says of itself: an It from before one did there says nothing (see `wakesOn`). */
    reopens: v.optional(v.boolean()),
    /** When it first said so. What was switched on for it before then never reopened anything, and is let go of (see `machines.ts`). */
    reopensFrom: v.optional(v.number()),
    // Why its connector hands nothing to an agent for now, where that is so: it does not fit this It, or has not yet been able to ask
    paused: v.optional(v.string()),
    /** The newest version of It this machine has learned is out, where it looks for one. */
    latest: v.optional(v.string()),
    /**
     * An upgrade of this machine that the person asked for on the site, and how far it has got:
     * asked for, at work, failed with why, put in place and starting again as it (on Windows,
     * where the service ends and its launcher starts the new program), or installed and waiting
     * for It to be started again by hand where nothing starts it by itself. Gone once the
     * machine reports a newer version. The site says that one still asked for, at work or
     * starting again once an upgrade has had as long as one takes did not finish.
     */
    upgrade: v.optional(
      v.object({
        at: v.number(),
        state: v.union(v.literal('asked'), v.literal('working'), v.literal('restarting'), v.literal('failed'), v.literal('installed'), v.literal('done')),
        why: v.optional(v.string()),
        version: v.optional(v.string()),
      }),
    ),
    /**
     * Turning It's add-on back on in an agent app that has it turned off, as the person asked
     * on the site, one entry for each app, and how far it has got: asked, being done by the
     * machine, done, or failed with why in a sentence. An entry that is asked for or at work
     * and has said nothing more for `TURN_ON_MS` was cut short.
     */
    turnOn: v.optional(
      v.array(
        v.object({
          harness: v.string(),
          at: v.number(),
          state: v.union(v.literal('asked'), v.literal('working'), v.literal('failed'), v.literal('done')),
          why: v.optional(v.string()),
        }),
      ),
    ),
    /**
     * The hooks of It's that an agent app on the machine asks the person to approve, as the app
     * itself lists them there: when each runs and what it runs, with `token`, which stands for
     * exactly these. Or why they cannot be approved from the site, in a sentence. One entry for
     * each app that waits, and none from an It that takes no approval from the site.
     */
    review: v.optional(
      v.array(
        v.object({
          harness: v.string(),
          token: v.optional(v.string()),
          hooks: v.optional(v.array(v.object({ event: v.string(), command: v.string() }))),
          why: v.optional(v.string()),
        }),
      ),
    ),
    /** The apps for which the machine says that it takes an approval of It's hooks from the site: none from an It that does not know of it. */
    approves: v.optional(v.array(v.string())),
    /**
     * The person's approval of those, given on the site, one entry for each app: of which hooks,
     * by their `token` and as the person was shown them, and how far it has got, as with `turnOn`. `open` says of one that is done
     * whether the conversations open in the app's terminals took it up as well. One that is asked
     * for or at work and has said nothing more for `APPROVE_MS` was cut short.
     */
    approve: v.optional(
      v.array(
        v.object({
          harness: v.string(),
          token: v.string(),
          hooks: v.array(v.object({ event: v.string(), command: v.string() })),
          at: v.number(),
          state: v.union(v.literal('asked'), v.literal('working'), v.literal('failed'), v.literal('done')),
          why: v.optional(v.string()),
          open: v.optional(v.boolean()),
        }),
      ),
    ),
    /** When its connector said it was stopping, if it has and has not been heard from since: the machine is off from then, and not only once it has been quiet for a while. */
    offAt: v.optional(v.number()),
    /** What the connector found installed, and what the person asked to be connected. */
    harnesses: v.optional(
      v.array(
        v.object({ id: v.string(), version: v.optional(v.string()), addon: v.string(), detail: v.optional(v.string()), runtime: v.optional(addonRuntime) }),
      ),
    ),
    wanted: v.optional(v.array(v.string())),
    /** The agent apps whose closed conversations may be reopened on this machine for a click, and since when. The person's alone to say, from a browser of their own. */
    wakes: v.optional(v.array(v.object({ harness: v.string(), since: v.number() }))),
    // The agent apps the person has switched reopening off for on this machine: it is not switched on for them again by anything but the person
    wakesOff: v.optional(v.array(v.string())),
    /** That its connector reopens a conversation in the mode chosen for it, as it says in its reports. */
    modes: v.optional(v.union(v.boolean(), v.array(v.string()))),
    /**
     * The permission mode the person chose for each agent app's reopened conversations on this
     * machine, by its name (`WAKE_MODES`). An app with none is `automatic` (see `wakeModeOf`). Only
     * they choose, from a browser of their own.
     */
    wakeModes: v.optional(v.array(v.object({ harness: v.string(), mode: v.string() }))),
    /** When each of those choices was last changed for an app: whether it is connected, whether it is reopened, and how. An older press, which waited in a browser, does not undo it. */
    chosenAt: v.optional(v.array(v.object({ harness: v.string(), what: v.union(v.literal('app'), v.literal('wake'), v.literal('mode')), at: v.number() }))),
    /**
     * The starts its connector can make, by their routes (`startRoute`): an app's name, or a way
     * and an app's name, as `t3:codex`. A workspace is started on a machine only for a route it
     * names here, as its connector last said in its report. An It from before workspaces says none.
     */
    starts: v.optional(v.array(v.string())),
    /** The folders its conversations have run in, newest first, as its connector last said: what the composer offers for this machine. */
    folders: v.optional(v.array(v.object({ path: v.string(), name: v.string(), at: v.number() }))),
    /**
     * The models and the efforts a start may choose, by the route of each way of starting, as its
     * connector last said (`StartModels`, kept as `startModelsOf` cleans it). A start chooses a
     * model or an effort only where this offers it for its route.
     */
    startModels: v.optional(v.record(v.string(), startModelOffer)),
    /** The conversations this machine is running now because It reopened them, each since when, and whether someone has asked for it to be stopped. */
    runs: v.optional(
      v.array(
        v.object({
          harness: v.string(),
          sessionId: v.string(),
          since: v.number(),
          stop: v.optional(v.boolean()),
          run: v.optional(v.string()),
          /** What the bar above its page says of how it was reopened, where that is not as the person chose: see `CODEX_UNREVIEWED`. */
          note: v.optional(v.string()),
        }),
      ),
    ),
    /**
     * The last few conversations a person stopped, when, and where the stop stands in the order
     * the person's clicks and stops are written in (`sequence`): what was waiting for one by then
     * is not reopened for. A stop with no place in that order was made before stops had one, and
     * is before every click that has one. One that waited in a browser for It says when it was
     * pressed as well, before the moment It had it.
     */
    stops: v.optional(
      v.array(
        v.object({
          harness: v.string(),
          sessionId: v.string(),
          at: v.number(),
          pressed: v.optional(v.number()),
          run: v.optional(v.string()),
          sequence: v.optional(v.number()),
        }),
      ),
    ),
    /**
     * That the stops kept here from before stops had a place in that order have been seen to:
     * what each took and its own steps left waiting is dropped in steps of its own
     * (`artifacts.clearOldStops`). A machine that has not been looked at yet says nothing.
     */
    stopsCleared: v.optional(v.boolean()),
    /**
     * The Claude Code conversations open at a person's keyboard on this machine whose add-on its
     * connector does not hear, as one that was already open when the add-on was installed or
     * updated has not loaded it: each by its id, with when it was opened, and nothing of whose
     * or what it is. Its connector says so whenever that changes.
     */
    notLoaded: v.optional(v.array(v.object({ harness: v.string(), sessionId: v.string(), since: v.number() }))),
    /** The last few conversations that could not be reopened, when, and why in the connector's own words: never what a command printed. */
    // `kept`: said by the backend itself of a machine whose It is too old for the mode chosen, and kept until a run of that conversation begins
    fails: v.optional(v.array(v.object({ harness: v.string(), sessionId: v.string(), at: v.number(), why: v.string(), kept: v.optional(v.boolean()) }))),
    /** When it was last written down that this machine, revoked, asked for a token: said once an hour and not each time. */
    refusalSaidAt: v.optional(v.number()),
    /** The earlier identity of the same computer whose place this one took, if it took one's. */
    replaces: v.optional(v.id('machines')),
    /** And the later identity that took this one's place, so that what was on its way here finds where to go. */
    replacedBy: v.optional(v.id('machines')),
    /**
     * How many times a conversation has been heard from again on this machine. Each such time
     * takes the next number as its own (`deliveryReturns`), so that one is always told from the
     * one before it, also once the record of the one before has been let go of.
     */
    returns: v.optional(v.number()),
    ...invitedBy,
  })
    .index('by_user', ['userId', 'revoked'])
    .index('by_revoked', ['revoked', 'revokedAt'])
    .index('by_machine', ['byMachine', 'revoked'])
    .index('by_session', ['bySession', 'revoked'])
    // The machines whose stops from before stops had a place have not been seen to yet
    .index('by_stops_cleared', ['stopsCleared']),

  projects: defineTable({
    userId: v.id('users'),
    key: v.string(),
    name: v.string(),
    createdAt: v.number(),
  }).index('by_user_key', ['userId', 'key']),

  // A page. Its bytes are kept by the content service; this is everything else.
  artifacts: defineTable({
    /** A tour's mark, null after ordinary publication, taking or rollback, and absent on unchecked legacy pages. */
    tour: v.optional(v.union(v.null(), v.object({ name: v.string(), identity: v.string() }))),
    userId: v.id('users'),
    slug: v.string(),
    title: v.string(),
    projectId: v.optional(v.id('projects')),
    currentVersion: v.optional(v.number()),
    lastVersion: v.number(),
    /** The highest version that has ever gone live. A publish below it lost the race and must not go live later. */
    highestLive: v.optional(v.number()),
    bytes: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
    /** Who made it and should hear about clicks: the machine, the conversation, and a label for people. */
    machineId: v.optional(v.id('machines')),
    session: v.optional(session),
    agent: v.optional(v.string()),
    /** When the conversation that has it last opened it (`displays.show`): a workspace bound afterwards shows the one its conversation opened last. */
    openedAt: v.optional(v.number()),
    pinned: v.optional(v.boolean()),
    folder: v.optional(v.string()),
    order: v.optional(v.number()),
    /** Clicks on this page not yet handed to an agent. */
    waiting: v.optional(v.number()),
    /** The number the last action recorded on this page was given (`actions.seq`). */
    actionSeq: v.optional(v.number()),
    /** When a person last stopped the agent from this page: what was done on the page up to then is delivered to nobody, whoever the page belongs to by now. */
    stoppedThrough: v.optional(v.number()),
    /** Where that stop stands in the order the person's clicks and stops are written in, which is what tells what was done up to it. A page stopped before stops had a place has none. */
    stoppedSequence: v.optional(v.number()),
    /**
     * The call of this page's, or of the workspace this record is, that the person put away without
     * answering it, in its agent's sentence, and when: its agent is told so with the next thing the
     * person does or types for it (`actions.record`), and it is let go of then, or when its agent
     * calls again or takes its call back.
     */
    callAway: v.optional(v.object({ sentence: v.string(), at: v.number() })),
    /** What the page's agent last said above the page, in its own words, and when. */
    said: v.optional(v.object({ text: v.string(), at: v.number() })),
    /**
     * Set on the one record of a workspace's own that holds what the workspace is sent (its start,
     * and what the person types to it), so that those travel by the actions' own delivery. Such a
     * record is never published, and is no page: nothing that finds a page by its id or its slug
     * finds it (`ownArtifact`, `artifactBySlug`), and no list of pages shows it. Its slug is the
     * workspace's id after a dot, which is no slug a page may have.
     */
    workspace: v.optional(v.id('workspaces')),
  })
    .index('by_user_slug', ['userId', 'slug'])
    .index('by_user_updated', ['userId', 'updatedAt'])
    .index('by_pinned_updated', ['pinned', 'updatedAt'])
    .index('by_user_conversation', ['userId', 'session.harness', 'session.id'])
    // Whether any page still names a machine, which is what keeps a revoked machine's record
    .index('by_machine', ['machineId']),

  publications: defineTable({
    userId: v.id('users'),
    machineId: v.id('machines'),
    key: v.string(),
    requestHash: v.optional(v.string()),
    artifactId: v.id('artifacts'),
    version: v.number(),
    createdAt: v.number(),
    result: v.optional(publicationResult),
    abandoned: v.optional(v.boolean()),
  })
    .index('by_user_key', ['userId', 'key'])
    .index('by_artifact_n', ['artifactId', 'version'])
    .index('by_created', ['createdAt']),

  versions: defineTable({
    /** The tour page and state this upload may replace, checked again when it goes live. */
    tour: v.optional(v.object({ name: v.string(), identity: v.string(), version: v.optional(v.number()), revision: v.number() })),
    artifactId: v.id('artifacts'),
    userId: v.id('users'),
    n: v.number(),
    files: v.array(fileEntry),
    bytes: v.number(),
    status: v.union(v.literal('staging'), v.literal('live'), v.literal('retired')),
    createdAt: v.number(),
    publicationId: v.optional(v.id('publications')),
    /** The title this version was published with. It becomes the page's title when the version goes live. */
    title: v.optional(v.string()),
    /** Who published it, and whether they said they were taking the page over. Acted on when the version goes live. */
    by: v.optional(
      v.object({
        machineId: v.id('machines'),
        session: v.optional(session),
        agent: v.optional(v.string()),
        take: v.boolean(),
        agentExplicit: v.optional(v.boolean()),
        expectedOwner: v.optional(expectedOwner),
        /** Published as a page of that conversation's own making: not shown where the id is by then another conversation's page. */
        own: v.optional(v.boolean()),
      }),
    ),
  })
    .index('by_artifact_n', ['artifactId', 'n'])
    .index('by_artifact_status', ['artifactId', 'status', 'n'])
    .index('by_status_created', ['status', 'createdAt']),

  // The agent's part of a page's state, as JSON text. Text, because a page may use any keys it
  // likes and the database's own objects may not. What the page keeps for itself is in
  // `stored`, one record for each value: here it is only in a state last written before that
  // was so, under the key `_page`, until the state is next written. `revision` is the page's
  // revision when the agent's part last changed.
  // `agentAt` is when the page's agent last changed the state, as opposed to the page itself:
  // it is how the site tells that an agent has answered what was done on the page
  states: defineTable({ artifactId: v.id('artifacts'), userId: v.id('users'), json: v.string(), revision: v.number(), agentAt: v.optional(v.number()) }).index(
    'by_artifact',
    ['artifactId'],
  ),

  // The state a publish asked for its page to start with, kept with that publish until it is
  // shown: a publish that is given up on, or loses to another, starts nothing.
  starts: defineTable({ versionId: v.id('versions'), artifactId: v.id('artifacts'), json: v.string() })
    .index('by_version', ['versionId'])
    .index('by_artifact', ['artifactId']),

  // Which revision each page's state is at, by itself: a state can be half a megabyte, and
  // whoever only needs to know whether it has changed should not have to read it. With it,
  // when the page's agent last changed the state, which is nothing where it never did. A
  // record from before that was kept here does not say, and the state is read for it.
  //
  // It also keeps count of what the page holds, so that a change to one value is made without
  // reading the rest: the revision at which the agent's part last changed and how large that
  // part is, how many values the page keeps for itself and how large they are together, how
  // many names it took a value away from are still kept (`gone`), and the revision before which
  // a display is sent the whole state again rather than what changed (`floor`). A record that
  // does not say how many values the page keeps has none of these, and they are counted afresh.
  //
  // `keptFrom` is the revision at which everything the page keeps was last written afresh, as
  // a change to thousands of its values at once is made. A record of a value from before that
  // revision is no part of the state, and waits to be removed.
  revisions: defineTable({
    artifactId: v.id('artifacts'),
    revision: v.number(),
    agentAt: v.optional(v.number()),
    agentRevision: v.optional(v.number()),
    agentBytes: v.optional(v.number()),
    keys: v.optional(v.number()),
    keptBytes: v.optional(v.number()),
    gone: v.optional(v.number()),
    floor: v.optional(v.number()),
    keptFrom: v.optional(v.number()),
  }).index('by_artifact', ['artifactId']),

  // What a page keeps for itself with It.store, one record for each name it keeps something
  // under: a page that changes one value writes that value alone, and a display that shows the
  // page is sent that value alone. A name the page took its value away from is kept a while
  // with no value (`gone`), so that a display which had the value is told that it went.
  // `revision` is the page's revision when the value was last set or taken away, and `bytes`
  // is what the value comes to in the page's state as JSON, under its name. Each index ends in
  // the revision, so that the records from before the page's `keptFrom` are never read as its state.
  stored: defineTable({
    artifactId: v.id('artifacts'),
    key: v.string(),
    /** JSON text. Absent where the value was taken away. */
    json: v.optional(v.string()),
    gone: v.boolean(),
    revision: v.number(),
    bytes: v.number(),
  })
    .index('by_artifact_key', ['artifactId', 'key', 'revision'])
    .index('by_artifact_gone', ['artifactId', 'gone', 'revision'])
    .index('by_artifact_revision', ['artifactId', 'revision']),

  // What a change that wrote all a page keeps afresh left behind and is still to be removed: the
  // records of the page's values from before the revision `before`, which is never later than
  // the page's `keptFrom`. It is written in the same function as the change, so no record is
  // left behind that is not noted here, and it goes with the last of them, or with the page.
  // They are removed a batch at a time, each batch asking for the next. `atOnce` is how many
  // records a batch removes, `nextAt` is when the next batch is due, by which one that never
  // came is found, and `turn` counts the times the removing was started, so that a batch from
  // before the last start does nothing.
  leftBehind: defineTable({
    artifactId: v.id('artifacts'),
    before: v.number(),
    atOnce: v.number(),
    nextAt: v.number(),
    turn: v.number(),
  })
    .index('by_artifact', ['artifactId'])
    .index('by_next', ['nextAt']),

  // Something a person did on a page. Stored before anything tries to deliver it.
  actions: defineTable({
    userId: v.id('users'),
    artifactId: v.id('artifacts'),
    displayId: v.optional(v.id('displays')),
    clientActionId: v.string(),
    name: v.string(),
    /** What the action carried, as JSON text. */
    payload: v.string(),
    contentVersion: v.number(),
    baseStateRevision: v.optional(v.number()),
    /** The page's title as it was at the version the person acted on, kept with the click so that it is still known when that version is gone. Empty where that version's title is not known. */
    title: v.string(),
    /** Whether the person was at the page when it was sent. The site says; the page cannot. */
    attended: v.optional(v.boolean()),
    /** When It received it, by its own clock. What is kept and for how long, and whether a repeat is the same click, go by this. */
    createdAt: v.number(),
    /**
     * The latest the person can have made it, as near as can be told, and never later than
     * `createdAt`: a click saved in a browser while It could not be reached arrives later than it
     * was made. The browser's word for when is only as good as its idea of the backend's clock,
     * and this is the latest moment that idea leaves open, so that what goes by it judges a click
     * older only where it certainly is. Its age, whether a stop came after it, and whether it may
     * reopen a conversation go by this. Clicks from before It kept this have none, and go by
     * `createdAt`.
     */
    madeAt: v.optional(v.number()),
    /** Where the click is on its way to the agent. */
    delivery: v.union(v.literal('pending'), v.literal('leased'), v.literal('handed_off')),
    /**
     * Where it should go: the machine and conversation that own the page. Delivery changes it in
     * three ways only: a click its machine gave up on is set aside with no machine (see
     * `parkedBy`) and given back when its conversation is heard from again, one whose page
     * changed hands meanwhile goes to the page's owner now, and one whose machine was removed is
     * left with no machine.
     */
    machineId: v.optional(v.id('machines')),
    harness: v.optional(v.string()),
    sessionId: v.optional(v.string()),
    /** Who is delivering it right now, and until when. */
    leaseMachineId: v.optional(v.id('machines')),
    /** The machine that gave up delivering it by itself. Until its page changes hands it is left out of what connectors are offered, and still waits for `it wait` and the site. */
    parkedBy: v.optional(v.id('machines')),
    /**
     * Which time of its conversation being heard from again on that machine was the last when it
     * was set aside, as `deliveryReturns` numbers them: the next time gives it back. None where
     * it was set aside before these were numbered, which is before the first.
     */
    parkedGeneration: v.optional(v.number()),
    /** When the person last asked, from the page, for it to be tried again after it was set aside. A machine that gave up on it before then forgets that it did. */
    retriedAt: v.optional(v.number()),
    /**
     * Why the machine it waits for will not start its conversation for it, in that machine's own
     * words, as a Claude Code conversation that is open without It's add-on is not: said on its
     * page for as long as it waits for that machine. Kept with the click, so that it is said
     * however many other conversations fail meanwhile, and offered to the machine with the
     * click, which then says it once, also after it starts again. Taken away by the machine once
     * it no longer holds the click back, and said of nothing a machine other than `by` holds.
     */
    heldBack: v.optional(v.object({ by: v.id('machines'), why: v.string() })),
    leaseExpiresAt: v.optional(v.number()),
    /**
     * The last taking of it to be handed over: the receipt that taking is known by, which the
     * machine that took it made, the conversation it was taken for, where it was taken for one,
     * the machine, and which time of that conversation being heard from again on that machine
     * was the last by then. Kept when the hold ends, so that a hand-over that was made can still
     * be confirmed by its receipt until the click is taken again. A taking with no receipt was
     * made by an It from before receipts, and a click with none of this was last taken by
     * functions from before it was kept.
     *
     * `earlier` holds the receipts of the takings before the last, the newest of them last and
     * at most thirty-two: a click is not taken again under a receipt that an earlier taking of
     * it was made under, however late the asking arrives. None where the click was taken once,
     * or was last taken by functions from before these were kept. `gaveUp` says that the taking
     * has given up on the click, which was set aside or sent on to its page's new owner for it:
     * said again once the click is back, that sets nothing aside.
     */
    claim: v.optional(
      v.object({
        receipt: v.optional(v.string()),
        session: v.union(session, v.null()),
        machineId: v.id('machines'),
        generation: v.optional(v.number()),
        earlier: v.optional(v.array(v.string())),
        gaveUp: v.optional(v.boolean()),
      }),
    ),
    route: v.optional(v.string()),
    /** The machine that said it was handed over, where a machine did: a machine that was at work on it and did not hand it over itself has lost it to that one. */
    handedBy: v.optional(v.id('machines')),
    handedAt: v.optional(v.number()),
    /** What became of the work the click started, as far as It can tell. */
    outcome: v.optional(v.union(v.literal('running'), v.literal('succeeded'), v.literal('failed'), v.literal('unknown'))),
    /** When its agent last said what became of it. The page's bar says no more of a failure once the agent has changed the page after this. */
    settledAt: v.optional(v.number()),
    /** The files it carried beside what it carried, in order, each received whole, and the record they are kept under. */
    attachment: v.optional(v.id('attachments')),
    files: v.optional(v.array(v.object({ name: v.string(), type: v.string(), size: v.number(), sha256: v.string() }))),
    /**
     * Its number among the actions recorded on its page, one more than the last, given under the
     * page's record so that one committed later always has a higher number. Absent from what was
     * recorded before It numbered them.
     */
    seq: v.optional(v.number()),
    /** Typed above a page by a paired screen's browser, and not the owner's: never offered under a workspace as the person's words (`byPerson`). */
    screenTyped: v.optional(v.literal(true)),
    /**
     * The workspace it is offered under (`offeredUnder`): the one whose own it is, where it is its
     * start or what the person typed to it, and the one whose conversation a page belongs to, where
     * the person did it on that page. The inbox offers these to the workspace's machine by themselves.
     */
    workspaceId: v.optional(v.id('workspaces')),
    /** The call it answered, where the small page of a call sent it (attention.ts): the call's id, and its agent's sentence, kept with the action since the call is closed by it. */
    call: v.optional(v.object({ id: v.string(), sentence: v.string() })),
    /** The call its agent made that the person put away without answering it, before they did this, in its agent's sentence: the agent is told it with this (`artifacts.callAway`). */
    callPutAway: v.optional(v.object({ sentence: v.string() })),
    /**
     * Its place in the one order all of the person's clicks and stops are written in, on whatever
     * page (`seq` is its number on its own page): taken in the step that records it, so that a
     * stop written before it has a lower number and one written after it a higher, whatever the
     * backend's clock said at either. A click recorded before clicks had a place has none, and is
     * before every stop that has one.
     */
    sequence: v.optional(v.number()),
    /** The stop that dropped it, by that stop's place in the same order, where a stop that has one did. */
    stoppedSequence: v.optional(v.number()),
  })
    .index('by_artifact_client', ['artifactId', 'clientActionId'])
    // A page's waiting clicks in the order `delivery.waitingPage` reads them: those recorded
    // before they were numbered first, then by number
    .index('by_artifact_seq', ['artifactId', 'delivery', 'seq'])
    // A page's clicks in the order they were written, those from before they had a place first:
    // what was done last on a page is told by this, and what a stop is to drop of it. Those
    // that wait are kept by when they were made as well, after their place, and by when they
    // arrived after that: of the ones with no place, a step of a stop that has none reads those
    // made up to its moment, and of those kept before It kept when a click was made, those that
    // arrived up to it, and no others
    .index('by_artifact_sequence', ['artifactId', 'sequence'])
    .index('by_artifact_delivery_sequence', ['artifactId', 'delivery', 'sequence', 'madeAt', 'createdAt'])
    .index('by_route', ['machineId', 'delivery', 'harness', 'sessionId', 'createdAt'])
    // By when each click was made: a harness's queue and a closed conversation are offered
    // clicks by these, so that what was made before Auto-wake's cutoff, or before a stop, is
    // outside what is read however late it arrived, and never takes a later click's place
    .index('by_route_made', ['machineId', 'delivery', 'harness', 'sessionId', 'madeAt'])
    .index('by_harness_made', ['machineId', 'delivery', 'harness', 'madeAt'])
    .index('by_attended_route_made', ['machineId', 'delivery', 'harness', 'sessionId', 'attended', 'madeAt'])
    // Waiting clicks from before It kept when a click was made, which are given one a batch at a time
    .index('by_delivery_made', ['delivery', 'madeAt'])
    .index('by_artifact', ['artifactId', 'createdAt'])
    .index('by_artifact_delivery', ['artifactId', 'delivery', 'createdAt'])
    .index('by_user_delivery', ['userId', 'delivery', 'createdAt'])
    .index('by_user_session', ['userId', 'delivery', 'harness', 'sessionId', 'createdAt'])
    // One person's clicks for one conversation by whose they are to deliver, oldest first: with
    // no machine and not set aside, they are the ones any of the person's machines may take
    .index('by_user_route', ['userId', 'delivery', 'harness', 'sessionId', 'machineId', 'parkedBy', 'createdAt'])
    // The same in the order they were written, which is the order a stop drops them by, and
    // those with no place in it by when they were made, which is what a stop that has none drops by
    .index('by_user_route_sequence', ['userId', 'delivery', 'harness', 'sessionId', 'machineId', 'parkedBy', 'sequence', 'madeAt', 'createdAt'])
    // The same by when each was made: a conversation held in a thread of T3 Code is asked for
    // only what was made after a moment, and what was made before it is outside what is read
    .index('by_user_route_made', ['userId', 'delivery', 'harness', 'sessionId', 'machineId', 'parkedBy', 'madeAt'])
    // What a machine set aside for a conversation, by which time of its being heard from again
    // was the last by then: a later time gives back what was set aside before it, and no more
    .index('by_user_parked', ['userId', 'delivery', 'harness', 'sessionId', 'machineId', 'parkedBy', 'parkedGeneration'])
    .index('by_delivery_created', ['delivery', 'createdAt'])
    .index('by_delivery_handed', ['delivery', 'handedAt'])
    .index('by_delivery_lease', ['delivery', 'leaseExpiresAt'])
    .index('by_lease_machine', ['leaseMachineId', 'delivery', 'createdAt'])
    // What waits for one machine's workspaces, workspace by workspace and oldest first in each.
    // Every other click has no workspace, and stands before all of these in the index, where a
    // read that begins after the empty id never comes to it
    .index('by_machine_workspace', ['machineId', 'delivery', 'workspaceId', 'madeAt']),

  // An agent the person started from It's site: one conversation, begun on a machine, in a
  // folder, by one agent app, and the pages that conversation makes. What it is sent travels as
  // actions on a record of its own (`page`). What changes as its agent works, its words and
  // what it says it is doing, is kept apart in `workspaceNow`, so that a list of pages, which
  // reads which workspace each belongs to, is not asked for again each time an agent says it.
  workspaces: defineTable({
    userId: v.id('users'),
    /** Its id (`WORKSPACE_ID`), which the site's address and the started app carry. */
    key: v.string(),
    machineId: v.id('machines'),
    harness: v.string(),
    /** `t3` where T3 Code holds the conversation in a thread. */
    via: v.optional(v.literal('t3')),
    /** The app's own id for the conversation, once It knows it (`workspaces.bind`). */
    conversation: v.optional(v.string()),
    folder: v.string(),
    /** One of `startModes(harness)`, or absent for the app's default. */
    mode: v.optional(v.string()),
    /** The model and the effort chosen for its start, as its machine offered them, or absent for the app's own default. */
    model: v.optional(v.string()),
    effort: v.optional(v.string()),
    title: v.string(),
    /** Who last named it: a name the person gave is not replaced by one the agent gives. */
    titledBy: v.optional(v.union(v.literal('person'), v.literal('agent'))),
    /** The record its actions are kept on. */
    page: v.id('artifacts'),
    /** Its start, as an action, which is recorded in the same step as the workspace is made. Its record goes a week after it was handed over, as every action's does. */
    start: v.optional(v.id('actions')),
    /** The id the site gave the start, by which the same start sent twice is one. */
    clientId: v.string(),
    /** The start's run, as its machine said it began: its name with It, and since when. */
    run: v.optional(v.object({ name: v.string(), since: v.number() })),
    /** How the start's run ended, as its machine said, with the app's exit code where it said one. */
    ended: v.optional(
      v.object({
        at: v.number(),
        outcome: v.union(v.literal('ok'), v.literal('failed'), v.literal('stopped')),
        failure: v.optional(v.string()),
        code: v.optional(v.number()),
      }),
    ),
    /** When its machine first took its start, first said the start's run began, and first said which conversation it runs in: the steps of its start, for the site to time. */
    claimedAt: v.optional(v.number()),
    beganAt: v.optional(v.number()),
    boundAt: v.optional(v.number()),
    /** Set where the person pinned it to the top of their workspaces. */
    pinned: v.optional(v.boolean()),
    /** When the person last asked for it to stop. */
    stoppedAt: v.optional(v.number()),
    /** The page it shows: the one its conversation last opened. */
    face: v.optional(v.id('artifacts')),
    /** The display it was started from. */
    startedOn: v.optional(v.id('displays')),
    /**
     * The display the person chose for it to appear on, which is asked to show its page once its
     * conversation opens one, and then let go of. Set with its start, or afterwards before it has a page.
     */
    showOn: v.optional(v.id('displays')),
    /**
     * Set while its start waits for the files the person sent with it: what they asked, and the
     * files' record (`attachments`). A workspace so held is nobody's to see, type to or begin
     * until its start is recorded, which takes the files once they have all arrived, and is
     * removed with its files where they never do.
     */
    held: v.optional(v.object({ attachment: v.id('attachments'), prompt: v.string() })),
    createdAt: v.number(),
    /** When something the person or its machine did last set it going, beside what its agent says (`workspaceNow`): not its name, its pin or its being put away. */
    updatedAt: v.number(),
    archivedAt: v.optional(v.number()),
  })
    .index('by_user_key', ['userId', 'key'])
    .index('by_user_client', ['userId', 'clientId'])
    .index('by_user_archived', ['userId', 'archivedAt', 'updatedAt'])
    .index('by_pinned_archived_updated', ['pinned', 'archivedAt', 'updatedAt'])
    .index('by_conversation', ['machineId', 'harness', 'conversation']),

  // What a workspace's agent last said, and what it says it is doing now, each with when. One
  // record for each workspace, written in place.
  workspaceNow: defineTable({
    userId: v.id('users'),
    workspaceId: v.id('workspaces'),
    said: v.optional(v.object({ text: v.string(), at: v.number() })),
    doing: v.optional(v.object({ text: v.string(), at: v.number() })),
    /** How many of its messages are kept, so that the oldest past `LIMITS.workspaceMessages` go without counting them. */
    messages: v.optional(v.number()),
    /** When the person last typed to it, or answered it. */
    heardAt: v.optional(v.number()),
    /** The last few lines its agent gave of what it was doing, oldest first, `LIMITS.workspaceDoings` at most: the newest is `doing` while that is not taken away. */
    doings: v.optional(v.array(v.object({ text: v.string(), at: v.number() }))),
    /** When its agent first said anything through It: what it is doing, its words, or a call. */
    firstHeardAt: v.optional(v.number()),
    /**
     * A question its agent had open under an It from before calls, where an agent asked with a
     * question and its answers, as that It kept it. Nothing reads it: the question is closed, as a
     * stop closed one, and its agent is told nothing. It is taken away a batch at a time
     * (`workspaces.settleOld`).
     */
    ask: v.optional(
      v.object({
        id: v.string(),
        question: v.string(),
        detail: v.optional(v.string()),
        code: v.optional(v.string()),
        options: v.array(v.object({ value: v.string(), label: v.string(), primary: v.optional(v.boolean()) })),
        at: v.number(),
      }),
    ),
  })
    .index('by_workspace', ['workspaceId'])
    .index('by_user', ['userId'])
    // The ones that still hold a question from an It before calls, which are few and soon none
    .index('by_ask', ['ask.at']),

  // A workspace's conversation as the site shows it: what the person typed to it, and what its
  // agent said with `it say`. The newest `LIMITS.workspaceMessages` of each are kept.
  workspaceMessages: defineTable({
    userId: v.id('users'),
    workspaceId: v.id('workspaces'),
    who: v.union(v.literal('person'), v.literal('agent')),
    text: v.string(),
    at: v.number(),
    /** The action it went as, where it is the person's. */
    actionId: v.optional(v.id('actions')),
    /**
     * Where it is the person's answer to a call: which call, in its agent's sentence. Its text is
     * the name of the action the call's small page sent. One an It from before calls kept, of an
     * answer chosen to a question, says which question, its words and the value chosen, and its
     * text is the answer's own words: it is read as a call of that question's words, and written
     * so a batch at a time (`workspaces.settleOld`).
     */
    answers: v.optional(v.union(v.object({ call: v.string(), sentence: v.string() }), v.object({ ask: v.string(), question: v.string(), value: v.string() }))),
    /** The files the person sent with it, as its action carries them: each file's name, kind and size, in the order they are numbered from 1. */
    files: v.optional(v.array(v.object({ name: v.string(), type: v.string(), size: v.number() }))),
  })
    .index('by_workspace', ['workspaceId', 'at'])
    .index('by_user', ['userId'])
    // The answers kept by an It from before calls, in the shape it kept them in, which are soon none
    .index('by_answered_before', ['answers.ask']),

  // An agent calling for the person with `it attention`, for a page: one of its conversation's,
  // or the record of its workspace's own where the call is the workspace's. One is open for a page
  // at a time. Its small page, where it carries one, is kept by the content service in a folder
  // of its own beside the page's versions, named for the call, and the call is open only once
  // that has arrived whole. A call goes when it is answered, taken back, replaced or stopped, and
  // with its page.
  calls: defineTable({
    userId: v.id('users'),
    artifactId: v.id('artifacts'),
    /** Its id, made afresh for each call, which names its folder and which a showing of it and its answer name. */
    key: v.string(),
    sentence: v.string(),
    /** Its small page, as it was declared to the content service: one file, with its size and the SHA-256 of its bytes in hex. Absent where the call is its sentence alone. */
    html: v.optional(v.object({ size: v.number(), sha256: v.string() })),
    /** Whether the person is shown it: at once where it is its sentence alone, and otherwise from when its small page has arrived whole. */
    open: v.boolean(),
    /** The machine whose agent made it. */
    machineId: v.id('machines'),
    /**
     * The conversation that had its page when it was made, where the page is no workspace's own
     * record: one whose small page arrives after another conversation has the page is never opened.
     */
    session: v.optional(session),
    /** The notification that told of it, which is put away when the call goes. */
    notificationId: v.optional(v.id('notifications')),
    createdAt: v.number(),
    /** Since when it has been open. */
    at: v.optional(v.number()),
  })
    .index('by_artifact', ['artifactId', 'open'])
    .index('by_user_open', ['userId', 'open', 'at'])
    .index('by_user_key', ['userId', 'key'])
    // The ones whose small page never arrived, for the hourly cleanup
    .index('by_open_created', ['open', 'createdAt']),

  // One showing of a page on a display. Each gets one ticket.
  mounts: defineTable({
    userId: v.id('users'),
    displayId: v.id('displays'),
    artifactId: v.id('artifacts'),
    version: v.number(),
    mountId: v.string(),
    createdAt: v.number(),
    ticketGiven: v.boolean(),
    /** The display's revocation number when the mount was made. A sign-out since then leaves the mount with no ticket to give. */
    epoch: v.number(),
    /** A card's live preview on the grid, and not the page opened. It goes with the daily cleanup like every other mount. */
    picture: v.optional(v.literal(true)),
    /** A showing of the small page of a call for that page, by the call's id, and not of the page itself (attention.ts). */
    call: v.optional(v.string()),
  })
    .index('by_mount', ['mountId'])
    .index('by_created', ['createdAt'])
    // Whose they are, for erasing everything
    .index('by_user', ['userId']),

  // The still picture of a page that its card on the grid shows (pictures.ts): drawn from a fresh,
  // read-only copy of the page's newest version and its kept state, in a browser where the person
  // had the page open, or on the machine It runs on, and shown until a newer one is drawn while the
  // page is still the same conversation's. A page has one of each scheme at most. The picture
  // itself is kept apart, so that a screen can be told which pictures there are without being sent
  // any of them.
  pictures: defineTable({
    userId: v.id('users'),
    artifactId: v.id('artifacts'),
    /** Whether the copy was drawn as a screen set to light or to dark shows it. */
    scheme: v.union(v.literal('light'), v.literal('dark')),
    version: v.number(),
    /** The revision of the page's state the copy was given. */
    revision: v.number(),
    at: v.number(),
    type: v.union(v.literal('image/webp'), v.literal('image/jpeg'), v.literal('image/png')),
    size: v.number(),
    file: v.id('pictureFiles'),
    /** What drew it: a still copy in a browser, or the machine It runs on. An earlier It said neither, and its picture is shown only while the page is as it was drawn. */
    by: v.optional(v.union(v.literal('copy'), v.literal('machine'))),
    /** Whether the machine, having drawn it, saw the page look the same in the other scheme: it is then the picture for both, and there is no other. */
    both: v.optional(v.boolean()),
    /** The conversation that had the page when it was drawn (`ownerOf`): a picture is not shown of a page that is another's since. */
    owner: v.optional(v.string()),
  })
    .index('by_artifact', ['artifactId'])
    // Whose they are, for a screen's grid
    .index('by_user', ['userId']),
  pictureFiles: defineTable({ userId: v.id('users'), bytes: v.bytes() }).index('by_user', ['userId']),
  // The version and state of a page that the machine It runs on tried to draw and could not, the
  // last of each page: a screen that shows its card may draw that one (pictures.ts)
  undrawn: defineTable({ artifactId: v.id('artifacts'), version: v.number(), revision: v.number() }).index('by_artifact', ['artifactId']),

  notifications: defineTable({
    userId: v.id('users'),
    text: v.string(),
    artifactId: v.optional(v.id('artifacts')),
    displayId: v.optional(v.id('displays')),
    /** For a notification sent to every display: the displays that could take it when it was sent, and no display paired after. An earlier It left this out, and its notification is for every display that was there when it was sent. */
    to: v.optional(v.array(v.id('displays'))),
    sticky: v.boolean(),
    buttons: v.optional(v.array(button)),
    /** What its page was showing when it was sent: pressing one of its buttons answers that, whatever the page shows by then. */
    contentVersion: v.optional(v.number()),
    stateRevision: v.optional(v.number()),
    title: v.optional(v.string()),
    createdAt: v.number(),
    seenAt: v.optional(v.number()),
    /** When the person first opened the notifications with it there, where it waits for them: it is new until it is answered or put away, and is pushed to no closed display any more. */
    openedAt: v.optional(v.number()),
    answeredAt: v.optional(v.number()),
    answer: v.optional(v.string()),
    dismissedAt: v.optional(v.number()),
    /** The displays this has already been pushed to, so a second pass does not push it twice. */
    pushedTo: v.optional(v.array(v.id('displays'))),
    /** Set on one sent to every display once a row in `recipients` was written for each display in `to`. One an earlier It sent has none. */
    listed: v.optional(v.boolean()),
  })
    .index('by_user', ['userId', 'createdAt'])
    .index('by_artifact', ['artifactId'])
    // What one display's tray holds of what is addressed to it alone, and not dismissed
    .index('by_user_target', ['userId', 'displayId', 'dismissedAt', 'createdAt'])
    // What an earlier It sent to every display, which has no rows in `recipients`, and not dismissed
    .index('by_user_unlisted', ['userId', 'displayId', 'listed', 'dismissedAt', 'createdAt'])
    .index('by_created', ['createdAt']),

  // One row for each display a notification sent to every display was for, so that a display's
  // tray reads its own rows and nothing that went to other displays. What the person does with the
  // notification in a browser of their own (seen, dismissed), and its answer, are kept on the
  // notification, for every display at once. Its dismissal is copied here as well, so that the
  // tray's index leaves out what was dismissed. What was seen or dismissed on a paired screen is
  // kept here alone, for that screen.
  recipients: defineTable({
    userId: v.id('users'),
    notificationId: v.id('notifications'),
    displayId: v.id('displays'),
    /** The page it is about, so that a page's rows go with the page. */
    artifactId: v.optional(v.id('artifacts')),
    createdAt: v.number(),
    /** When this screen's tray was opened with it, or it was put away there, where the display is a paired screen. */
    seenAt: v.optional(v.number()),
    /** And when it was opened with one that waits for the person, which is new there until it is answered or put away. */
    openedAt: v.optional(v.number()),
    dismissedAt: v.optional(v.number()),
  })
    .index('by_display_time', ['displayId', 'dismissedAt', 'createdAt'])
    .index('by_notification', ['notificationId'])
    .index('by_artifact', ['artifactId'])
    .index('by_user', ['userId'])
    .index('by_created', ['createdAt']),

  // A page's deletion receipt stays until seven days after confirmed completion.
  deletions: defineTable({
    userId: v.id('users'),
    artifactId: v.id('artifacts'),
    slug: v.string(),
    title: v.string(),
    requestedAt: v.number(),
    attempts: v.number(),
    contentAt: v.optional(v.number()),
    recordsAt: v.optional(v.number()),
    completedAt: v.optional(v.number()),
    failedAt: v.optional(v.number()),
    nextAt: v.optional(v.number()),
  })
    .index('by_user', ['userId'])
    .index('by_user_slug', ['userId', 'slug'])
    .index('by_user_completed', ['userId', 'completedAt'])
    .index('by_completed', ['completedAt']),

  // Things the content service has been asked to do and has not yet confirmed: ending a
  // display's sessions, deleting stored bytes. Kept until it says done, and tried again until then.
  // The files sent with one action, beside it. The site asks for them to be taken before it
  // sends the action, under the id the click already has, and uploads them to the content
  // service, which keeps them in a folder of their own beside the page's versions. The action is
  // accepted only once every one of them has arrived whole, and they then go with it.
  attachments: defineTable({
    userId: v.id('users'),
    artifactId: v.id('artifacts'),
    /** The click they were sent with, by the id the page gave it. */
    clientActionId: v.string(),
    /** Each file in order: the name the page gave it, its kind, its size, and the SHA-256 of its bytes in hex. */
    files: v.array(v.object({ name: v.string(), type: v.string(), size: v.number(), sha256: v.string() })),
    /** All of their sizes together. */
    bytes: v.number(),
    /** Whether the content service has said that it holds every one of them whole. */
    stored: v.boolean(),
    /** The action they went with, once that was accepted. */
    actionId: v.optional(v.id('actions')),
    createdAt: v.number(),
  })
    .index('by_artifact_client', ['artifactId', 'clientActionId'])
    .index('by_artifact', ['artifactId'])
    .index('by_unattached', ['actionId', 'createdAt']),

  contentJobs: defineTable({
    op: v.union(v.literal('revoke'), v.literal('delete')),
    body: v.string(),
    attempts: v.number(),
    nextAt: v.number(),
    createdAt: v.number(),
    /** Whose display or files it is about, so that none is left naming a person whose own record has gone. */
    userId: v.id('users'),
    /** For the last step of erasing everything: the person's record, to remove once their bytes are gone. */
    thenDeleteUser: v.optional(v.id('users')),
    /** The receipt confirmed by the first complete deletion of this page's files. */
    deletionId: v.optional(v.id('deletions')),
    /** For a revocation: the display it is for, by which the ones still to be confirmed for a display are found. An earlier It left this out. */
    displayId: v.optional(v.string()),
  })
    .index('by_next', ['nextAt'])
    .index('by_display', ['displayId'])
    .index('by_user', ['userId'])
    .index('by_user_to_delete', ['thenDeleteUser']),

  // The key the backend signs with, made the first time one is needed. Only internal functions read this table.
  signingKeys: defineTable({ kid: v.string(), privateJwk: v.any(), publicJwk: v.any(), createdAt: v.number() }),

  // Machine proofs already used, so one cannot be used twice inside its minute.
  spentProofs: defineTable({ key: v.string(), expiresAt: v.number() }).index('by_key', ['key']).index('by_expiry', ['expiresAt']),

  // Token buckets for rate limits. A limit that much counts against at once has several, which are its parts (lib/limits.ts).
  rateLimits: defineTable({
    key: v.string(),
    /** Whom or what the bucket counts against, by its id, so that it can go when that record is erased. A line said only so often counts against nobody. */
    who: v.optional(v.string()),
    tokens: v.number(),
    updatedAt: v.number(),
    /** When it was last written down that this limit had been reached, so that it is said once a minute and not each time. */
    saidAt: v.optional(v.number()),
  })
    .index('by_key', ['key'])
    .index('by_who', ['who'])
    .index('by_updated', ['updatedAt']),

  // Whether the service answers other devices on the person's network, and the addresses it is
  // reached at there, as the service last said. `wanted` is what its settings asked for when
  // it said so, which is not the same where it could not listen on the network. With it, what
  // the service said of itself: whether It is registered to start by itself (`background`), and
  // whether counts of its use are being sent (`usage`). Neither is there while it has not said.
  // One row.
  network: defineTable({
    on: v.boolean(),
    wanted: v.boolean(),
    addresses: v.array(v.string()),
    background: v.optional(v.boolean()),
    usage: v.optional(v.boolean()),
    /** Whether the machine It runs on has something to draw the pictures of pages with (pictures.ts), and it starts. */
    draws: v.optional(v.boolean()),
    /** Raised when reporting stops, so earlier notes cannot be collected while their deletion waits. */
    usageGeneration: v.optional(v.number()),
    /** Whether the door, being open to the network, answers the person's tailnet and nothing else. */
    tailnet: v.optional(v.boolean()),
    /** Whether the machine It runs on is on a tailnet, so that It can be kept to one. */
    canTailnet: v.optional(v.boolean()),
    /** Whether the door, being open to the network, answers at every address the machine has and whoever reaches one, the internet included. */
    internet: v.optional(v.boolean()),
    /** Why the internet reaches the machine It runs on, in words that finish "This machine …", where it does. */
    exposed: v.optional(v.string()),
    funnel: v.optional(v.union(v.literal('off'), v.literal('public'), v.literal('unknown'))),
    /**
     * The machine's name on its tailnet, such as `studio.tail1234.ts.net`, while the door is open
     * to the network and answers to that name: kept to the tailnet, or open to every network on
     * a machine that is on one. Nothing where Tailscale does not say it.
     */
    tailnetName: v.optional(v.string()),
    /**
     * Where the links that agents give are, as the owner chose on the site: at the machine's name
     * on the tailnet, or at its first address on the network. Nothing is this computer's own
     * name, which is where they are until another is chosen. The choice is kept while It cannot
     * be reached there, and the links are there again once it can.
     */
    link: v.optional(v.union(v.literal('tailnet'), v.literal('network'))),
    /**
     * The machine's name on its tailnet, where It answers there over https too, through
     * Tailscale's own server on that machine (\`it https on\`): another device opens It at that
     * name with https, whether or not the network is on, and the tailnet's links are there.
     */
    https: v.optional(v.string()),
    /**
     * What the owner asked of the network on the site, until the service has said what became
     * of it. When it was asked is also the name the asking goes by. `taken` once the service
     * has taken it up: it stays here until it is answered, so that one the service could not
     * answer for, the backend being out of reach at that moment, is gone on with and not lost.
     */
    asked: v.optional(v.object({ to: v.union(v.literal('off'), v.literal('on'), v.literal('tailscale')), at: v.number(), taken: v.optional(v.boolean()) })),
    /** What became of the last such asking, named by when it was asked: whether the door stands as was asked, and in a word why not where it does not. */
    answered: v.optional(
      v.object({
        to: v.union(v.literal('off'), v.literal('on'), v.literal('tailscale')),
        at: v.number(),
        ok: v.boolean(),
        why: v.optional(v.string()),
        asked: v.optional(v.number()),
      }),
    ),
  }),

  // Things that happened between a screen and the backend, noted for the counts of how It is
  // used and kept only until the service takes them (see lib/counted.ts): a name, properties
  // that are each one of a fixed set of words, as JSON text, and when. Nothing of a page, a
  // display's name or the person is in one, and none is made while counts are not being sent.
  counted: defineTable({ name: v.string(), properties: v.string(), at: v.number(), generation: v.optional(v.number()) })
    .index('by_at', ['at'])
    .index('by_generation', ['generation']),
})
