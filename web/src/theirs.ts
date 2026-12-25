// Words that are somebody's and not the site's: a name, a title, a path or a sentence that a person
// or an agent wrote. They may be in Hebrew or Arabic, which run from right to left, and the site's
// own run from left to right. So each of them is drawn in one of three ways, which let it run its
// own way and keep that from the words around it:
//
//   an element that holds nothing else has `dir="auto"`, as the name on a card has;
//   in a sentence or a line of the site's, they are in a `<bdi>`;
//   in one that is text and no markup, as a title, a label or a notice is, they go through `theirs`.
//
// The first two break wherever they must rather than run out of what holds them (styles.css), and
// what is cut short in one line has the whole of it in a title. theirs.test.ts goes over the
// source for a place that draws such words in none of these ways.

/** A letter that runs from right to left, or a sign that turns what comes after it. */
const TURNS = /[\u0590-\u08ff\u200f\u202a-\u202e\u2066-\u2069\ufb1d-\ufdff\ufe70-\ufefc\u{10800}-\u{10fff}\u{1e800}-\u{1efff}]/u

/**
 * Somebody's words as they go into a sentence of the site's that is text: set apart from it, by
 * signs that are not seen, where they have anything in them that would turn it. The first of the
 * signs says that the sentence itself runs from left to right, for wherever that is told by its
 * first letter, as in the tab of a browser.
 */
export const theirs = (words: string): string => (TURNS.test(words) ? `\u200e\u2068${words}\u2069` : words)
