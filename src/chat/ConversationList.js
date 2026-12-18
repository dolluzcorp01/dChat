// ============================================================================
//  THE LIST BESIDE THE RAIL. Workspaces, and the conversations inside them.
//
//  GROUPED BY WORKSPACE, because one team is one workspace and a flat list
//  would put two clients' rooms next to each other with nothing between them.
//  In this app that is not untidiness, it is the thing most likely to make
//  somebody type into the wrong window.
//
//  Within a workspace: starred first, then the person's own drag order, then
//  most recently spoken in. That order is decided by the server, and this
//  draws what it is given.
//
//  Unread is bold with a count; a mention is an orange badge. Nothing here
//  shows a preview of the last message, deliberately: a sidebar preview is
//  the one place in a chat app where a private message is most likely to be
//  read over somebody's shoulder, and in this app it could be a patient
//  detail.
// ============================================================================

import React from "react";
import { FiHash, FiLock, FiUsers, FiStar, FiBellOff, FiPlus } from "react-icons/fi";

function KindIcon({ conversation }) {
    if (conversation.kind === "dm") return <FiUsers aria-hidden="true" />;
    if (conversation.kind === "group") return <FiUsers aria-hidden="true" />;
    if (conversation.is_private) return <FiLock aria-hidden="true" />;
    return <FiHash aria-hidden="true" />;
}

function kindLabel(conversation) {
    if (conversation.kind === "dm") return "Direct message";
    if (conversation.kind === "group") return "Group chat";
    return conversation.is_private ? "Private channel" : "Channel";
}

export default function ConversationList({
    workspaces,
    conversations,
    openId,
    onOpen,
    onNew,
    loading,
    nameFor,
}) {
    const byTeam = new Map(workspaces.map((w) => [w.team_id, []]));
    for (const c of conversations) {
        if (!byTeam.has(c.team_id)) byTeam.set(c.team_id, []);
        byTeam.get(c.team_id).push(c);
    }

    return (
        <aside className="dz-list" aria-label="Conversations">
            <div className="dz-list-head">
                <h1 className="dz-list-title">Chats</h1>
                <button
                    type="button"
                    className="dz-icon-button"
                    onClick={onNew}
                    disabled={workspaces.length === 0}
                    title={
                        workspaces.length === 0
                            ? "You are not in a workspace yet, so there is nowhere to start a conversation"
                            : "Start a conversation"
                    }
                >
                    <FiPlus aria-hidden="true" />
                    <span className="dz-visually-hidden">Start a conversation</span>
                </button>
            </div>

            {loading && conversations.length === 0 && (
                <p className="dz-list-empty">Loading your conversations.</p>
            )}

            {!loading && workspaces.length === 0 && (
                <p className="dz-list-empty">
                    You are not in a workspace yet. A Dolluz admin adds people to a
                    team, and your conversations appear here once they have.
                </p>
            )}

            {workspaces.map((workspace) => {
                const rooms = byTeam.get(workspace.team_id) || [];
                return (
                    <section className="dz-list-group" key={workspace.team_id}>
                        <h2 className="dz-list-group-title" title={workspace.label}>
                            {workspace.label}
                        </h2>

                        {rooms.length === 0 ? (
                            <p className="dz-list-group-empty">
                                Nothing here yet. Start a conversation to begin.
                            </p>
                        ) : (
                            <ul className="dz-list-rooms">
                                {rooms.map((room) => {
                                    const unread = Number(room.unread || 0);
                                    const muted = room.muted_until &&
                                        new Date(room.muted_until).getTime() > Date.now();

                                    return (
                                        <li key={room.conversation_id}>
                                            <button
                                                type="button"
                                                className={
                                                    "dz-room" +
                                                    (room.conversation_id === openId ? " is-open" : "") +
                                                    (unread ? " has-unread" : "") +
                                                    (room.archived ? " is-archived" : "")
                                                }
                                                onClick={() => onOpen(room)}
                                                aria-current={room.conversation_id === openId ? "true" : undefined}
                                            >
                                                <span className="dz-room-icon" title={kindLabel(room)}>
                                                    <KindIcon conversation={room} />
                                                </span>

                                                <span className="dz-room-name">
                                                    {nameFor(room)}
                                                    {room.archived && (
                                                        <span className="dz-room-tag">Archived</span>
                                                    )}
                                                </span>

                                                {room.is_starred && (
                                                    <span className="dz-room-star" title="Starred">
                                                        <FiStar aria-hidden="true" />
                                                    </span>
                                                )}
                                                {muted && (
                                                    <span className="dz-room-muted" title="Muted">
                                                        <FiBellOff aria-hidden="true" />
                                                    </span>
                                                )}
                                                {unread > 0 && (
                                                    <span className="dz-room-count">
                                                        {unread > 99 ? "99+" : unread}
                                                        <span className="dz-visually-hidden"> unread</span>
                                                    </span>
                                                )}
                                            </button>
                                        </li>
                                    );
                                })}
                            </ul>
                        )}
                    </section>
                );
            })}
        </aside>
    );
}
