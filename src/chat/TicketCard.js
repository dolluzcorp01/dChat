// ============================================================================
//  THE TASK CARD IN A CHAT.
//
//  Assigning a task drops one of these into the direct message between the
//  two people: the reference, who it is for, and the status. Clicking it
//  opens the task. Sir's part 3, and handover 030 is the column that holds
//  it.
//
//  IT IS A MESSAGE, drawn inside the bubble like an attachment is, because
//  that is what it is: a thing that happened at a moment in a conversation.
//  It is not a panel pinned to the top of the chat, and it does not move
//  when the task moves - only the words on it do.
//
//  THE STATUS KEEPS ITSELF UP TO DATE, which is what sir asked for. The card
//  draws the status the server sent with the message, and then listens for
//  the same `ticket:update` event that moves the Tickets page and the rail
//  badge. A card open on two screens in two countries says the same word on
//  both within a second of the task moving.
//
//  IT CARRIES NO TITLE. The card says TKT-014, who it is for and where it
//  has got to, and nothing a person typed. A title can name a patient or a
//  condition, and a card sits in a conversation whose shape outlives the
//  task's; opening the task is how you read the rest, and opening it goes
//  through the fence.
//
//  OVERDUE IS A COLOUR HERE TOO, worked out from the task's own moment, so a
//  card and the Tickets page cannot disagree about who is late.
// ============================================================================

import React, { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { FiCheckSquare, FiChevronRight } from "react-icons/fi";

import { getSocket } from "../realtime";

const WORD = {
    // Handover 039: a task is Open until the person it is for starts it.
    open: "Open",
    in_progress: "In progress",
    done: "Done",
    cancelled: "Cancelled",
};

export default function TicketCard({ ticket }) {
    const navigate = useNavigate();
    // The status as it stands. It starts as whatever came with the message
    // and moves on its own from there.
    const [live, setLive] = useState(ticket || null);

    useEffect(() => { setLive(ticket || null); }, [ticket]);

    const id = ticket && ticket.ticket_id;

    useEffect(() => {
        if (!id) return undefined;
        const socket = getSocket();
        if (!socket) return undefined;
        const moved = (payload) => {
            if (!payload || Number(payload.ticket_id) !== Number(id)) return;
            // ONLY WHAT THE EVENT ACTUALLY CARRIES. The payload has the
            // status, the cancel state and the ETA; it does not have the
            // owner's name, and guessing at a field that is not there would
            // blank a name that was perfectly correct.
            setLive((was) => ({
                ...(was || {}),
                status: payload.status || (was && was.status),
                cancel_state: payload.cancel_state || (was && was.cancel_state),
                // NO ETA IS NEVER LATE. Since handover 038 a task may
                // carry no deadline at all, and Number(null) is 0, which
                // would paint every one of them red.
                overdue: (payload.status === "open" || payload.status === "in_progress")
                    && payload.eta_ms !== null
                    && payload.eta_ms !== undefined
                    && Number(payload.eta_ms) < Date.now(),
            }));
        };
        socket.on("ticket:update", moved);
        return () => { socket.off("ticket:update", moved); };
    }, [id]);

    // A CARD WHOSE TASK HAS GONE IS STILL A MESSAGE. It draws, and says so,
    // rather than disappearing: a gap in a conversation is worse than a card
    // that cannot be opened.
    if (!live || !live.ticket_id) {
        return (
            <div className="dz-task-card is-gone">
                <FiCheckSquare aria-hidden="true" />
                <span>That task is no longer here.</span>
            </div>
        );
    }

    const late = Boolean(live.overdue)
        && (live.status === "open" || live.status === "in_progress");
    const word = WORD[live.status] || live.status;

    return (
        <button
            type="button"
            className={`dz-task-card${late ? " is-late" : ""}`}
            onClick={() => navigate(`/tickets?open=${live.ticket_id}`)}
            title={`Open ${live.reference}`}
        >
            <span className="dz-task-card-icon" aria-hidden="true"><FiCheckSquare /></span>
            <span className="dz-task-card-main">
                <span className="dz-task-card-top">
                    <span className="dz-task-card-ref">{live.reference}</span>
                    <span className={`dz-task-card-state is-${live.status}${late ? " is-late" : ""}`}>
                        {late ? "Overdue" : word}
                    </span>
                </span>
                <span className="dz-task-card-who">
                    {/* WHO IT IS FOR, which is the one thing about a task
                        worth saying on a card: a person reading their own
                        chat wants to know whether this one is theirs. */}
                    For {live.owner_name}
                    {live.assigner_name ? `, assigned by ${live.assigner_name}` : ""}
                </span>
            </span>
            <span className="dz-task-card-go" aria-hidden="true"><FiChevronRight /></span>
        </button>
    );
}
