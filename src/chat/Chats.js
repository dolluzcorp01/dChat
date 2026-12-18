// ============================================================================
//  THE CHATS SCREEN. The list, the conversation, and the thread panel.
//
//  WHAT THIS COMPONENT BELIEVES: nothing. Every list it draws came from the
//  server on this session, and every action it offers is checked again on the
//  server when it is taken. The `can` object on a conversation decides what
//  buttons appear; it does not decide what is allowed. Somebody who edits it
//  in their browser gets a button that produces a 403.
//
//  THE CONVERSATION IS IN THE ADDRESS. /chats/4012 opens that conversation,
//  so a link to one works, back and forward work, and a reload stays put.
//  A conversation the person cannot open answers 404 and the screen says so
//  rather than silently bouncing them to the first one in the list.
//
//  SENDING IS OPTIMISTIC AND THE RETRY IS SAFE. The message appears at once
//  with a nonce the server uses to refuse a duplicate, so a dropped
//  connection costs a moment rather than a second copy of the message.
//
//  THE SOCKET IS A NUDGE, NOT A SOURCE. An event says "something happened in
//  conversation 4012"; the screen then asks the server what, through the same
//  scoped routes as everything else. Taking message content straight off a
//  socket payload would be a second path to the data with its own chance of
//  being wrong about who may see it.
// ============================================================================

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { FiHash, FiLock, FiUsers, FiX, FiStar, FiBellOff, FiArchive, FiLogOut } from "react-icons/fi";

import { api } from "../api";
import { useSession } from "../session";
import { getSocket } from "../realtime";
import ConversationList from "./ConversationList";
import MessageList from "./MessageList";
import Composer from "./Composer";
import NewConversation from "./NewConversation";
import "./Chats.css";

