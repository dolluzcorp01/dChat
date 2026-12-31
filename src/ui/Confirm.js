// ============================================================================
//  ASKING BEFORE DOING SOMETHING, IN dCHAT'S OWN WINDOW.
//
//  The browser's own confirm() box was doing this job, and it reads
//  "localhost:3001 says...", in a font and a grey nothing else in the app
//  uses, pinned to the top of the window. It also freezes the page while it
//  is up, so a message arriving behind it is not drawn until it is answered.
//
//  So: one dialog of ours, styled like every other dz-modal, used from
//  anywhere without threading state through four components:
//
//      const yes = await dzConfirm({
//          title: "Delete this message?",
//          message: "It will show as deleted to everybody.",
//          confirmLabel: "Delete",
//          danger: true,
//      });
//      if (!yes) return;
//
//  Mount <ConfirmHost /> ONCE, near the root, so there is somewhere to draw
//  it. AppShell does that. With no host mounted, dzConfirm resolves false:
//  refusing is the safe answer when nobody can be asked.
//
//  WHAT IT IS NOT. It is not a toast and it is not an error box. dChat
//  already has setNotice for "that did not work" and the escalation toasts
//  for "something happened". This one is only for "are you sure", which is
//  a question with two buttons.
// ============================================================================

import React, { useEffect, useRef, useState } from "react";
import "./Confirm.css";

// ── The one live question ────────────────────────────────────────────────
// Plain module state rather than a React context, so a handler deep in a
// message menu can ask without its component knowing anything about this
// file. Only one question is ever up at a time; a second one answers the
// first as cancelled rather than queueing behind it, because two stacked
// "are you sure" boxes is never what anybody meant.
let current = null;
let publish = () => {};

export function dzConfirm(options) {
    return new Promise((resolve) => {
        if (current) {
            const stale = current;
            current = null;
            try { stale.resolve(false); } catch { /* the asker went away */ }
        }
        current = { ...options, resolve };
        publish();
    });
}

// IS ONE UP RIGHT NOW? Asked by useEscapeToClose, so that Escape while an
// "are you sure" box is open answers that box and stops there, rather than
// also closing the dialog underneath it. Without this, one Escape over a
// confirm inside the group people dialog would shut both and the person
// would be back on the chat with no idea what they just agreed to.
export function isConfirmOpen() {
    return Boolean(current);
}

function answer(value) {
    if (!current) return;
    const asked = current;
    current = null;
    publish();
    try { asked.resolve(value); } catch { /* the asker went away */ }
}

export function ConfirmHost() {
    const [, bump] = useState(0);
    const yesRef = useRef(null);

    useEffect(() => {
        publish = () => bump((n) => n + 1);
        return () => { publish = () => {}; };
    }, []);

    // THE FOCUS GOES TO THE CONFIRM BUTTON, not the cancel one. Enter then
    // means yes, as it does in the browser's own box, and the keyboard
    // behaves the way the hand that pressed the button expects.
    useEffect(() => {
        if (current && yesRef.current) yesRef.current.focus();
    });

    useEffect(() => {
        if (!current) return undefined;
        const onKey = (e) => {
            if (e.key === "Escape") {
                e.preventDefault();
                answer(false);
            }
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    });

    if (!current) return null;

    const {
        title,
        message,
        confirmLabel = "Yes",
        cancelLabel = "Cancel",
        danger = false,
    } = current;

    return (
        <div
            className="dz-modal-back dz-confirm-back"
            role="presentation"
            onMouseDown={() => answer(false)}
        >
            <div
                className="dz-modal dz-confirm"
                role="alertdialog"
                aria-modal="true"
                aria-labelledby="dz-confirm-title"
                aria-describedby={message ? "dz-confirm-text" : undefined}
                onMouseDown={(e) => e.stopPropagation()}
            >
                <div className="dz-modal-head">
                    <h2 id="dz-confirm-title">{title}</h2>
                </div>

                {message && (
                    <div className="dz-modal-body">
                        <p id="dz-confirm-text" className="dz-confirm-text">{message}</p>
                    </div>
                )}

                <div className="dz-modal-foot">
                    <button
                        type="button"
                        className="dz-button dz-button--quiet"
                        onClick={() => answer(false)}
                    >
                        {cancelLabel}
                    </button>
                    <button
                        ref={yesRef}
                        type="button"
                        className={`dz-button${danger ? " dz-button--danger" : ""}`}
                        onClick={() => answer(true)}
                    >
                        {confirmLabel}
                    </button>
                </div>
            </div>
        </div>
    );
}

export default dzConfirm;
