// Which agent's conversation a command of this program runs in, and how what the person does gets
// there. Both are the native program's to tell, and nothing here works them out.
import { byNative } from './by-native'
import { byAgent } from './lib'

/** Whether what the person does on a page arrives in a conversation by itself, and what its agent is to do. */
export interface Arrives {
  /** True where it arrives by itself, false where it does not, and `unknown` where It cannot tell. */
  byItself: boolean | 'unknown'
  via?: 'addon' | 't3' | 'reopen'
  next: string
}
export interface Conversation {
  /** The agent app and the conversation, where the app says which. */
  harness?: string
  id?: string
  /** The workspace It started it for. */
  workspace?: string
  /** Whether It's add-on runs in it, where its app lets that be told. */
  addon?: boolean
}
/** What is asked of the connector as well, and so may take a moment. */
export interface Stands extends Conversation {
  arrives?: Arrives
  /** What is left for the person to do there, in the words they are to be told. */
  tell?: string
  /** Whether that has the agent app started again, which ends the agent's turn. */
  restarts?: boolean
  /** Whether nothing arrives because it has not loaded It's add-on, and it can load it as it goes on. */
  asleep?: boolean
}

let known: Conversation = {}
/** Asks once, before a command does anything, and only where an agent app has marked it as its agent's. */
export const learnConversation = async (): Promise<void> => {
  if (byAgent()) known = await byNative<Conversation>([], '', 'stands')
}
/** The conversation this command runs in. */
export const conversation = (): Conversation => known
/** The same, as It is told of one. */
export const session = (): { harness: string; id: string } | undefined => (known.harness && known.id ? { harness: known.harness, id: known.id } : undefined)
/** How it stands with this conversation now, for its pages, or for the one page that is named. */
export const standsNow = (page?: string): Promise<Stands> => byNative(['--arrives', ...(page ? [page] : [])], '', 'stands')
