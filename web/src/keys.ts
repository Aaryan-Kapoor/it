// What every key of the site asks before it does anything: whether something the person opened is
// in sight, which has the keys while it is.

/**
 * Whether something is out of sight with the site's own views, which are kept as they were under a
 * page. A dialog or a menu opened from them is drawn in the body, and is put out of sight with them
 * by itself.
 */
const outOfSight = (el: Element | null): boolean => el !== null && ((el as HTMLElement).style?.display === 'none' || outOfSight(el.parentElement))

/** Whether something of the kind is open in sight: a dialog, the finder and the notifications among them, unless another kind is named. */
export const openInSight = (what = '[role="dialog"]'): boolean => [...document.querySelectorAll(what)].some((el) => !outOfSight(el))
/** The same for a letter, which starts something on Pages: a menu has its keys too. */
export const DIALOG_OR_MENU = '[role="dialog"], [role="menu"]'
