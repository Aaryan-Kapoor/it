// Whether what was just pressed was pressed with a finger, for what is done otherwise then: nothing
// rests on the screen after it, and a phone brings its keyboard up over a field that is given the
// keyboard. Safari says of the click that a tap makes that a mouse made it, and says of the press
// before that click what it was: so it is noted as the press begins.
let last = ''
window.addEventListener(
  'pointerdown',
  (e) => {
    last = e.pointerType
  },
  true,
)

/** Whether a click was the tap of a finger. One that no pointer made, as with the keys, was not. */
export const byFinger = (click: { detail: number }): boolean => click.detail !== 0 && last === 'touch'
