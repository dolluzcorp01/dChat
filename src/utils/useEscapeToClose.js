// ============================================================================
//  ESCAPE CLOSES IT. One hook, used by every dialog and every menu.
//
//  WHY THIS EXISTS. Testing on 31 December found that three of dChat's four
//  dialogs ignored Escape: New chat, the group people dialog and Invite
//  people all sat there until somebody found the small X or clicked outside.
//  The room's More menu was the same. Confirm had its own handler and
//  behaved, which is exactly the shape of problem a shared piece of code
//  prevents: one of them was written properly and the other four were
//  written later, by hand, each slightly differently.
//
//  So there is one of these now, and a dialog opts in with one line.
//
//  THREE THINGS IT IS CAREFUL ABOUT:
//
//  1. AN "ARE YOU SURE" BOX ON TOP WINS. Escape over a confirm answers the
//     confirm and nothing else. Closing the dialog underneath it at the same
//     time would leave somebody back on the chat list wondering what they
//     had just agreed to. See isConfirmOpen in ui/Confirm.js.
//
//  2. SOMETHING ELSE MAY HAVE HANDLED IT ALREADY. A dropdown inside a
//     dialog closes itself on Escape and calls preventDefault. One Escape
//     should close the dropdown, and the next one the dialog, so an event
//     that has already been dealt with is left alone.
//
//  3. IT LISTENS ON THE WINDOW, not on the dialog. The focus can easily be
//     somewhere the dialog does not contain - the browser's own autofill
//     list, an iframe, nothing at all after a click on the backdrop - and a
//     listener on the dialog would hear none of those.
//
//  WHAT IT IS NOT FOR. A page is not a dialog. Escape on the Chats page must
//  not navigate anywhere, so nothing that is always on screen uses this.
// ============================================================================

import { useEffect } from "react";
import { isConfirmOpen } from "../ui/Confirm";

export default function useEscapeToClose(onClose, active = true) {
    useEffect(() => {
        if (!active || typeof onClose !== "function") return undefined;

        const onKey = (e) => {
            if (e.key !== "Escape") return;
            if (e.defaultPrevented) return;
            if (isConfirmOpen()) return;
            e.preventDefault();
            onClose();
        };

        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [onClose, active]);
}
