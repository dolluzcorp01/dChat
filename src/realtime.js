// The browser's end of the socket.
//
// One connection for the whole app, opened when somebody is signed in and
// closed when they are not. Later screens subscribe to it; nothing here
// knows anything about messages yet.
//
// THE PART THAT MATTERS TODAY is session:ended. The server cuts a connection
// within a minute of an administrator revoking, deactivating or blocking an
// account, and it says so on the way out. Without this, the tab would sit
// there looking signed in, quietly receiving nothing, until the person
// clicked something. With it, the app returns to the sign-in screen by
// itself and says why.
//
// Reconnection is left ON, deliberately. A laptop closing its lid should not
// mean signing in again. Somebody who has genuinely been cut off cannot get
// back in by reconnecting: the handshake runs the same check, so the
// reconnection attempt is refused and the connect_error below is what the
// person sees.

import { io } from "socket.io-client";
import { API_BASE } from "./api";

let socket = null;

// The browser's real IANA zone, or nothing. Never an offset: an offset
// cannot be told apart from another zone that happens to agree today,
// and it says nothing about daylight saving.
function deviceZoneName() {
    try {
        return Intl.DateTimeFormat().resolvedOptions().timeZone || "";
    } catch (e) {
        return "";
    }
}

export function connectRealtime({
    onEnded, onTeams, onSettings, onTeamChanged, onApps,
} = {}) {
    if (socket) return socket;

    socket = io(API_BASE, {
        // The session cookie is httpOnly, so the browser has to be told to
        // send it. Without this the handshake arrives with no cookie at all
        // and is refused as "not signed in".
        withCredentials: true,
        // THE ZONE THIS DEVICE IS SET TO, reported on every connect and
        // on every reconnect. Nobody chooses it and nobody is shown it.
        // Its only use is the scheduling hint under a time picker, so
        // somebody setting an ETA for another person can see what hour it
        // lands on for them. A person's own screen never reads this: it
        // follows their own device directly.
        //
        // The same person on a laptop in Chennai and a phone in Dubai
        // reports two zones and the last one in wins, which is correct:
        // it is where they are now.
        auth: { zone: deviceZoneName() },
        transports: ["polling", "websocket"],
        reconnectionDelay: 1000,
        reconnectionDelayMax: 10000,
    });

    // Cut off by the server. Told, not just dropped.
    socket.on("session:ended", (payload) => {
        const message = (payload && payload.message) || "";
        // Stop trying to come back. The reason is not going to change by
        // asking again, and a reconnect loop against a refused handshake is
        // noise in the log for no benefit.
        socket.io.opts.reconnection = false;
        if (onEnded) onEnded(message);
    });

    // Team membership changed under an open connection.
    socket.on("session:teams", (payload) => {
        if (onTeams) onTeams((payload && payload.teams) || []);
    });

    // A setting changed that decides what this person may see. Today that
    // is the Mailbox address, set in dAdmin, which is a different app and
    // cannot reach this socket itself.
    //
    // THE EVENT CARRIES NO ANSWER, only the news that there is a new one.
    // The browser asks the server who it is again and redraws from that,
    // so what a person may see is still decided in exactly one place. A
    // payload saying "the mailbox is now X" would be a second place, and
    // the day the two disagreed the browser would win, which is the wrong
    // way round.
    socket.on("session:settings", (payload) => {
        if (onSettings) onSettings((payload && payload.what) || "");
    });

    // A TEAM CHANGED IN dAdmin: renamed, archived, reopened, deleted, or
    // the Include leadership switch moved. Sent to the team's own room,
    // so only people in that team hear it.
    //
    // Like the two above, it carries no answer. The word in it says what
    // sort of change it was and nothing more; the browser asks the server
    // what it may see now and redraws from that.
    socket.on("team:changed", (payload) => {
        if (onTeamChanged) onTeamChanged(payload || {});
    });

    // WHICH APPS THIS PERSON MAY OPEN HAS MOVED. Access Center is a dAdmin
    // page that never calls dChat, so there is no save here to hang this
    // on: the sweep notices it and says so. Same rule as the rest, no
    // answer in the payload, the browser asks who it is again.
    socket.on("session:apps", () => {
        if (onApps) onApps();
    });

    // SOMETHING AN ADMIN CONTROLS HAS MOVED: the invite list, a blocked
    // address, who escalations may be sent to, a setting. Sent to every
    // connection, because none of those belongs to one team or one person.
    //
    // IT IS ONE WORD AND NOTHING ELSE, so a browser with no admin screen
    // open does nothing with it. Screens subscribe with onSetupChanged
    // below rather than through the session, because each of them re-reads
    // its own list and the session has none of them.

    // The handshake itself was refused. Same situation as above, reached a
    // different way: a tab that was asleep when the account was switched off
    // wakes up and is turned away at the door.
    socket.on("connect_error", (err) => {
        const message = err && err.message ? err.message : "";
        // "websocket error", "xhr poll error" and friends are transport
        // problems, not access problems, and must not sign anybody out.
        // Anything the gate said comes through as a plain sentence.
        if (/session|access|administrator|signed in/i.test(message)) {
            socket.io.opts.reconnection = false;
            if (onEnded) onEnded(message);
        }
    });

    return socket;
}

// SCREENS THAT LISTEN FOR AN ADMIN CHANGE, in one place.
//
// A screen calls this in an effect and calls the returned function when it
// unmounts. It is a thin wrapper over the socket rather than anything
// clever: the point of having it is that the event name and the shape of
// the payload are written once, so four screens cannot drift apart on what
// "invites" means.
//
// `want` is the word to listen for, or nothing for all of them. The handler
// is called with no arguments on purpose: there is nothing in the payload
// worth passing on, and a screen that received one might be tempted to draw
// from it.
export function onSetupChanged(want, handler) {
    if (!socket || typeof handler !== "function") return () => {};

    const listener = (payload) => {
        const what = (payload && payload.what) || "";
        if (want && what !== want) return;
        handler();
    };

    socket.on("setup:changed", listener);
    return () => {
        if (socket) socket.off("setup:changed", listener);
    };
}

// The one open connection, for a screen that wants to listen to it.
//
// Returns null rather than opening one. The session provider owns the
// connection's life, and a screen that could open it would open a second one
// on a page that rendered before sign-in finished.
export function getSocket() {
    return socket;
}

export function disconnectRealtime() {
    if (!socket) return;
    socket.removeAllListeners();
    socket.disconnect();
    socket = null;
}
