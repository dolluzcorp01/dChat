// ============================================================================
//  WHAT THE TWO PEOPLE SEE when somebody asks to read their chat.
//
//  Two places, on purpose:
//
//  THE TOAST reaches somebody who is not in that chat right now. It is the
//  only way a person who is on Files or Mailbox finds out at all. It sits
//  in the same stack as the escalation toasts, so two alerts cannot land on
//  top of each other.
//
//  THE BANNER sits at the top of the chat itself, and it does not go away
//  when it is dismissed, because that is where somebody goes to think about
//  the answer. The same banner, in its other shape, is what tells them
//  while the chat is actually being read.
//
//  NEITHER CARRIES THE REASON. The server does not send it to these two.
// ============================================================================

import React, { useState } from "react";
import { FiEye, FiShield } from "react-icons/fi";
import "./Review.css";

// The sentence, in one place, so the toast and the banner cannot word it
// differently. No message text and no reason: a name and a reference.
export function askSentence(r) {
    return `${r.asked_by} asked to review this chat for ${r.reference}`;
}

function Answers({ review, onAnswer, busy, small }) {
    const working = Number(busy) === Number(review.request_id);
    return (
        <div className={`dz-review-answers${small ? " is-small" : ""}`}>
            <button
                type="button"
                className="dz-review-allow"
                disabled={working}
                onClick={() => onAnswer(review.request_id, "allow")}
                title="They may read this chat, read only, for this escalation"
            >
                {working ? "Sending..." : "Allow"}
            </button>
            <button
                type="button"
                className="dz-review-decline"
                disabled={working}
                onClick={() => onAnswer(review.request_id, "decline")}
                title="They may not read this chat"
            >
                Decline
            </button>
        </div>
    );
}

// ── The toast items ──────────────────────────────────────────────────────
// Rendered inside the shell's one toast stack, not in a stack of their own.
export function ReviewToasts({ waiting, onAnswer, busy, dismissed, onDismiss }) {
    const show = waiting.filter((r) => !dismissed.includes(r.request_id));
    if (!show.length) return null;

    return (
        <>
            {show.map((r) => (
                <div className="dz-toast dz-toast--review" key={`rv-${r.request_id}`}>
                    <span className="dz-toast-icon" aria-hidden="true"><FiShield /></span>
                    <div className="dz-toast-body">
                        <strong className="dz-toast-title">Permission asked</strong>
                        <span className="dz-toast-ref">{askSentence(r)}</span>
                        <Answers review={r} onAnswer={onAnswer} busy={busy} small />
                    </div>
                    <button
                        type="button"
                        className="dz-toast-close"
                        onClick={() => onDismiss(r.request_id)}
                        aria-label="Hide this for now. It stays at the top of the chat."
                        title="Hide this for now. It stays at the top of the chat."
                    >
                        Later
                    </button>
                </div>
            ))}
        </>
    );
}

// Already answered. One line and one button, until the button is pressed.
function Answered({ review, onAnswer, busy, trouble }) {
    const [changing, setChanging] = useState(false);
    // Once the chat has actually been opened, an answer changes nothing
    // that has not already happened, and the server says so. Offering the
    // button anyway would be offering something that cannot be done.
    const mayChange = review.can_change !== false;

    return (
        <div className="dz-review-bar is-done" role="status">
            <FiShield aria-hidden="true" />
            <div className="dz-review-bar-body">
                <p>
                    <strong>
                        You {review.my_answer === "allow" ? "allowed it" : "declined it"}.
                    </strong>{" "}
                    {review.asked_by} asked to review this chat for {review.reference}.
                    {review.my_answer === "allow"
                        ? " It can be opened read only, and you will see when it is."
                        : " It will not be opened."}
                    {!mayChange && " It has been opened, so your answer cannot change now."}
                </p>
                {trouble && <p className="dz-review-trouble" role="alert">{trouble}</p>}
            </div>

            {!mayChange ? null : changing ? (
                <Answers review={review} onAnswer={onAnswer} busy={busy} />
            ) : (
                <button
                    type="button"
                    className="dz-review-change"
                    onClick={() => setChanging(true)}
                    title="You can change your answer until it is opened"
                >
                    Change my mind
                </button>
            )}
        </div>
    );
}

// ── The banner in the chat ───────────────────────────────────────────────
export function ReviewBanner({ reviews, onAnswer, busy, trouble }) {
    if (!reviews || !reviews.length) return null;

    return (
        <>
            {reviews.map((r) => {
                if (r.open_now) {
                    return (
                        <div className="dz-review-bar is-open" key={`open-${r.request_id}`} role="status">
                            <FiEye aria-hidden="true" />
                            <p>
                                <strong>This chat is being read right now.</strong>{" "}
                                {r.asked_by} opened it for {r.reference}. They cannot post in
                                it and they cannot change anything. It closes itself, and the
                                whole reading is in the audit log with their name.
                            </p>
                        </div>
                    );
                }

                if (!r.my_answer) {
                    const other = (r.others || [])[0];
                    return (
                        <div className="dz-review-bar" key={`ask-${r.request_id}`} role="status">
                            <FiShield aria-hidden="true" />
                            <div className="dz-review-bar-body">
                                <p>
                                    <strong>{askSentence(r)}.</strong>{" "}
                                    Both of you have to allow it before it opens, and it opens
                                    read only. You are not shown their reason; it is in the
                                    audit log.
                                    {other && other.answer === "allow"
                                        ? ` ${other.name} has allowed it.`
                                        : other && other.answer === "decline"
                                            ? ` ${other.name} has declined, so it will not open.`
                                            : ""}
                                    {r.urgent
                                        ? " This escalation is urgent, so if nobody answers it can be opened anyway after the waiting time, and that is logged as an override."
                                        : ""}
                                </p>
                                {trouble && <p className="dz-review-trouble" role="alert">{trouble}</p>}
                            </div>
                            <Answers review={r} onAnswer={onAnswer} busy={busy} />
                        </div>
                    );
                }

                // Answered, and nothing has been opened. It says what
                // they chose and offers ONE way to change it: leaving
                // Allow and Decline sitting there made a band somebody had
                // already answered look exactly like one they had not.
                return (
                    <Answered
                        key={`done-${r.request_id}`}
                        review={r}
                        onAnswer={onAnswer}
                        busy={busy}
                        trouble={trouble}
                    />
                );
            })}
        </>
    );
}
