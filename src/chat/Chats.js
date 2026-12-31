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
//  WHAT COMES OFF THE SOCKET DIRECTLY, AND WHY ONLY THESE TWO. Presence and
//  typing are the only payloads this screen believes without asking again.
//  Both are facts about a connection rather than about stored data, neither
//  exists anywhere to re-read, and the worst a wrong one can do is draw a
//  dot. The server still decides who is told: a typing event is only sent
//  to people who may read that conversation, and a presence event only
//  inside the teams that person is in.
//
//  THE SOCKET IS A NUDGE, NOT A SOURCE. An event says "something happened in
//  conversation 4012"; the screen then asks the server what, through the same
//  scoped routes as everything else. Taking message content straight off a
//  socket payload would be a second path to the data with its own chance of
//  being wrong about who may see it.
// ============================================================================

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import {
    FiMoreVertical, FiUserPlus, FiUsers, FiBell, FiBellOff, FiStar,
    FiArchive, FiEye, FiLogOut, FiMapPin,
} from "react-icons/fi";

import { api, uploadFiles } from "../api";
import { useSession } from "../session";
import { getSocket } from "../realtime";
import useEscapeToClose from "../utils/useEscapeToClose";
import useRefetchOnFocus from "../utils/useRefetchOnFocus";
import Avatar from "./Avatar";
import ConversationList from "./ConversationList";
import MessageList from "./MessageList";
import Composer from "./Composer";
import { planAttach } from "./uploadQueue";
import { newestStoredId } from "./newestStoredId";
import { unreadChanged } from "./useUnread";
import { clock, dayShort } from "../utils/when";
import NewConversation from "./NewConversation";
import GroupPeople from "./GroupPeople";
import InvitePeople from "./InvitePeople";
import { dzConfirm } from "../ui/Confirm";
import "./Chats.css";

