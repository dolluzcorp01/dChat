// ============================================================================
//  WHEN A ROW LEAVES THE TAB YOU ARE STANDING IN, THE TAB GOES WITH IT.
//
//  THE BUG THIS EXISTS TO STOP. Pavithran, 31 December. Open the
//  Escalations page, press the Open chip, open the one escalation waiting
//  there and press Acknowledge. It worked, and the row vanished: it is an
//  acknowledged escalation now and the Open list is the one list it can no
//  longer be on. The card went with it, the screen said "Nothing is open
//  right now", and the only honest reading of that from the chair is that
//  the thing has been deleted. It took pressing other chips to find it
//  again.
//
//  Nothing was broken underneath. The list was right, the counts were
//  right, the escalation was right. The screen just answered a question
//  nobody asked ("what is still open?") at the moment somebody asked a
//  different one ("what happened to the one I was looking at?").
//
//  THE RULE. After an action, if the row is no longer in the list you are
//  looking at, follow it: move to the tab it went to and leave the card
//  open, so the thing somebody was reading is still in front of them and
//  the new state is on it. If it went nowhere a tab can show - withdrawn,
//  deleted, gone - say so in words, because that is the one case where
//  "it disappeared" is the truth and silence is the lie.
//
//  WHY IT IS DECIDED HERE AND NOT ON THE PAGE. Two pages had the same bug
//  and would have had two different fixes. The decision is four facts and
//  no screen, so it is testable on its own and both pages get the same
//  answer. See Escalations.js and Tickets.js, which are the two callers.
// ============================================================================

// filter       the chip the person is standing on, "all" or a status
// stillThere   is the row still in the list we just reloaded
// nextStatus   what the server says the row is now, or null if we do not know
// known        the chip values this page has, "all" included and ignored
//
// Returns { move, gone }. `move` is the chip to go to, or null to stay put;
// `gone` means the row left every list this page can show, and somebody has
// to be told in words.
export default function followTheRow({ filter, stillThere, nextStatus, known } = {}) {
    // The commonest case by far, and the one where doing nothing is right:
    // the row is still on screen, so the person can see for themselves what
    // changed about it.
    if (stillThere) return { move: null, gone: false };

    const chips = (known || []).filter((k) => k && k !== "all");
    if (nextStatus && nextStatus !== filter && chips.includes(nextStatus)) {
        return { move: nextStatus, gone: false };
    }

    // It left the list and there is no tab that holds it. Withdrawn, or a
    // state this page does not draw a chip for. Either way the row really
    // has gone from this screen and the only kind thing is to say so.
    return { move: null, gone: true };
}
