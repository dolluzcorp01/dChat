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

module.exports = { set, toTeam, toMembers, isAttached: () => Boolean(attached) };
