// The send control shared by the inbox composer and the homepage chat
// composer: one glyph, one button, one set of states, styled per surface
// (`.inbox-send`, `.landing-chat-send`).

// An upward arrow: messages stack upward in both surfaces, and a stroked
// arrow centres optically in a round button, where a paper plane leans right
// and needs a nudge. The viewBox is square and the arrow spans 5..19 on both
// axes' centre line, so the glyph sits on the button's centre.
export const SEND_ICON =
  '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M12 19V5.5"/><path d="M5.75 11.25 12 5l6.25 6.25"/></svg>';

export function buildSendButton(className: string, label: string): HTMLButtonElement {
  const send = document.createElement('button');
  send.type = 'submit';
  send.className = className;
  send.innerHTML = SEND_ICON;
  send.setAttribute('aria-label', label);
  send.title = label;
  // Pressing the button must not take focus from the text field: on a phone
  // that blur closes the keyboard, and the page jumps while it shrinks and
  // regrows. A keyboard user who tabbed to the button keeps focus on it.
  send.addEventListener('mousedown', (event) => event.preventDefault());
  setSendButtonState(send, { empty: true, sending: false });
  return send;
}

// The button is never `disabled`: disabling a focused button drops focus to
// the page, so a keyboard user who sent with it would lose their place. Empty
// and in-flight read as aria-disabled (dimmed), and the submit handler ignores
// them; in flight also shows the busy ring.
export function setSendButtonState(
  send: HTMLButtonElement,
  state: { empty: boolean; sending: boolean },
): void {
  const inactive = state.empty || state.sending;
  if (inactive) send.setAttribute('aria-disabled', 'true');
  else send.removeAttribute('aria-disabled');
  send.classList.toggle('is-sending', state.sending);
}
