// Raising an escalation from a chat. F1 page 2 puts an Escalate button
// beside Send, and the feature table says "Press Escalate next to Send, or
// on any message", so this one dialog serves both.
//
// WHAT CHANGES BETWEEN THE TWO: whether a message travels with it. Pressing
// Escalate on a message sends message_id, and the server reads the
// conversation and the team from that message rather than from anything
// typed here. Pressing it beside Send sends conversation_id only. Neither
// sends a team: a team id in a request is a team id somebody could change.
//
// THE TITLE IS PRE-FILLED FROM THE MESSAGE and is editable, because the
// person escalating usually means "this, and here is why" and retyping the
// sentence they are pointing at is the kind of friction that stops somebody
// escalating at all. It is a copy, not a link: editing it does not touch
// the message.
//
// IT SAYS WHO IS TOLD, before anything is sent. "Dolluz leadership is
// always notified" is on both frozen screens, and somebody raising their
// first escalation should know that before they press the button, not
// after.

import React, { useEffect, useRef, useState } from "react";
import { FiAlertTriangle, FiX } from "react-icons/fi";
import { api } from "../api";
import "./Escalations.css";

const MAX_TITLE = 200;

export default function EscalateDialog({ conversation, message, onClose, onRaised }) {
    const [title, setTitle] = useState("");
    const [urgency, setUrgency] = useState("normal");
    const [busy, setBusy] = useState(false);
    const [trouble, setTrouble] = useState("");

    const boxRef = useRef(null);
    const fieldRef = useRef(null);

    useEffect(() => {
        if (message && message.body_text) {
            setTitle(String(message.body_text).replace(/\s+/g, " ").trim().slice(0, MAX_TITLE));
        }
        if (fieldRef.current) fieldRef.current.focus();
    }, [message]);

    // Escape closes it. A dialog that can only be left with the mouse is a
    // dialog somebody gets stuck in.
    useEffect(() => {
        const key = (e) => { if (e.key === "Escape") onClose(); };
        window.addEventListener("keydown", key);
        return () => window.removeEventListener("keydown", key);
    }, [onClose]);

    const missing = !title.trim() ? "Say what needs attention first" : "";

    async function submit(e) {
        e.preventDefault();
        if (busy || missing) return;
        setBusy(true);
        setTrouble("");
        try {
            const answer = await api.post("/api/v1/escalations", {
                title: title.trim(),
                urgency,
                ...(message
                    ? { message_id: message.message_id }
                    : { conversation_id: conversation.conversation_id }),
            });
            onRaised(answer.escalation);
        } catch (err) {
            setTrouble(err.message);
        } finally {
            setBusy(false);
        }
    }

    return (
        <div
            className="dz-esc-backdrop"
            onMouseDown={(e) => { if (e.target === boxRef.current?.parentNode) onClose(); }}
        >
            <form
                className="dz-esc-dialog"
                ref={boxRef}
                onSubmit={submit}
                role="dialog"
                aria-modal="true"
                aria-label="Raise an escalation"
                noValidate
            >
                <header className="dz-esc-dialog-head">
                    <h2>Raise an escalation</h2>
                    <button
                        type="button"
                        className="dz-esc-dialog-close"
                        onClick={onClose}
                        title="Close"
                        aria-label="Close"
                    >
                        <FiX aria-hidden="true" />
                    </button>
                </header>

                <p className="dz-esc-card-note">
                    {message
                        ? "This message travels with the escalation, so whoever picks it up can see what it is about."
                        : `This escalation is about ${conversation.name || "this chat"}.`}
                </p>

                <label className="dz-label" htmlFor="dz-escalate-what">What needs attention?</label>
                <textarea
                    id="dz-escalate-what"
                    ref={fieldRef}
                    className="dz-esc-textarea"
                    rows={3}
                    maxLength={MAX_TITLE}
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder="One sentence. Dolluz leadership reads this."
                />

                <span className="dz-label">Urgency</span>
                <div className="dz-chips" role="group" aria-label="Urgency">
                    <button
                        type="button"
                        className={`dz-chip${urgency === "normal" ? " is-on" : ""}`}
                        aria-pressed={urgency === "normal"}
                        onClick={() => setUrgency("normal")}
                    >
                        Normal
                    </button>
                    <button
                        type="button"
                        className={`dz-chip${urgency === "urgent" ? " is-on" : ""}`}
                        aria-pressed={urgency === "urgent"}
                        onClick={() => setUrgency("urgent")}
                    >
                        <FiAlertTriangle aria-hidden="true" /> Urgent - today
                    </button>
                </div>

                {trouble && <p className="dz-esc-trouble" role="alert">{trouble}</p>}

                <div className="dz-esc-card-buttons">
                    <button type="button" className="dz-esc-ghost" onClick={onClose}>
                        Cancel
                    </button>
                    <button
                        type="submit"
                        className="dz-esc-primary"
                        disabled={Boolean(busy) || Boolean(missing)}
                    >
                        {busy ? "Raising..." : "Escalate"}
                    </button>
                </div>
                {missing && !trouble && <p className="dz-esc-missing">{missing}</p>}

                <p className="dz-esc-card-foot">
                    Dolluz leadership is always notified, in the app and by email. The
                    email says only that there is an escalation, never what it says.
                </p>
            </form>
        </div>
    );
}
