// The toast itself. Lives at the shell, not on a page, because the whole
// point is that it reaches somebody who is somewhere else.
//
// It carries a reference and a link and nothing a person typed. See
// useEscalationAlerts for why.

import React from "react";
import { Link } from "react-router-dom";
import { FiAlertTriangle, FiX } from "react-icons/fi";
import "./EscalationToasts.css";

// `children` are other toasts that belong in the SAME stack. Two fixed
// stacks would land on top of each other in the corner, so there is one
// stack and anybody who wants to put a card in it puts it in here. The
// private chat review used to be the one caller; it is gone, and the slot
// stays because the next thing with something to say will want it.
export default function EscalationToasts({ toasts, onDismiss, children }) {
    if (!toasts.length && !children) return null;

    return (
        // Polite, not assertive. An escalation is urgent to the business and
        // not to the sentence somebody is in the middle of typing, and an
        // assertive region interrupts a screen reader mid word.
        <div className="dz-toasts" role="status" aria-live="polite">
            {toasts.map((t) => (
                <div
                    key={t.id}
                    className={`dz-toast${t.urgent ? " dz-toast--urgent" : ""}`}
                >
                    <span className="dz-toast-icon" aria-hidden="true">
                        <FiAlertTriangle />
                    </span>
                    <div className="dz-toast-body">
                        <strong className="dz-toast-title">
                            {t.urgent ? "Urgent escalation" : "New escalation"}
                        </strong>
                        <span className="dz-toast-ref">{t.reference}</span>
                    </div>
                    <Link
                        className="dz-toast-open"
                        to={`/escalations?open=${t.id}`}
                        onClick={() => onDismiss(t.id)}
                    >
                        Open
                    </Link>
                    <button
                        type="button"
                        className="dz-toast-close"
                        onClick={() => onDismiss(t.id)}
                        aria-label={`Dismiss the alert for ${t.reference}`}
                        title="Dismiss"
                    >
                        <FiX aria-hidden="true" />
                    </button>
                </div>
            ))}
            {children}
        </div>
    );
}