// A nonce per composed message. crypto.randomUUID is in every browser dChat
// supports; the fallback is there so a test environment without it still
// sends something unique rather than nothing.
function makeNonce() {
    const c = typeof window !== "undefined" ? window.crypto : null;
    if (c && typeof c.randomUUID === "function") return c.randomUUID().slice(0, 36);
    return `n-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

// "14:32" for today, "yesterday at 14:32", then a date. A bare clock for
// something three days old reads as three minutes old, which is the one
// mistake a last seen line must not make.
function lastSeenLabel(value) {
    const at = new Date(value);
    if (Number.isNaN(at.getTime())) return "a while ago";

    const at24 = clock(at);
    const today = new Date();
    if (at.toDateString() === today.toDateString()) return at24;

    const yesterday = new Date(Date.now() - 86400000);
    if (at.toDateString() === yesterday.toDateString()) return `yesterday at ${at24}`;

    return `${dayShort(at)} at ${at24}`;
}

export default function Chats() {
    const { viewer, prefs, savePrefs, messageEditWindowHours } = useSession();
    const navigate = useNavigate();
    const { conversationId } = useParams();
    const openId = conversationId ? Number(conversationId) : null;

    // ?m=<id> is how a search result opens a conversation: at the hit
    // rather than at the bottom. It is a position, not a permission: the
    // conversation is loaded through the same scoped route either way, and
    // an id that is not in it simply lands at the end.
    const [params, setParams] = useSearchParams();
    const foundId = Number(params.get("m")) || null;

    const [workspaces, setWorkspaces] = useState([]);
    const [conversations, setConversations] = useState([]);
    const [loadingList, setLoadingList] = useState(true);
    // The last load of the list failed, so nothing on screen is the
    // server's word. How many in a row decides how long to wait.
    const [listFailed, setListFailed] = useState(false);
    const [listTry, setListTry] = useState(0);
    const failures = useRef(0);
    const [presence, setPresence] = useState({});
    // member_key -> when they were last connected. Sent for a one to one
    // chat and for nothing else; see the route.
    const [lastSeen, setLastSeen] = useState({});
    const [previewsHidden, setPreviewsHidden] = useState(Boolean(prefs && prefs.hide_previews));
    // conversation_id -> { member_key: { name, until } }
    const [typing, setTyping] = useState({});
    const [showMenu, setShowMenu] = useState(false);

    const [open, setOpen] = useState(null);          // the conversation, with members
    const [messages, setMessages] = useState([]);
    const [older, setOlder] = useState(null);        // the cursor for the page before
    const [loadingRoom, setLoadingRoom] = useState(false);
    const [roomError, setRoomError] = useState("");

    const [thread, setThread] = useState(null);      // { parent, replies }
    const [editing, setEditing] = useState(null);
    // R3b, BIG 2: who is in this chat, and changing it.
    const [showPeople, setShowPeople] = useState(false);
    // "Invite people", sir's F1 page 12. Only a client user with "Can invite"
    // ticked in dAdmin's Teams and Mapping has it, so the menu asks the
    // server once per team rather than guessing from a role. The server
    // checks again on the way in: this is what to draw, not permission.
    const [inviteTeam, setInviteTeam] = useState(null);
    const [mayInvite, setMayInvite] = useState({});
    // ASKED AGAIN WHEN THE SETUP MOVES. Bumping this re-runs the effect
    // below. See where it is bumped, under the socket, for the bug that
    // put it here.
    const [inviteEpoch, setInviteEpoch] = useState(0);
    const [sending, setSending] = useState(false);
    // Files picked in a composer and on their way up. One entry per file:
    // { key, where, name, size, progress, attachment_id, stored, error,
    // cancel }. ONE LIST FOR BOTH COMPOSERS, with `where` saying which, so
    // a file picked in the thread panel does not appear in the
    // conversation's composer and the other way round. Two lists would be
    // two copies of the same four handlers.
    const [uploads, setUploads] = useState([]);

    // THE QUEUE AS IT IS, NOT AS IT IS PAINTED. React applies a state
    // update after the handler has finished, so a handler cannot ask
    // "what is in the queue right now" by reading the state it was
    // rendered with: pick a file twice quickly and both picks look at an
    // empty queue. This holds the same list, updated the moment a chip is
    // claimed, so the "is it already here" check has something true to
    // read. The effect below keeps it honest for everything that happens
    // later: progress, failures, removals.
    const queueRef = useRef([]);
    // What the server says the limit is. Starts at the same default the
    // setting has, and is corrected by the first answer, so the composer
    // can refuse the eleventh file without a round trip while never
    // disagreeing with the server about the number.
    const [maxFiles, setMaxFiles] = useState(10);
    // What the server says is allowed, in words, for the "See allowed
    // types" tooltip beside a refused file. Empty until an upload answers.
    const [allowedTypes, setAllowedTypes] = useState([]);
    const [starting, setStarting] = useState(false);

    const [notice, setNotice] = useState("");
    // WHO HAS PLAYED EACH VOICE NOTE on the page, keyed by attachment id.
    // Held here rather than inside each bubble because a tick arriving over
    // the socket has to reach the bubble it belongs to, and because a
    // message reloaded from the server must not forget one.
    const [played, setPlayed] = useState({});
    // THE PINNED STRIP under the header, sir's answer of 25 December. A pin
    // belongs to the conversation, so this is read per room and re-read
    // whenever a message in it changes, which is how a pin or an unpin by
    // somebody else reaches this screen with nothing refreshed.
    const [pins, setPins] = useState([]);
    const [pinsOpen, setPinsOpen] = useState(false);

    const viewerKey = viewer.kind === "client"
        ? `c:${viewer.client_user_id}`
        : `e:${viewer.emp_id}`;

    // ASKED PER TEAM, and only for a client: a Dolluz employee never
    // invites anybody from inside dChat, so there is nothing to ask.
    //
    //  IT USED TO ASK ONCE AND REMEMBER THE ANSWER FOR EVER. An admin who
    //  ticked "Can invite" in dAdmin while the person had the chat open saw
    //  nothing happen on their screen: the answer was already in hand, so
    //  nothing asked again, and only F5 brought the item out. Tested on 31
    //  December: still missing after 73 seconds, there after one refresh.
    //  Every other change an admin makes lands in three or four seconds,
    //  so this was the odd one out and nobody would have guessed why.
    //
    //  So the answer is thrown away whenever the server says this person's
    //  teams have moved, and asked for again. That event is already sent
    //  the moment the tick is saved - Setup_server's tellTeamsMoved - so
    //  nothing new had to be announced, only listened to.
    const openTeamId = open && open.is_team_chat ? Number(open.team_id) : 0;
    useEffect(() => {
        if (viewer.kind !== "client" || !openTeamId) return undefined;
        let alive = true;
        api.get(`/api/v1/team-invites/${openTeamId}`)
            .then((r) => { if (alive) setMayInvite((was) => ({ ...was, [openTeamId]: Boolean(r.may_invite) })); })
            .catch(() => { if (alive) setMayInvite((was) => ({ ...was, [openTeamId]: false })); });
        return () => { alive = false; };
    }, [viewer.kind, openTeamId, inviteEpoch]);

    // ── The list ─────────────────────────────────────────────────────────
    const loadList = useCallback(async () => {
        try {
            const [spaces, rooms] = await Promise.all([
                api.get("/api/v1/workspaces"),
                api.get("/api/v1/conversations"),
            ]);
            setWorkspaces(spaces.workspaces || []);
            setConversations(rooms.conversations || []);
            setPresence((was) => ({ ...was, ...(rooms.presence || {}) }));
            setPreviewsHidden(Boolean(rooms.previews_hidden));
            // It worked, so the screen may speak for the server again.
            failures.current = 0;
            setListFailed(false);
        } catch (e) {
            // A LOAD THAT FAILED IS NOT AN ANSWER. Without this the screen
            // kept an empty team list, finished loading, and told somebody
            // with five teams that they are in none, which is what the rate
            // limiter looked like from the outside. The list now says the
            // server is busy and tries again on its own.
            failures.current += 1;
            setListFailed(true);
            // A second failure must start a second wait, and the flag
            // above has not changed, so this is what wakes the timer.
            setListTry((n) => n + 1);
            setNotice(e.message);
        } finally {
            setLoadingList(false);
        }
    }, []);

    useEffect(() => { loadList(); }, [loadList]);

    // Back off rather than hammer: two seconds, then four, then eight, up
    // to half a minute. The rate limiter is the most likely reason to be
    // here, and a tight retry loop is how a busy server is kept busy.
    useEffect(() => {
        if (!listFailed) return undefined;
        const wait = Math.min(2000 * 2 ** (failures.current - 1), 30000);
        const timer = setTimeout(() => { loadList(); }, wait);
        return () => clearTimeout(timer);
    }, [listFailed, listTry, loadList]);

    // ── The open conversation ────────────────────────────────────────────
    const loadRoom = useCallback(async (id, around) => {
        setLoadingRoom(true);
        setRoomError("");
        try {
            const where = around ? `&around=${around}` : "";
            const [detail, page] = await Promise.all([
                api.get(`/api/v1/conversations/${id}`),
                api.get(`/api/v1/conversations/${id}/messages?limit=50${where}`),
            ]);
            // An answer without a conversation in it is not an answer. It
            // should not happen, and when it does the screen says so
            // rather than rendering half a page and throwing on the first
            // field it reaches for.
            if (!detail || !detail.conversation || !detail.conversation.can) {
                throw Object.assign(new Error("That conversation did not come back."), { status: 404 });
            }

            setOpen({ ...detail.conversation, members: detail.members || [] });
            setPresence((was) => ({ ...was, ...(detail.presence || {}) }));
            setLastSeen((was) => ({ ...was, ...(detail.last_seen || {}) }));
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
        if (!openId) { setOpen(null); setMessages([]); setThread(null); setUploads([]); return; }
        setThread(null);
        setEditing(null);
        // The queue belongs to the conversation it was picked in. The
        // server would refuse a file attached to a different one anyway;
        // emptying it here is so nobody watches a file they picked
        // somewhere else sitting in this composer.
        setUploads([]);

        // AND THEN THE ONES THE SERVER IS STILL HOLDING FOR THIS ROOM.
        // Files uploaded and not sent survive a reload, which is the
        // point of uploading before sending. They also count towards the
        // files-per-message limit, so if they were not shown the limit
        // would be counting something invisible.
        let alive = true;
        api.get(`/api/v1/conversations/${openId}/attachments/pending`)
            .then((answer) => {
                if (!alive) return;
                const waiting = (answer.attachments || []).map((a) => ({
                    key: `pending-${a.attachment_id}`,
                    where: "main",
                    name: a.name,
                    size: a.size_bytes,
                    progress: 100,
                    attachment_id: a.attachment_id,
                    stored: a,
                    error: "",
                }));
                if (waiting.length) setUploads(waiting);
            })
            .catch(() => {});
        loadRoom(openId, foundId);
        return () => { alive = false; };
    }, [openId, foundId, loadRoom]);

    // The highlight is a moment, not a state. It fades, and the address is
    // tidied up with it so that a reload does not jump back to a message
    // somebody has long since read past.
    useEffect(() => {
        if (!foundId) return undefined;
        const timer = setTimeout(() => {
            setParams((was) => {
                const next = new URLSearchParams(was);
                next.delete("m");
                return next;
            }, { replace: true });
        }, 4000);
        return () => clearTimeout(timer);
    }, [foundId, setParams]);

    // ── Marking read ─────────────────────────────────────────────────────
    // Only what has actually been looked at, and only forward. The server
    // refuses to move the pointer backwards, so a late answer from a tab that
    // was behind cannot make read messages unread again.
    //
    // ONLY A MESSAGE THE SERVER HAS. The newest row on screen is not always
    // a stored message: the moment you press Send, an optimistic copy is
    // drawn with an id of "pending-<nonce>" so there is something to look at
    // before the server answers. This read marker sent that id, the server
    // could not read a number out of it, and every send answered 400 with
    // "Say which message you have read up to." Nothing broke on screen,
    // because a failed read marker is swallowed on purpose, so it sat in the
    // log instead. A message that failed to send keeps its pending id for
    // good, which is how one bad send turned into a 400 on every send after
    // it.
    //
    // So the pointer is moved to the newest message that HAS a stored id,
    // and if there is none yet, nothing is sent at all. The next arrival
    // moves it, because this runs again whenever the list changes. The
    // choosing is in newestStoredId.js, with its own tests.
    const lastReadRef = useRef(null);
    useEffect(() => {
        if (!open || !open.is_member || messages.length === 0) return;

        const newest = newestStoredId(messages);
        if (newest === null) return;

        if (lastReadRef.current === newest) return;
        lastReadRef.current = newest;

        api.post(`/api/v1/conversations/${open.conversation_id}/messages/read`, {
            last_message_id: newest,
        })
            .then(() => {
                setConversations((was) =>
                    was.map((c) => (c.conversation_id === open.conversation_id ? { ...c, unread: 0 } : c))
                );
                // The badge on the Chats icon lives in the shell, which
                // hears no socket event when THIS tab is the one that did
                // the reading. One word to it, and it asks the server.
                unreadChanged();
            })
            .catch(() => { /* a failed read marker is not worth interrupting anybody */ });
    }, [open, messages]);

    // Which team the open room belongs to, kept in a ref so the socket
    // handlers can read it without the whole socket effect depending on
    // the conversation object and rebuilding itself on every redraw.
    const openTeamRef = useRef(null);
    useEffect(() => {
        openTeamRef.current = open && open.team_id ? Number(open.team_id) : null;
    }, [open]);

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

        // ── THE TEAMS THIS PERSON IS IN HAVE CHANGED ─────────────────────
        //
        // Added to a team in dAdmin, or taken out of one. dAdmin is a
        // different app in a different process and has no way to send this
        // browser anything, so the server works it out on its own: the
        // socket sweep re-asks who every open connection is, every sixty
        // seconds, and says so when the answer moves.
        //
        // Nothing listened. Somebody added to a team sat looking at "You
        // are not in a team yet" until they reloaded, which is the one
        // moment a chat app most needs to look alive. The whole fix is to
        // re-read the list when the server says the teams moved: the rooms
        // appear, or a team taken away takes its rooms with it.
        const onTeams = () => {
            loadList();
            // And whether this person may invite, which moves with the
            // same event and used to be remembered for ever.
            setInviteEpoch((n) => n + 1);
        };

        // ── THE TEAM ITSELF CHANGED, NOT WHO IS IN IT ────────────────────
        //
        // Renamed, archived, reopened or deleted in dAdmin. Every one of
        // these used to need a reload: a team renamed kept its old name on
        // the row and in the header, and an archived one carried on
        // looking open until the sweep came round.
        //
        // The list is re-read, and the room on screen with it when it
        // belongs to that team, because its name, its archived marker and
        // whether the composer is there all come from the room rather
        // than from the row.
        const onTeamChanged = (payload) => {
            loadList();
            const movedTeam = Number(payload && payload.team_id);
            if (openId && movedTeam && Number(openTeamRef.current) === movedTeam) {
                loadRoom(openId);
            }
        };

        // Somebody's dot changed. Kept for every key the screen has heard
        // about, so a dot stays right when a conversation is reopened.
        const onPresence = (payload) => {
            if (!payload || !payload.member_key) return;
            setPresence((was) => ({ ...was, [payload.member_key]: payload.status }));
        };

        // Somebody started or stopped typing. Held with an expiry, because a
        // browser that is closed mid-sentence never sends the stop.
        const onTyping = (payload) => {
            if (!payload || !payload.conversation_id || !payload.member_key) return;
            const id = Number(payload.conversation_id);
            setTyping((was) => {
                const room = { ...(was[id] || {}) };
                if (payload.typing) {
                    room[payload.member_key] = {
                        name: payload.name || "Somebody",
                        until: Date.now() + (Number(payload.expires_in_ms) || 6000),
                    };
                } else {
                    delete room[payload.member_key];
                }
                return { ...was, [id]: room };
            });
        };

        // Somebody read up to a message. The only thing that changes on this
        // screen is the "Seen by" line under the reader's own messages, and
        // the count is the server's to work out, so the open page is asked
        // again rather than counted here.
        const onRead = (payload) => {
            const id = Number(payload && payload.conversation_id);
            if (id !== openId) return;
            if (payload.member_key === viewerKey) return;
            refreshSeen();
        };

        const onPlayedTick = (detail) => {
            if (!detail || !detail.attachment_id) return;
            setPlayed((was) => ({ ...was, [detail.attachment_id]: detail.played }));
        };

        socket.on("message:new", onNew);
        socket.on("message:updated", onChanged);
        socket.on("message:deleted", onChanged);
        socket.on("conversation:new", onConversation);
        socket.on("conversation:updated", onConversation);
        socket.on("session:teams", onTeams);
        socket.on("team:changed", onTeamChanged);
        // ESCALATION EVENTS NO LONGER TOUCH THIS LIST. They used to
        // re-read it, because raising one put a marker on a chat row and
        // a count on the Escalated chip. Both are gone: an escalation
        // does not belong to a chat any more. The rail badge and the
        // toasts still listen, in useEscalationAlerts, which is where
        // that belongs.
        socket.on("presence:changed", onPresence);
        socket.on("typing:changed", onTyping);
        socket.on("conversation:read", onRead);
        // A PLAYED TICK, which moves on the SENDER's screen with nobody
        // touching the chat. The server only sends it to people who may
        // read the note, so there is nothing to check here.
        socket.on("attachment:played", onPlayedTick);

        return () => {
            socket.off("message:new", onNew);
            socket.off("message:updated", onChanged);
            socket.off("message:deleted", onChanged);
            socket.off("conversation:new", onConversation);
            socket.off("conversation:updated", onConversation);
            socket.off("session:teams", onTeams);
            socket.off("team:changed", onTeamChanged);
            socket.off("presence:changed", onPresence);
            socket.off("typing:changed", onTyping);
            socket.off("conversation:read", onRead);
            socket.off("attachment:played", onPlayedTick);
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [openId, thread, loadList, loadRoom]);

    // THE BACKUP, for a live event that never arrived. See
    // utils/useRefetchOnFocus: throttled, and never while the tab is
    // hidden. The open room is re-read too, because its name, its
    // archived marker and its composer all come from the room.
    useRefetchOnFocus(() => {
        loadList();
        if (openId) loadRoom(openId);
        setInviteEpoch((n) => n + 1);
    });

    // ESCAPE PUTS THE ROOM MENU AWAY. It had no way out but the three dots
    // it came from: Escape did nothing and a click elsewhere did nothing,
    // which is not how a menu behaves anywhere else in the app or in any
    // other app. Only while it is open, so Escape on the chat itself still
    // belongs to the composer, which uses it to leave an edit.
    const closeRoomMenu = useCallback(() => setShowMenu(false), []);
    useEscapeToClose(closeRoomMenu, showMenu);

    // Expiring the typing flags. One timer for the screen rather than one
    // per person, and it only runs while somebody is actually typing.
    const anyTyping = Object.values(typing).some((room) => Object.keys(room || {}).length > 0);
    useEffect(() => {
        if (!anyTyping) return undefined;
        const timer = setInterval(() => {
            const now = Date.now();
            setTyping((was) => {
                let changed = false;
                const next = {};
                for (const [id, room] of Object.entries(was)) {
                    const kept = {};
                    for (const [key, entry] of Object.entries(room || {})) {
                        if (entry.until > now) kept[key] = entry;
                        else changed = true;
                    }
                    next[id] = kept;
                }
                return changed ? next : was;
            });
        }, 1500);
        return () => clearInterval(timer);
    }, [anyTyping]);

    // Telling everybody else that this person is typing. The composer calls
    // it; the server decides who hears it.
    const sayTyping = useCallback((on) => {
        const socket = typeof getSocket === "function" ? getSocket() : null;
        if (!socket || typeof socket.emit !== "function" || !openId) return;
        socket.emit("typing", { conversation_id: openId, typing: Boolean(on) });
    }, [openId]);

    // Re-read the open page's "Seen by" counts, which is a property of other
    // people's reading rather than of the messages themselves.
    const refreshSeen = useCallback(async () => {
        if (!openId) return;
        try {
            const page = await api.get(`/api/v1/conversations/${openId}/messages?limit=50`);
            const bySeen = new Map(
                (page.messages || []).map((m) => [m.message_id, m.seen_by])
            );
            setMessages((was) => was.map((m) => (
                bySeen.has(m.message_id) ? { ...m, seen_by: bySeen.get(m.message_id) } : m
            )));
        } catch (e) { /* the next open will be right */ }
    }, [openId]);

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
            // A TASK CARD CHANGES THE LIST, not just this room. The Tasks
            // chip is "chats with a card in them", and the room it just
            // landed in is the one the chip has to start including. Only for
            // a card: re-reading the whole list on every ordinary message
            // would be a request per message.
            if (data.message && data.message.ticket_id) loadList();
        } catch (e) { /* out of scope now, or gone. The list will catch up. */ }
    }

    // Read when a room opens and after any pin changes. Cheap: twenty rows
    // at most, and only for the room on the screen.
    const loadPins = useCallback(async (id) => {
        if (!id) { setPins([]); return; }
        try {
            const data = await api.get(`/api/v1/conversations/${id}/messages/pins`);
            setPins(data.pins || []);
        } catch {
            // A strip that would not load is not worth a sentence over the
            // conversation. The messages themselves are still there.
            setPins([]);
        }
    }, []);

    useEffect(() => { loadPins(openId); setPinsOpen(false); }, [openId, loadPins]);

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

    // ── Assign as task, from the Send dropdown ───────────────────────────
    //
    // PAVITHRAN, 29 DECEMBER: the line you have just typed becomes the task,
    // here, in this room. No form, no second screen, no deadline to answer
    // for. It was a redirect to the New task form before, which meant typing
    // the thing twice and answering three questions to say "remember this".
    //
    // The typed line is the title, the task goes to the other person in the
    // room, it has NO ETA (one can be set later from the task itself), and
    // it lands in the chat as a message of its own that is drawn as a task.
    // Clicking that is what opens the task page.
    //
    // THE OTHER PERSON IS READ FROM THE ROOM, not from anything typed. A DM
    // has exactly one other member, which is what makes a DM a DM.
    //
    // Returns true when the task was made, so the box clears only then: a
    // line that failed to become a task is still a line somebody typed and
    // must not vanish.
    async function assignAsTask(line) {
        if (!open || open.kind !== "dm") return false;
        const words = String(line || "").trim();
        if (!words) return false;
        const other = (open.members || []).find((m) => m.member_key !== viewerKey);
        if (!other) return false;

        // ARE YOU SURE. Pavithran, 29 December. Assign as task sits one
        // item below Send now in the same little menu, and the two do very
        // different things: one says a sentence, the other gives somebody
        // a job with their name on it. The question shows the words that
        // are about to become the task, so a misfire is caught before it
        // reaches the other person rather than after.
        const yes = await dzConfirm({
            title: `Make this a task for ${other.name || "them"}?`,
            message: `"${words}" becomes the task, in this chat, with no deadline.`
                + " They are told, and you can set an ETA or cancel it afterwards.",
            confirmLabel: "Assign the task",
        });
        if (!yes) return false;

        try {
            const made = await api.post("/api/v1/tickets", {
                title: words,
                owner_key: other.member_key,
                // Which room it was typed in. The server believes this only
                // when it IS the task's own DM, and that is what lets the
                // words go in as the message rather than a wordless card.
                conversation_id: open.conversation_id,
            });
            const ref = made && made.ticket ? made.ticket.reference : "the task";
            setNotice(`${ref} assigned to ${other.name || "them"}.`);
            return true;
        } catch (e) {
            setNotice(e.message || "Could not make that a task.");
            return false;
        }
    }

    // ── Actions ──────────────────────────────────────────────────────────
    // toThread is explicit rather than read off the thread panel being
    // open. Both composers are on the screen at once, as they are in F1, so
    // "is a thread open" stopped being the same question as "which box did
    // this come from".
    async function send(body, toThread = false, fileIds = []) {
        if (!open) return;
        const nonce = makeNonce();
        const parentId = toThread && thread ? thread.parent.message_id : null;
        const files = Array.isArray(fileIds) ? fileIds : [];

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
            attachment_count: files.length,
            // The files are already uploaded, so the optimistic copy can
            // draw them properly rather than showing a blank space that
            // fills in when the server answers.
            attachments: files
                .map((id) => uploads.find((u) => u.attachment_id === id))
                .filter(Boolean)
                .map((u) => u.stored),
            created_time: new Date().toISOString(),
            reactions: [],
        };

        if (parentId) {
            setThread((was) => was && { ...was, replies: [...was.replies, pending] });
        } else {
            setMessages((was) => [...was, pending]);
        }

        // The queue empties the moment the message is drawn. A file that
        // failed to send is reported on the message, not left sitting in a
        // composer somebody has already pressed Send in.
        setUploads((was) => was.filter((u) => !files.includes(u.attachment_id)));

        setSending(true);
        try {
            const data = await api.post(
                `/api/v1/conversations/${open.conversation_id}/messages`,
                { body, client_nonce: nonce, parent_message_id: parentId, attachment_ids: files }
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

    // ── Attaching ────────────────────────────────────────────────────────
    // One request per file, rather than one for the batch, so a progress
    // bar means something and cancelling one does not cancel the others.
    // WHAT THE SERVER STILL THINKS IS WAITING. An upload that was
    // cancelled after the bytes arrived, or a tab that was closed
    // mid-send, leaves a row the composer knows nothing about. Those rows
    // are real: they hold disk and they count towards the files-per-
    // message limit, which is how nine files on the screen became "one
    // file was left out". So the composer reconciles: anything the server
    // is holding for this person in this conversation that is not a chip
    // on the screen is deleted, now, rather than in six hours.
    const sweepOrphans = useCallback(async (room, keep) => {
        try {
            const answer = await api.get(`/api/v1/conversations/${room}/attachments/pending`);
            const mine = new Set(keep);
            await Promise.all(
                (answer.attachments || [])
                    .filter((a) => !mine.has(a.attachment_id))
                    .map((a) => api.del(`/api/v1/attachments/${a.attachment_id}`).catch(() => {}))
            );
        } catch {
            // Tidying up is not worth a message on the screen. The six
            // hour sweeper is behind this.
        }
    }, []);

    // Everything else that touches the queue - progress, a refusal, the
    // cross, sending - goes through setUploads, so one effect is enough to
    // keep the ref true.
    useEffect(() => { queueRef.current = uploads; }, [uploads]);

    function attach(picked, where = "main") {
        if (!open) return;
        const room = open.conversation_id;

        // THE QUEUE DECIDES, NOT THE SCREEN. Both the "how many will fit"
        // count and the "is this one already here" check run inside the
        // state update, so they read the queue as it stands at that
        // instant. Reading it from the render instead was the bug: pick a
        // file twice quickly, or have two pickers fire for one drop, and
        // each call looked at a queue that did not have the other's chip
        // in it yet, so both went through and the same file sat there
        // twice. A chip is now claimed and compared in the same breath.
        // The keys are made out here, one per picked file, so that running
        // the update twice (React does that in development to catch exactly
        // the kind of hidden state this function used to keep) produces the
        // same chips both times rather than a second set with new keys.
        const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        const prepared = Array.from(picked).map((file, i) => ({ file, key: `${stamp}-${i}` }));

        const plan = planAttach(queueRef.current, prepared, { where, maxFiles });
        queueRef.current = plan.queue;

        // Only the new chips are added, by key, so an upload that finished
        // or failed while this was being worked out is not written over.
        if (plan.start.length) {
            setUploads((was) => {
                const have = new Set(was.map((u) => u.key));
                const add = plan.queue.filter((u) => !have.has(u.key));
                return add.length ? [...was, ...add] : was;
            });
        }

        if (plan.note) setNotice(plan.note);
        for (const { key, file } of plan.start) startUpload(key, file, room);
    }

    // The bytes themselves. The chip already exists by the time this runs,
    // so everything here is an update to a chip that is on the screen.
    function startUpload(key, file, room) {
        const job = uploadFiles(`/api/v1/conversations/${room}/attachments`, [file], {
            onProgress: (pc) => setUploads((was) =>
                was.map((u) => (u.key === key ? { ...u, progress: pc } : u))),
        });

        setUploads((was) => was.map((u) => (u.key === key ? { ...u, cancel: job.cancel } : u)));

        job.done.then((answer) => {
            if (answer.max_files_per_message) setMaxFiles(Number(answer.max_files_per_message));
            if (Array.isArray(answer.allowed_types)) setAllowedTypes(answer.allowed_types);

            const stored = (answer.attachments || [])[0];
            const refused = (answer.refused || [])[0];

            // The server recognised it as a file this person has already
            // uploaded here. There is one row on its side, so there is one
            // chip on this side.
            if (stored && stored.already_attached) {
                setUploads((was) => was.filter((u) => u.key !== key));
                setNotice(`Already attached: ${file.name}`);
                return;
            }

            setUploads((was) => {
                // THE LAST GUARD. Whatever happened on the way here, two
                // chips may never hold the same attachment. If one already
                // does, this one goes rather than joining it.
                if (stored && was.some((u) => u.key !== key && u.attachment_id === stored.attachment_id)) {
                    setNotice(`Already attached: ${file.name}`);
                    return was.filter((u) => u.key !== key);
                }
                return was.map((u) => (u.key === key
                    ? {
                        ...u,
                        progress: 100,
                        attachment_id: stored ? stored.attachment_id : null,
                        stored: stored || null,
                        error: stored ? "" : (refused ? refused.reason : "That file was not accepted."),
                        not_allowed: Boolean(refused && refused.not_allowed),
                    }
                    : u));
            });
        }).catch((e) => {
            // A cancelled upload may still have landed: the bytes can
            // arrive and the row be written in the moment between pressing
            // the cross and the connection closing. The chip is already
            // gone from the screen, so the server is told to let go of
            // whatever it kept.
            if (e && e.cancelled) {
                setUploads((was) => {
                    sweepOrphans(room, was.filter((u) => u.attachment_id).map((u) => u.attachment_id));
                    return was;
                });
                return;
            }
            if (e && e.body && e.body.max_files_per_message) {
                setMaxFiles(Number(e.body.max_files_per_message));
            }
            // STORAGE NOT BEING SET UP IS NOT ONE FILE FAILING. Every file
            // in the queue would fail the same way, so the queue is emptied
            // and the reason is said once, at the top, rather than repeated
            // on four chips.
            if (e && e.body && e.body.storage_not_ready) {
                setUploads([]);
                setNotice("File sharing is not set up yet. Your message can still be sent as text.");
                return;
            }
            setUploads((was) => was.map((u) => (u.key === key ? { ...u, error: e.message } : u)));
        });
    }

    // The cross on a queued file. Before it has arrived this stops the
    // upload; after it has, it takes the file off the message AND off the
    // server, because a file nobody is going to send should not sit on the
    // disk waiting six hours for the sweeper.
    function dropUpload(key) {
        const item = uploads.find((u) => u.key === key);
        const room = open && open.conversation_id;
        setUploads((was) => was.filter((u) => u.key !== key));
        if (!item) return;

        if (item.attachment_id) {
            api.del(`/api/v1/attachments/${item.attachment_id}`).catch(() => {});
            return;
        }
        if (typeof item.cancel === "function") item.cancel();
        // The abort may have beaten the insert or lost to it. Either way
        // the server is asked, a moment later, to hold nothing this
        // composer is not showing.
        if (room) {
            setTimeout(() => {
                setUploads((was) => {
                    sweepOrphans(room, was.filter((u) => u.attachment_id).map((u) => u.attachment_id));
                    return was;
                });
            }, 400);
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
        const yes = await dzConfirm(mine
            ? {
                title: "Delete this message?",
                message: "It will show as deleted to everybody in the conversation.",
                confirmLabel: "Delete",
                danger: true,
            }
            : {
                title: "Delete somebody else's message?",
                message: "This is recorded in the audit log with your name.",
                confirmLabel: "Delete it",
                danger: true,
            });
        if (!yes) return;

        try {
            await api.del(`/api/v1/messages/${message.message_id}`);
            refreshMessage(message.message_id);
        } catch (e) {
            setNotice(e.message);
        }
    }

    // ── PIN AND SAVE ─────────────────────────────────────────────────────
    //
    // F1 page 11, feature 20. Pin belongs to the room and everybody in it
    // sees it; save belongs to one person and nobody else can see that they
    // did it. Both toggle, because a pin that cannot be taken down is a
    // decoration and CLAUDE.md asks that anything a person can do they can
    // undo.
    //
    // The room is told about a pin by the server, over the same
    // message:updated event an edit uses, so the other side's copy changes
    // without anybody refreshing. A save tells nobody, which is the point,
    // so this one re-reads only its own copy.
    async function pin(message) {
        try {
            if (message.pinned) await api.del(`/api/v1/messages/${message.message_id}/pin`);
            else await api.post(`/api/v1/messages/${message.message_id}/pin`);
            refreshMessage(message.message_id);
            loadPins(openId);
        } catch (e) { setNotice(e.message || "Could not change that pin."); }
    }

    async function save(message) {
        try {
            if (message.saved) await api.del(`/api/v1/messages/${message.message_id}/save`);
            else await api.post(`/api/v1/messages/${message.message_id}/save`);
            refreshMessage(message.message_id);
        } catch (e) { setNotice(e.message || "Could not save that."); }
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

    // Up arrow in an empty box edits the last thing you said. R3b: and only
    // if it can still be edited. It used to find the last message of yours
    // whatever its age, open "Editing your message", take the new words and
    // then be refused by the server - which is the same complaint as the
    // Edit button, arriving by a different door.
    //
    // It walks back past messages that are too old rather than giving up on
    // the first one, so the arrow still works in a room where you said
    // something yesterday and something a minute ago.
    function editLast() {
        const hours = Number(messageEditWindowHours);
        const stillOpen = (m) => {
            if (!Number.isFinite(hours) || hours <= 0) return false;
            if (m.pending) return false;
            return Date.now() - new Date(m.created_time).getTime() <= hours * 60 * 60 * 1000;
        };
        const mine = [...messages].reverse().find(
            (m) => m.sender.key === viewerKey && !m.deleted && !m.pending && stillOpen(m)
        );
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
        const yes = await dzConfirm({
            title: "Archive this conversation?",
            message: "Nobody will be able to post in it, and you can bring it back.",
            confirmLabel: "Archive",
        });
        if (!yes) return;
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
        const yes = await dzConfirm({
            title: "Leave this conversation?",
            message: "You will stop seeing it and stop getting its messages.",
            confirmLabel: "Leave",
            danger: true,
        });
        if (!yes) return;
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
    // A DM and an unnamed group are named by who is in them. The list route
    // now carries the members of every row, so a DM in the sidebar has the
    // other person's name from the first paint rather than only once it has
    // been opened.
    const peopleOfOpen = useMemo(() => {
        const map = new Map();
        for (const m of (open && open.members) || []) map.set(m.member_key, m);
        return map;
    }, [open]);

    const nameFor = useCallback((room) => {
        if (room.name) return room.name;

        const members = (room.conversation_id === openId && open && open.members)
            ? open.members
            : (room.members || []);
        const others = members.filter((m) => m.member_key !== viewerKey);
        if (others.length) return others.map((m) => m.name).join(", ");

        // A DM with nobody else in it is a DM with somebody who has left the
        // team. It keeps its history and needs a name.
        return room.kind === "dm" ? "Direct message" : "Group chat";
    }, [open, openId, viewerKey]);

    // ── The line under the conversation name ─────────────────────────────
    //
    // TWO DIFFERENT LINES, because a one to one chat and a room are two
    // different questions. In a room you want to know who is in it and how
    // many are about: "Neeha, Rajinesh, Shoban and you - 3 online", as F1
    // writes it. In a one to one chat there is only one other person and
    // their name is already the title, so "Neeha and you - 1 online" said
    // nothing twice and then said the wrong thing: whether THEY are there
    // is the only fact that matters, and "1 online" did not even say which
    // of the two of you it meant.
    const headLine = useMemo(() => {
        if (!open) return "";
        const members = open.members || [];
        if (!members.length) return open.team_name || "";

        const others = members.filter((m) => m.member_key !== viewerKey);

        if (open.kind === "dm") {
            const them = others[0];
            if (!them) return "This person has left the team.";
            const status = presence[them.member_key];
            if (status === "online") return "Online";
            if (status === "away") return "Away";
            const when = lastSeen[them.member_key];
            return when ? `Last seen ${lastSeenLabel(when)}` : "Offline";
        }

        const names = others.map((m) => m.name);
        const mine = members.length !== names.length;

        let who;
        if (names.length === 0) who = "Just you";
        else if (names.length <= 3) {
            who = names.join(", ") + (mine ? " and you" : "");
        } else {
            who = `${names.slice(0, 2).join(", ")} and ${names.length - 2} others${mine ? ", and you" : ""}`;
        }

        // ONLY THE ONES WHO ARE ACTUALLY AT THE SCREEN. Somebody away is
        // connected but not there, and their dot is already amber, so
        // counting them would make the header disagree with the dots in
        // the member list beside it.
        const online = members.filter(
            (m) => presence[m.member_key] === "online"
        ).length;

        return online > 0 ? `${who} - ${online} online` : who;
    }, [open, presence, lastSeen, viewerKey]);

    // Who is typing in the open conversation, as a sentence.
    const typingLine = useMemo(() => {
        const room = typing[openId] || {};
        const names = Object.values(room).map((t) => t.name);
        if (!names.length) return "";
        if (names.length === 1) return `${names[0]} is typing...`;
        if (names.length === 2) return `${names[0]} and ${names[1]} are typing...`;
        return "Several people are typing...";
    }, [typing, openId]);

    // Searching messages. The server decides what may be found; this only
    // asks. Kept here with every other call to the server rather than in
    // the list component, so there is one file that talks to the API.
    const searchMessages = useCallback(async (text) => {
        try {
            return await api.get(`/api/v1/search/messages?q=${encodeURIComponent(text)}`);
        } catch (e) {
            return { results: [], note: e.message };
        }
    }, []);

    // The same search, over file names. A separate call rather than one
    // endpoint returning both, because the two lists are paged, capped and
    // ordered differently, and because the files page asks the very same
    // question with a different limit.
    const searchFiles = useCallback(async (text) => {
        try {
            return await api.get(`/api/v1/files?limit=5&q=${encodeURIComponent(text)}`);
        } catch {
            // A file search that fails must not take the message results
            // down with it. The section simply does not appear.
            return { files: [] };
        }
    }, []);

    async function togglePreviews() {
        setShowMenu(false);
        const next = !previewsHidden;
        setPreviewsHidden(next);
        const done = await savePrefs({ hide_previews: next });
        if (!done.ok) {
            setPreviewsHidden(!next);
            setNotice(done.message);
            return;
        }
        // The text itself is the server's to send or withhold, so the list
        // has to be asked again rather than redrawn from what is in hand.
        loadList();
    }

    const canDelete = Object.assign(
        (message) => remove(message),
        { canAlways: viewer.kind === "employee" && viewer.role === "admin" }
    );

    return (
        <div className="dz-chats">
            <ConversationList
                workspaces={workspaces}
                conversations={conversations}
                presence={presence}
                previewsHidden={previewsHidden}
                viewerKey={viewerKey}
                openId={openId}
                loading={loadingList}
                serverBusy={listFailed}
                nameFor={nameFor}
                onOpen={(room) => navigate(`/chats/${room.conversation_id}`)}
                onNew={() => setStarting(true)}
                onSearchMessages={searchMessages}
                onSearchFiles={searchFiles}
                onOpenFile={(hit) =>
                    navigate(`/chats/${hit.conversation_id}?m=${hit.message_id}`)}
                onSeeAllFiles={(text) =>
                    navigate(`/files?q=${encodeURIComponent(text)}`)}
                onOpenMessage={(hit) =>
                    navigate(`/chats/${hit.conversation_id}?m=${hit.message_id}`)}
            />

            <section className="dz-room-pane" aria-label="Conversation">
                {!openId ? (
                    <div className="dz-room-blank">
                        <h2>Pick a chat</h2>
                        <p>
                            Your chats are on the left, newest first. The tag on a row
                            says which team it belongs to, and you only ever see the
                            teams you are in.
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
                                <Avatar
                                    name={nameFor(open)}
                                    seed={
                                        open.kind === "dm"
                                            ? (open.members || []).filter((m) => m.member_key !== viewerKey)
                                                .map((m) => m.member_key)[0] || `c${open.conversation_id}`
                                            : `c${open.conversation_id}`
                                    }
                                    symbol={open.kind === "channel" ? (open.is_private ? "\u2022" : "#") : null}
                                    status={
                                        open.kind === "dm"
                                            ? presence[(open.members || []).filter((m) => m.member_key !== viewerKey)
                                                .map((m) => m.member_key)[0]] || "offline"
                                            : null
                                    }
                                    size={44}
                                />
                                {/* A CLASS, BECAUSE A FLEX CHILD WILL NOT
                                    SHRINK WITHOUT ONE. The name below is
                                    already told to cut itself with an
                                    ellipsis, and on a phone it never did:
                                    an unnamed div in a flex row is as wide
                                    as its longest line, so there was
                                    nothing to cut and the name ran under
                                    the Files button instead. min-width on
                                    this div is what lets the ellipsis
                                    happen. */}
                                <div className="dz-room-head-text">
                                    <h2 className="dz-room-head-name" title={nameFor(open)}>
                                        {nameFor(open)}
                                        {open.archived && <span className="dz-room-tag">Archived</span>}
                                    </h2>
                                    <p
                                        className="dz-room-head-sub"
                                        // Cut to one line on a narrow
                                        // screen, so the whole of it is
                                        // still readable somewhere.
                                        title={`${headLine}${open.topic ? ` - ${open.topic}` : ""}`}
                                    >
                                        {headLine}
                                        {open.topic ? ` - ${open.topic}` : ""}
                                    </p>
                                </div>
                            </div>

                            <div className="dz-room-head-tools">
                                {/* The frozen header carries one control and
                                    a menu. Everything else that used to sit
                                    here - star, mute, archive, leave, hide
                                    previews - is in the menu: a row of icons
                                    whose meaning has to be hovered for is not
                                    a header, it is a puzzle. */}
                                {/* The Files screen, already narrowed to
                                    this chat. The filter is in the address,
                                    so back comes straight back here. */}
                                <button
                                    type="button"
                                    className="dz-button dz-button--outline"
                                    onClick={() => navigate(`/files?chat=${open.conversation_id}`)}
                                    title={`Everything shared in ${nameFor(open)}`}
                                >
                                    Files
                                </button>

                                {!open.is_member && (
                                    <button type="button" className="dz-button dz-button--primary" onClick={join}>
                                        Join
                                    </button>
                                )}

                                <div className="dz-menu-holder">
                                    <button
                                        type="button"
                                        className="dz-icon-button"
                                        onClick={() => setShowMenu((was) => !was)}
                                        aria-expanded={showMenu}
                                        title="More"
                                    >
                                        <FiMoreVertical aria-hidden="true" />
                                        <span className="dz-visually-hidden">More</span>
                                    </button>

                                    {/* THE ROOM MENU, THE WAY EVERY CHAT
                                        APP DRAWS ONE: an icon, two or
                                        three words, nothing else. The
                                        explanations under each item said
                                        out loud what the word already
                                        said, and six of them turned a
                                        menu into a page to read.

                                        ONLY WHAT THIS PERSON MAY DO is
                                        drawn. A DM has nobody to add and
                                        no group to look at, so neither
                                        item is there. */}
                                    {showMenu && (
                                        <div className="dz-menu dz-menu--compact" role="menu">
                                            {open.kind !== "dm" && open.can.addMembers && (
                                                <button type="button" role="menuitem"
                                                    onClick={() => { setShowMenu(false); setShowPeople("add"); }}>
                                                    <FiUserPlus aria-hidden="true" />
                                                    Add member
                                                </button>
                                            )}

                                            {/* INVITE PEOPLE, sir's F1 page 12.
                                                A client lead only, on their
                                                own team chat. Nobody else
                                                ever sees this item. */}
                                            {open.is_team_chat && mayInvite[openTeamId] && (
                                                <button type="button" role="menuitem"
                                                    onClick={() => { setShowMenu(false); setInviteTeam(openTeamId); }}>
                                                    <FiUserPlus aria-hidden="true" />
                                                    Invite people
                                                </button>
                                            )}

                                            {open.kind !== "dm" && (
                                                <button type="button" role="menuitem"
                                                    onClick={() => { setShowMenu(false); setShowPeople(true); }}>
                                                    <FiUsers aria-hidden="true" />
                                                    {open.is_team_chat
                                                        ? "Team chat info"
                                                        : open.kind === "channel" ? "Channel info" : "Group info"}
                                                </button>
                                            )}

                                            {open.is_member && (
                                                <>
                                                    <button type="button" role="menuitem"
                                                        onClick={() => { setShowMenu(false); setPref({ mute_minutes: open.muted_until ? 0 : 480 }); }}>
                                                        {open.muted_until
                                                            ? <FiBell aria-hidden="true" />
                                                            : <FiBellOff aria-hidden="true" />}
                                                        {open.muted_until ? "Unmute" : "Mute"}
                                                    </button>

                                                    <button type="button" role="menuitem"
                                                        onClick={() => { setShowMenu(false); setPref({ is_starred: !open.is_starred }); }}>
                                                        <FiStar aria-hidden="true" />
                                                        {open.is_starred ? "Unstar" : "Star"}
                                                    </button>
                                                </>
                                            )}

                                            {open.can.archive && (
                                                <button type="button" role="menuitem"
                                                    onClick={() => { setShowMenu(false); archive(); }}>
                                                    <FiArchive aria-hidden="true" />
                                                    {open.archived ? "Unarchive" : "Archive"}
                                                </button>
                                            )}

                                            {/* Per browser, not per room, and
                                                the one item here that is about
                                                somebody looking over your
                                                shoulder rather than about this
                                                chat. It stays. */}
                                            <button type="button" role="menuitem" onClick={togglePreviews}>
                                                <FiEye aria-hidden="true" />
                                                {previewsHidden ? "Show previews" : "Hide previews"}
                                            </button>

                                            {open.can.leave && (
                                                <button type="button" role="menuitem" className="is-danger"
                                                    onClick={() => { setShowMenu(false); leave(); }}>
                                                    <FiLogOut aria-hidden="true" />
                                                    Leave
                                                </button>
                                            )}
                                        </div>
                                    )}
                                </div>
                            </div>
                        </header>

                        {/* THE PINNED STRIP, F1's chat header plus sir's
                            answer of 25 December. One line when there is
                            one pin, a count that opens the list when there
                            are more, and nothing at all when there are
                            none: an empty strip under every chat would be
                            furniture. */}
                        {pins.length > 0 && (
                            <div className="dz-pins">
                                <button
                                    type="button"
                                    className="dz-pins-head"
                                    onClick={() => setPinsOpen((was) => !was)}
                                    aria-expanded={pinsOpen}
                                    title={pinsOpen ? "Hide the pinned messages" : "Show the pinned messages"}
                                >
                                    <FiMapPin aria-hidden="true" />
                                    <span className="dz-pins-count">
                                        {pins.length === 1
                                            ? "1 pinned message"
                                            : `${pins.length} pinned messages`}
                                    </span>
                                    {!pinsOpen && (
                                        <span className="dz-pins-peek">{pins[0].body_text}</span>
                                    )}
                                </button>

                                {pinsOpen && (
                                    <ul className="dz-pins-list">
                                        {pins.map((one) => (
                                            <li key={one.message_id}>
                                                <button
                                                    type="button"
                                                    className="dz-pins-item"
                                                    onClick={() => {
                                                        setParams((was) => {
                                                            const next = new URLSearchParams(was);
                                                            next.set("m", String(one.message_id));
                                                            return next;
                                                        });
                                                        setPinsOpen(false);
                                                    }}
                                                >
                                                    <span className="dz-pins-text">{one.body_text}</span>
                                                    <span className="dz-pins-who">
                                                        pinned by {one.pinned_by_name}
                                                    </span>
                                                </button>
                                            </li>
                                        ))}
                                    </ul>
                                )}
                            </div>
                        )}

                        <MessageList
                            messages={messages}
                            people={peopleOfOpen}
                            viewerKey={viewerKey}
                            canPost={Boolean(open.can.post)}
                            isDm={open.kind === "dm"}
                            highlightId={foundId}
                            lastReadId={open.last_read_message_id}
                            onReply={(m) => loadThread(m)}
                            onEdit={(m) => setEditing(m)}
                            onDelete={canDelete}
                            onReact={react}
                            onPin={pin}
                            onSave={save}
                            played={played}
                            onPlayed={(id, mark) => setPlayed((was) => ({ ...was, [id]: mark }))}
                            onLoadOlder={loadOlder}
                            hasOlder={Boolean(older)}
                            loading={loadingRoom}
                        />

                        {/* The typing line sits between the messages and the
                            box, where F1 puts it, so it does not move the
                            conversation when it appears and disappears. */}
                        <div className="dz-typing" aria-live="polite">
                            {typingLine}
                        </div>

                        <Composer
                            conversation={open}
                            editing={thread ? null : editing}
                            sending={sending}
                            onSend={(body, files) => send(body, false, files)}
                            onSaveEdit={saveEdit}
                            onCancelEdit={() => setEditing(null)}
                            onEditLast={editLast}
                            onTyping={sayTyping}
                            placeholder="Write a message"
                            uploads={uploads.filter((u) => u.where === "main")}
                            onAttach={(picked) => attach(picked, "main")}
                            onDropUpload={dropUpload}
                            allowedTypes={allowedTypes}
                            onAssignTask={assignAsTask}
                            onVoiceNotice={setNotice}
                        />
                    </>
                )}
            </section>

            {thread && open && (
                <section className="dz-thread" aria-label="Thread">
                    <header className="dz-thread-head">
                        <h2>Thread</h2>
                        <button
                            type="button"
                            className="dz-button dz-button--outline dz-button--small"
                            onClick={() => setThread(null)}
                        >
                            Close
                        </button>
                    </header>

                    {/* THE MESSAGE THE THREAD IS ABOUT IS A QUOTE, NOT THE
                        FIRST REPLY. Drawn as its own block at the top, the
                        way the frozen panel draws it, so that scrolling
                        through the replies never loses sight of what is
                        being replied to, and so nobody mistakes the opening
                        message for somebody's answer. */}
                    <article className="dz-thread-parent">
                        <div className="dz-thread-parent-head">
                            <span className="dz-message-who">
                                {peopleOfOpen.get(thread.parent.sender.key)
                                    ? peopleOfOpen.get(thread.parent.sender.key).name
                                    : (thread.parent.sender.key === viewerKey ? "You" : "Former member")}
                            </span>
                            <span className="dz-message-dash" aria-hidden="true">-</span>
                            <time dateTime={thread.parent.created_time}>
                                {clock(thread.parent.created_time)}
                            </time>
                        </div>

                        {thread.parent.deleted ? (
                            <p className="dz-message-gone">This message was deleted.</p>
                        ) : (
                            <div
                                className="dz-prose"
                                // Written by the server's renderer and by
                                // nothing else. See MessageList.js.
                                dangerouslySetInnerHTML={{ __html: thread.parent.body_html || "" }}
                            />
                        )}

                        <p className="dz-thread-parent-count">
                            {thread.replies.length === 0
                                ? "No replies yet"
                                : `${thread.replies.length} ${thread.replies.length === 1 ? "reply" : "replies"}`}
                        </p>
                    </article>

                    <MessageList
                        messages={thread.replies}
                        people={peopleOfOpen}
                        viewerKey={viewerKey}
                        canPost={Boolean(open.can.post)}
                        isDm={open.kind === "dm"}
                        lastReadId={null}
                        onReply={() => {}}
                        onEdit={(m) => setEditing(m)}
                        onDelete={canDelete}
                        onReact={react}
                        played={played}
                        onPlayed={(id, mark) => setPlayed((was) => ({ ...was, [id]: mark }))}
                        onLoadOlder={() => {}}
                        hasOlder={false}
                        loading={false}
                        isThread
                    />

                    <Composer
                        conversation={open}
                        editing={editing}
                        sending={sending}
                        onSend={(body, files) => send(body, true, files)}
                        onSaveEdit={saveEdit}
                        onCancelEdit={() => setEditing(null)}
                        placeholder="Reply in thread"
                        compact
                        uploads={uploads.filter((u) => u.where === "thread")}
                        onAttach={(picked) => attach(picked, "thread")}
                        onDropUpload={dropUpload}
                        allowedTypes={allowedTypes}
                    />
                </section>
            )}

            {starting && (
                <NewConversation
                    workspaces={workspaces}
                    viewer={viewer}
                    presence={presence}
                    onClose={() => setStarting(false)}
                    onCreated={(created) => {
                        setStarting(false);
                        loadList();
                        navigate(`/chats/${created.conversation_id}`);
                    }}
                />
            )}

            {inviteTeam ? (
                <InvitePeople teamId={inviteTeam} onClose={() => setInviteTeam(null)} />
            ) : null}

            {showPeople && open && (
                <GroupPeople
                    open={open}
                    viewerKey={viewerKey}
                    /* "Add member" opens the same panel with the picker
                       already out, so that item is one press rather than
                       two. "Group info" opens it closed. */
                    startAdding={showPeople === "add"}
                    onClose={() => setShowPeople(false)}
                    onChanged={() => {
                        // The room is read again rather than patched here.
                        // A member change writes a line into the chat as
                        // well, and the list in the sidebar is named by who
                        // is in it, so three things move and the server is
                        // the one that knows what they became.
                        loadRoom(open.conversation_id);
                        loadList();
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