// A nonce per composed message. crypto.randomUUID is in every browser dChat
// supports; the fallback is there so a test environment without it still
// sends something unique rather than nothing.
function makeNonce() {
    const c = typeof window !== "undefined" ? window.crypto : null;
    if (c && typeof c.randomUUID === "function") return c.randomUUID().slice(0, 36);
    return `n-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export default function Chats() {
    const { viewer } = useSession();
    const navigate = useNavigate();
    const { conversationId } = useParams();
    const openId = conversationId ? Number(conversationId) : null;

    const [workspaces, setWorkspaces] = useState([]);
    const [conversations, setConversations] = useState([]);
    const [loadingList, setLoadingList] = useState(true);

    const [open, setOpen] = useState(null);          // the conversation, with members
    const [messages, setMessages] = useState([]);
    const [older, setOlder] = useState(null);        // the cursor for the page before
    const [loadingRoom, setLoadingRoom] = useState(false);
    const [roomError, setRoomError] = useState("");

    const [thread, setThread] = useState(null);      // { parent, replies }
    const [editing, setEditing] = useState(null);
    const [sending, setSending] = useState(false);
    const [starting, setStarting] = useState(false);
    const [notice, setNotice] = useState("");

    const viewerKey = viewer.kind === "client"
        ? `c:${viewer.client_user_id}`
        : `e:${viewer.emp_id}`;

    // ── The list ─────────────────────────────────────────────────────────
    const loadList = useCallback(async () => {
        try {
            const [spaces, rooms] = await Promise.all([
                api.get("/api/v1/workspaces"),
                api.get("/api/v1/conversations"),
            ]);
            setWorkspaces(spaces.workspaces || []);
            setConversations(rooms.conversations || []);
        } catch (e) {
            setNotice(e.message);
        } finally {
            setLoadingList(false);
        }
    }, []);

    useEffect(() => { loadList(); }, [loadList]);

    // ── The open conversation ────────────────────────────────────────────
    const loadRoom = useCallback(async (id) => {
        setLoadingRoom(true);
        setRoomError("");
        try {
            const [detail, page] = await Promise.all([
                api.get(`/api/v1/conversations/${id}`),
                api.get(`/api/v1/conversations/${id}/messages?limit=50`),
            ]);
            setOpen({ ...detail.conversation, members: detail.members || [] });
            setMessages(page.messages || []);
            setOlder(page.next_before);
        } catch (e) {
            setOpen(null);
            setMessages([]);
            setRoomError(
                e.status === 404
                    ? "That conversation is not available to you. It may have been archived, or you may have been taken out of it."
                    : e.message
            );
        } finally {
            setLoadingRoom(false);
        }
    }, []);

    useEffect(() => {
        if (!openId) { setOpen(null); setMessages([]); setThread(null); return; }
        setThread(null);
        setEditing(null);
        loadRoom(openId);
    }, [openId, loadRoom]);

    // ── Marking read ─────────────────────────────────────────────────────
    // Only what has actually been looked at, and only forward. The server
    // refuses to move the pointer backwards, so a late answer from a tab that
    // was behind cannot make read messages unread again.
    const lastReadRef = useRef(null);
    useEffect(() => {
        if (!open || !open.is_member || messages.length === 0) return;
        const newest = messages[messages.length - 1].message_id;
        if (lastReadRef.current === newest) return;
        lastReadRef.current = newest;

        api.post(`/api/v1/conversations/${open.conversation_id}/messages/read`, {
            last_message_id: newest,
        })
            .then(() => setConversations((was) =>
                was.map((c) => (c.conversation_id === open.conversation_id ? { ...c, unread: 0 } : c))
            ))
            .catch(() => { /* a failed read marker is not worth interrupting anybody */ });
    }, [open, messages]);

    // ── The socket ───────────────────────────────────────────────────────
    useEffect(() => {
        // Guarded, not assumed. A screen that crashed because the socket
        // module was stubbed out would make every front-end test of every
        // other screen depend on this one's mock being complete.
        const socket = typeof getSocket === "function" ? getSocket() : null;
        if (!socket || typeof socket.on !== "function") return undefined;

        const onNew = (payload) => {
            const id = Number(payload && payload.conversation_id);
            if (id === openId) {
                if (payload.parent_message_id) {
                    if (thread && thread.parent.message_id === Number(payload.parent_message_id)) {
                        loadThread(thread.parent);
                    }
                    // The reply count on the parent changed.
                    refreshMessage(Number(payload.parent_message_id));
                } else {
                    appendMessage(Number(payload.message_id));
                }
            } else {
                // Somebody else's room moved. Re-read the list rather than
                // guessing the new count.
                loadList();
            }
        };

        const onChanged = (payload) => {
            const id = Number(payload && payload.conversation_id);
            if (id === openId && payload.message_id) refreshMessage(Number(payload.message_id));
        };

        const onConversation = () => loadList();

        socket.on("message:new", onNew);
        socket.on("message:updated", onChanged);
        socket.on("message:deleted", onChanged);
        socket.on("conversation:new", onConversation);
        socket.on("conversation:updated", onConversation);

        return () => {
            socket.off("message:new", onNew);
            socket.off("message:updated", onChanged);
            socket.off("message:deleted", onChanged);
            socket.off("conversation:new", onConversation);
            socket.off("conversation:updated", onConversation);
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [openId, thread, loadList]);

    async function appendMessage(messageId) {
        try {
            const data = await api.get(`/api/v1/messages/${messageId}`);
            setMessages((was) =>
                was.some((m) => m.message_id === messageId)
                    ? was.map((m) => (m.message_id === messageId ? data.message : m))
                    // Replace the optimistic copy from this sender, matched on
                    // its nonce, rather than drawing the message twice.
                    : [...was.filter((m) => !(m.pending && m.nonce === data.message.client_nonce)), data.message]
            );
        } catch (e) { /* out of scope now, or gone. The list will catch up. */ }
    }

    async function refreshMessage(messageId) {
        try {
            const data = await api.get(`/api/v1/messages/${messageId}`);
            setMessages((was) => was.map((m) => (m.message_id === messageId ? data.message : m)));
            setThread((was) => was && ({
                ...was,
                parent: was.parent.message_id === messageId ? data.message : was.parent,
                replies: was.replies.map((m) => (m.message_id === messageId ? data.message : m)),
            }));
        } catch (e) { /* as above */ }
    }

    // ── Actions ──────────────────────────────────────────────────────────
    async function send(body) {
        if (!open) return;
        const nonce = makeNonce();
        const parentId = thread ? thread.parent.message_id : null;

        // Optimistic. Drawn at once, marked pending, replaced by the stored
        // message when the server answers.
        const pending = {
            message_id: `pending-${nonce}`,
            conversation_id: open.conversation_id,
            sender: { key: viewerKey, kind: viewer.kind === "client" ? "client_user" : "employee", is_me: true },
            kind: "text",
            body_html: null,
            body_text: body,
            pending: true,
            nonce,
            deleted: false,
            edited: false,
            parent_message_id: parentId,
            reply_count: 0,
            attachment_count: 0,
            created_time: new Date().toISOString(),
            reactions: [],
        };

        if (parentId) {
            setThread((was) => was && { ...was, replies: [...was.replies, pending] });
        } else {
            setMessages((was) => [...was, pending]);
        }

        setSending(true);
        try {
            const data = await api.post(
                `/api/v1/conversations/${open.conversation_id}/messages`,
                { body, client_nonce: nonce, parent_message_id: parentId }
            );
            const stored = data.message;
            if (parentId) {
                setThread((was) => was && {
                    ...was,
                    replies: was.replies.map((m) => (m.nonce === nonce ? stored : m)),
                });
                refreshMessage(parentId);
            } else {
                setMessages((was) => was.map((m) => (m.nonce === nonce ? stored : m)));
            }
        } catch (e) {
            // The optimistic copy is marked failed rather than vanishing, so
            // nobody is left wondering whether it went.
            const mark = (list) => list.map((m) => (m.nonce === nonce ? { ...m, failed: e.message } : m));
            if (parentId) setThread((was) => was && { ...was, replies: mark(was.replies) });
            else setMessages(mark);
            setNotice(e.message);
        } finally {
            setSending(false);
        }
    }

    async function saveEdit(body) {
        if (!editing) return;
        setSending(true);
        try {
            const data = await api.patch(`/api/v1/messages/${editing.message_id}`, { body });
            const swap = (list) => list.map((m) => (m.message_id === data.message.message_id ? data.message : m));
            setMessages(swap);
            setThread((was) => was && { ...was, replies: swap(was.replies) });
            setEditing(null);
        } catch (e) {
            setNotice(e.message);
        } finally {
            setSending(false);
        }
    }

    async function remove(message) {
        const mine = message.sender.key === viewerKey;
        const ask = mine
            ? "Delete this message? It will show as deleted to everybody in the conversation."
            : "Delete somebody else's message? This is recorded in the audit log with your name.";
        // eslint-disable-next-line no-alert
        if (!window.confirm(ask)) return;

        try {
            await api.del(`/api/v1/messages/${message.message_id}`);
            refreshMessage(message.message_id);
        } catch (e) {
            setNotice(e.message);
        }
    }

    async function react(message, emoji) {
        try {
            await api.post(`/api/v1/messages/${message.message_id}/reactions`, { emoji });
            refreshMessage(message.message_id);
        } catch (e) {
            setNotice(e.message);
        }
    }

    const loadThread = useCallback(async (parent) => {
        try {
            const data = await api.get(`/api/v1/messages/${parent.message_id}/replies`);
            setThread({ parent, replies: data.replies || [] });
        } catch (e) {
            setNotice(e.message);
        }
    }, []);

    async function loadOlder() {
        if (!open || !older) return;
        setLoadingRoom(true);
        try {
            const page = await api.get(
                `/api/v1/conversations/${open.conversation_id}/messages?limit=50&before=${older}`
            );
            setMessages((was) => [...(page.messages || []), ...was]);
            setOlder(page.next_before);
        } catch (e) {
            setNotice(e.message);
        } finally {
            setLoadingRoom(false);
        }
    }

    function editLast() {
        const mine = [...messages].reverse().find((m) => m.sender.key === viewerKey && !m.deleted && !m.pending);
        if (!mine) return false;
        setEditing(mine);
        return true;
    }

    async function setPref(changes) {
        if (!open) return;
        try {
            const data = await api.patch(`/api/v1/conversations/${open.conversation_id}/prefs`, changes);
            setOpen((was) => was && { ...was, ...data.conversation });
            loadList();
        } catch (e) {
            setNotice(e.message);
        }
    }

    async function archive() {
        if (!open) return;
        // eslint-disable-next-line no-alert
        if (!window.confirm("Archive this conversation? Nobody will be able to post in it, and you can bring it back.")) return;
        try {
            await api.post(`/api/v1/conversations/${open.conversation_id}/${open.archived ? "unarchive" : "archive"}`);
            loadRoom(open.conversation_id);
            loadList();
        } catch (e) {
            setNotice(e.message);
        }
    }

    async function leave() {
        if (!open) return;
        // eslint-disable-next-line no-alert
        if (!window.confirm("Leave this conversation? You will stop seeing it and stop getting its messages.")) return;
        try {
            await api.post(`/api/v1/conversations/${open.conversation_id}/leave`);
            navigate("/chats", { replace: true });
            loadList();
        } catch (e) {
            setNotice(e.message);
        }
    }

    async function join() {
        if (!open) return;
        try {
            await api.post(`/api/v1/conversations/${open.conversation_id}/join`);
            loadRoom(open.conversation_id);
            loadList();
        } catch (e) {
            setNotice(e.message);
        }
    }

    // ── Names ────────────────────────────────────────────────────────────
    // A DM and an unnamed group are named by who is in them, read live, so a
    // renamed person is not stale in somebody's sidebar forever. The list
    // route does not carry members, so a DM in the sidebar falls back to a
    // plain label until it is opened. Said rather than hidden.
    const peopleOfOpen = useMemo(() => {
        const map = new Map();
        for (const m of (open && open.members) || []) map.set(m.member_key, m);
        return map;
    }, [open]);

    const nameFor = useCallback((room) => {
        if (room.name) return room.name;
        if (room.conversation_id === openId && open && open.members) {
            const others = open.members.filter((m) => m.member_key !== viewerKey);
            if (others.length) return others.map((m) => m.name).join(", ");
        }
        return room.kind === "dm" ? "Direct message" : "Group chat";
    }, [open, openId, viewerKey]);

    const canDelete = Object.assign(
        (message) => remove(message),
        { canAlways: viewer.kind === "employee" && viewer.role === "admin" }
    );

    return (
        <div className="dz-chats">
            <ConversationList
                workspaces={workspaces}
                conversations={conversations}
                openId={openId}
                loading={loadingList}
                nameFor={nameFor}
                onOpen={(room) => navigate(`/chats/${room.conversation_id}`)}
                onNew={() => setStarting(true)}
            />

            <section className="dz-room-pane" aria-label="Conversation">
                {!openId ? (
                    <div className="dz-room-blank">
                        <h2>Pick a conversation</h2>
                        <p>
                            Your conversations are grouped by workspace on the left. One
                            workspace is one team, and you only ever see the teams you
                            are in.
                        </p>
                    </div>
                ) : roomError ? (
                    <div className="dz-room-blank">
                        <h2>Not available</h2>
                        <p>{roomError}</p>
                        <button type="button" className="dz-button dz-button--quiet" onClick={() => navigate("/chats")}>
                            Back to your conversations
                        </button>
                    </div>
                ) : !open ? (
                    <div className="dz-room-blank"><p>Opening the conversation.</p></div>
                ) : (
                    <>
                        <header className="dz-room-head">
                            <div className="dz-room-head-main">
                                <span className="dz-room-head-icon" aria-hidden="true">
                                    {open.kind === "channel"
                                        ? (open.is_private ? <FiLock /> : <FiHash />)
                                        : <FiUsers />}
                                </span>
                                <div>
                                    <h2 className="dz-room-head-name">{nameFor(open)}</h2>
                                    <p className="dz-room-head-sub">
                                        {open.team_name}
                                        {open.topic ? ` · ${open.topic}` : ""}
                                        {open.members ? ` · ${open.members.length} people` : ""}
                                        {open.archived ? " · Archived" : ""}
                                    </p>
                                </div>
                            </div>

                            <div className="dz-room-head-tools">
                                {open.is_member && (
                                    <>
                                        <button
                                            type="button"
                                            className={`dz-icon-button${open.is_starred ? " is-on" : ""}`}
                                            onClick={() => setPref({ is_starred: !open.is_starred })}
                                            title={open.is_starred ? "Remove the star" : "Star this conversation"}
                                        >
                                            <FiStar aria-hidden="true" />
                                        </button>
                                        <button
                                            type="button"
                                            className="dz-icon-button"
                                            onClick={() => setPref({ mute_minutes: open.muted_until ? 0 : 480 })}
                                            title={open.muted_until ? "Unmute" : "Mute for eight hours"}
                                        >
                                            <FiBellOff aria-hidden="true" />
                                        </button>
                                    </>
                                )}
                                {open.can.archive && (
                                    <button type="button" className="dz-icon-button" onClick={archive}
                                        title={open.archived ? "Bring this conversation back" : "Archive this conversation"}>
                                        <FiArchive aria-hidden="true" />
                                    </button>
                                )}
                                {open.can.leave && (
                                    <button type="button" className="dz-icon-button" onClick={leave} title="Leave">
                                        <FiLogOut aria-hidden="true" />
                                    </button>
                                )}
                                {!open.is_member && (
                                    <button type="button" className="dz-button" onClick={join}>Join</button>
                                )}
                            </div>
                        </header>

                        <MessageList
                            messages={messages}
                            people={peopleOfOpen}
                            viewerKey={viewerKey}
                            canPost={Boolean(open.can.post)}
                            lastReadId={open.last_read_message_id}
                            onReply={(m) => loadThread(m)}
                            onEdit={(m) => setEditing(m)}
                            onDelete={canDelete}
                            onReact={react}
                            onLoadOlder={loadOlder}
                            hasOlder={Boolean(older)}
                            loading={loadingRoom}
                        />

                        {!thread && (
                            <Composer
                                conversation={open}
                                editing={editing}
                                sending={sending}
                                onSend={send}
                                onSaveEdit={saveEdit}
                                onCancelEdit={() => setEditing(null)}
                                onEditLast={editLast}
                            />
                        )}
                    </>
                )}
            </section>

            {thread && open && (
                <section className="dz-thread" aria-label="Thread">
                    <header className="dz-thread-head">
                        <h2>Thread</h2>
                        <button type="button" className="dz-icon-button" onClick={() => setThread(null)} title="Close the thread">
                            <FiX aria-hidden="true" />
                            <span className="dz-visually-hidden">Close the thread</span>
                        </button>
                    </header>

                    <MessageList
                        messages={[thread.parent, ...thread.replies]}
                        people={peopleOfOpen}
                        viewerKey={viewerKey}
                        canPost={Boolean(open.can.post)}
                        lastReadId={null}
                        onReply={() => {}}
                        onEdit={(m) => setEditing(m)}
                        onDelete={canDelete}
                        onReact={react}
                        onLoadOlder={() => {}}
                        hasOlder={false}
                        loading={false}
                        isThread
                    />

                    <Composer
                        conversation={open}
                        editing={editing}
                        sending={sending}
                        onSend={send}
                        onSaveEdit={saveEdit}
                        onCancelEdit={() => setEditing(null)}
                    />
                </section>
            )}

            {starting && (
                <NewConversation
                    workspaces={workspaces}
                    viewer={viewer}
                    onClose={() => setStarting(false)}
                    onCreated={(created) => {
                        setStarting(false);
                        loadList();
                        navigate(`/chats/${created.conversation_id}`);
                    }}
                />
            )}

            {notice && (
                <div className="dz-notice" role="status">
                    <span>{notice}</span>
                    <button type="button" className="dz-linkish" onClick={() => setNotice("")}>Dismiss</button>
                </div>
            )}
        </div>
    );
}
