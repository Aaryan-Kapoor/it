// What every key of the site asks before it does anything: whether something the person opened is
// in sight, which has the keys while it is, and whether the key is an input method's own.

/**
 * Whether something is out of sight with the site's own views, which are kept as they were under a
 * page. A dialog or a menu opened from them is drawn in the body, and is put out of sight with them
 * by itself.
 */
export const outOfSight = (el: Element | null): boolean => el !== null && ((el as HTMLElement).style?.display === 'none' || outOfSight(el.parentElement))

/** Whether something of the kind is open in sight: a dialog, the finder and the notifications among them, unless another kind is named. */
export const openInSight = (what = '[role="dialog"]'): boolean => [...document.querySelectorAll(what)].some((el) => !outOfSight(el))
/** The same for a letter, which starts something on Pages: a menu has its keys too. */
export const DIALOG_OR_MENU = '[role="dialog"], [role="menu"]'

/**
 * Whether a key is an input method's, by which Japanese and Chinese among others are typed: Enter
 * takes the word it offers, Escape puts that away and the arrows choose among several, and none of
 * them is meant for the site. Safari says that the word is ended before it gives the Enter that ended
 * it, and that one is known by its code alone.
 */
export const composing = (e: KeyboardEvent | { nativeEvent: KeyboardEvent }): boolean => {
  const key = 'nativeEvent' in e ? e.nativeEvent : e
  return key.isComposing || key.keyCode === 229
}
