// ============================================================================
//  HOW A ROUTE TELLS EVERYBODY ELSE SOMETHING HAPPENED.
//
//  The gateway is attached in server.js, after the HTTP server is listening.
//  Routes are required before that, so a route cannot hold a reference to it
//  and must not reach for a global. This is the one small box in between:
//  server.js puts the attached gateway in, routes take it out when they have
//  something to announce.
//
//  SILENT WHEN NOTHING IS ATTACHED, DELIBERATELY. In a test there is no
//  socket server, and a route that threw because of that would be a route
//  that could only be tested with a websocket running. An emit that goes
//  nowhere is the correct behaviour for a server with no listeners.
//
//  EVERY EMIT GOES TO A ROOM, NEVER TO A SOCKET ID. The rooms are built by
//  the gateway from a team list it read itself, so addressing a room is the
//  only way to send something that cannot reach a connection whose right to
//  receive it was never established. The helpers below are the only way out
//  of this file, and neither of them takes a socket.
// ============================================================================

let attached = null;

function set(instance) {
    attached = instance || null;
}

// Everybody connected for this team, which is the fanout the gateway's own
// rooms are built for. Used for anything team-wide: a new public channel,
// an escalation.
function toTeam(teamId, event, payload) {
    if (!attached) return false;
    attached.io.to(attached.teamRoom(Number(teamId))).emit(event, payload);
    return true;
}

// A named list of people, by member key. Used for anything that belongs to
// one conversation: its own members and nobody else, whatever team room they
// happen to share.
//
// It takes keys rather than a conversation id on purpose. Working out who is
// in a conversation is a scoped database read, and this file does not read
// the database: the caller has already asked utils/conversations and is
// passing the answer, so there is no second, unchecked route to that list.
function toMembers(memberKeys, event, payload) {
    if (!attached) return false;
    if (!Array.isArray(memberKeys) || memberKeys.length === 0) return false;

    for (const key of memberKeys) {
        // 'e:DOL101' and 'c:12' are exactly what personRoom builds from an
        // actor, so the two agree without either knowing about the other.
        attached.io.to(`user:${key}`).emit(event, payload);
    }
    return true;
}

// EVERYBODY CONNECTED, AND ONLY FOR NEWS THAT CARRIES NO ANSWER.
//
// The two helpers above address a room that was built from a checked
// right to be in it. This one does not, so it is allowed exactly one
// kind of payload: a word saying that something an admin controls has
// moved, with no detail of what it moved to. Every browser then asks the
// server, and the server gives each of them their own scoped answer.
//
// WHY THAT IS SAFE AND A FANOUT WITH DETAIL IN IT WOULD NOT BE. "The
// invite list changed" tells a client nothing they could not have
// guessed; the list itself would tell them a great deal. The screens
// that listen are the admin screens, and a browser with no such screen
// open does nothing with it at all.
//
// It is the same shape session:settings has always had, which is why
// that one now comes through here rather than reaching for io itself.
function toEveryone(event, payload) {
    if (!attached) return false;
    attached.io.emit(event, payload);
    return true;
}

// Every connection one person has, told why and then closed. Used by the
// sign-out, which must not leave a socket listening in another tab after
// the token behind it has been cut. The sweep would catch it inside a
// minute anyway; this is the same thing without the wait.
//
// It takes a member key, like toMembers, so the room it reaches is the one
// the gateway built from that person's own actor and nothing else.
// With a session name in `only`, it reaches the connections of THAT
// session and leaves the person's other browsers alone. That is what the
// quiet Sign out needs: one browser out, the desk upstairs untouched.
// Without one, every connection that person has.
function endFor(memberKey, message, only = null) {
    if (!attached) return false;
    if (typeof memberKey !== "string" || !memberKey) return false;

    const room = `user:${memberKey}`;

    if (!only || !only.sid) {
        attached.io.to(room).emit("session:ended", { message });
        // After the telling, not before: a socket disconnected first would
        // never receive the sentence that explains it.
        attached.io.in(room).disconnectSockets(true);
        return true;
    }

    // One session. The name is on the socket because the handshake read it
    // off the same token the browser is using, so this cannot reach a
    // connection whose right to be closed has not been established.
    //
    // Asynchronous, and deliberately not waited for: the sweep is the
    // guarantee and this is the hurry. A socket missed here is gone within
    // the minute anyway.
    attached.io.in(room).fetchSockets().then((sockets) => {
        for (const socket of sockets) {
            const principal = socket.data && socket.data.principal;
            if (!principal || principal.sid !== only.sid) continue;
            socket.emit("session:ended", { message });
            socket.disconnect(true);
        }
    }).catch(() => {});

    return true;
}

module.exports = {
    set, toTeam, toMembers, toEveryone, endFor, isAttached: () => Boolean(attached),
};
