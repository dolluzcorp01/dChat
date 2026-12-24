// ============================================================================
//  AWAY MEANS UNREADABLE.
//
//  When dChat is not the window somebody is using, the message area goes
//  blurred. It comes back the instant the window is theirs again. The point
//  is the screen share and the shoulder: a conversation left open behind a
//  slide deck is the commonest way a private message is seen by somebody it
//  was not for.
//
//  WHAT COUNTS AS AWAY. Two different things, and both are watched:
//
//    - the window losing focus (another window on top, another screen)
//    - the tab being hidden (another tab, minimised, the screen locked)
//
//  A tab can be visible and unfocused, which is exactly the screen-share
//  case, so visibilitychange on its own would miss it.
//
//  IT IS A CLASS ON THE BODY, not a piece of React state threaded through
//  five components. The blur is a visual rule about one area of one screen,
//  the event is global, and a context that re-rendered the whole chat on
//  every alt-tab would cost more than the thing it draws.
//
//  AND IT IS A DETERRENT, NOT PROTECTION. A screen recorder catches the
//  frames before the blur lands, and the text is still in the page for
//  anybody who opens the developer tools. It stops the careless case, which
//  is the common one.
// ============================================================================

import { useEffect } from "react";

export const AWAY_CLASS = "dz-away";

// Exported so a test can ask the same question the hook asks, rather than
// asserting on a class name and proving nothing about when it is set.
export function isAway(doc = document) {
    if (doc.visibilityState === "hidden") return true;
    return !doc.hasFocus();
}

export default function useAwayBlur() {
    useEffect(() => {
        const apply = () => {
            document.body.classList.toggle(AWAY_CLASS, isAway());
        };

        apply();
        window.addEventListener("blur", apply);
        window.addEventListener("focus", apply);
        document.addEventListener("visibilitychange", apply);

        return () => {
            window.removeEventListener("blur", apply);
            window.removeEventListener("focus", apply);
            document.removeEventListener("visibilitychange", apply);
            // Never leave the app blurred because a screen unmounted.
            document.body.classList.remove(AWAY_CLASS);
        };
    }, []);
}
