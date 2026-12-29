// ============================================================================
//  SEND LATER: the strip above the composer, and the picker that fills it.
//
//  WHAT A HELD MESSAGE IS. Words written now and posted at a time their
//  sender picked. It is NOT a message yet: it is not in the conversation, it
//  is in nobody's unread count, and the person it is addressed to does not
//  know it exists. Only its sender sees it, which is why it is drawn here,
//  above the box, in the one strip of the screen that is already theirs.
//  See handover 029.
//
//  NO DEFAULT TIME. Sir asked for the picker to start empty, and he is
//  right: a default is a time somebody did not choose, and "Send later"
//  with tomorrow 9am already in it is how a message arrives at 9am that was
//  meant for Friday.
//
//  "THAT'S 7:30 PM FOR DANA" is the whole point of the hint. The sender
//  picks a time on their own clock; the person receiving it is somewhere
//  else, and 7:30 PM in Chennai is the middle of the night in Chicago. The
//  zone is the device zone that person's own dChat last connected from.
//
//  NO HINT WHEN DCHAT HAS NEVER HEARD FROM THEM. Not a guess, not India,
//  not the sender's own zone: nothing at all. A wrong hint about when
//  somebody will be disturbed is worse than no hint, because a sender reads
//  it and believes it. utils/when.js hintFor returns "" and this draws it.
//
//  EDIT AND CANCEL, BECAUSE A PERSON MADE IT. CLAUDE.md: anything a person
//  can create they can edit, remove or cancel. A held message they could
//  not take back would be a message put into their own mouth by their own
//  earlier self.
//
//  A FAILED ONE STAYS UNTIL IT IS READ. Its time came and it could not go -
//  almost always because the two no longer share a workspace - and its
//  sender is the only person who can be told. A message that silently never
//  arrived is the worst thing this feature can do, so the failure sits on
//  the screen with its reason until the sender clears it.
// ============================================================================

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { FiClock, FiEdit2, FiTrash2, FiX, FiAlertTriangle } from "react-icons/fi";

import { api } from "../api";
import { whenWithZone, deviceZone, hintFor } from "../utils/when";
import DateField, { deviceDay } from "../utils/DateField";
import { getSocket } from "../realtime";

// Two digits, for the date and time inputs.
const pad = (n) => String(n).padStart(2, "0");

// What the browser reads back from a date box and a time box, as one moment
// on this device's clock. Returns null when either is empty or nonsense,
// and the button stays greyed with a reason.
function momentOf(date, time) {
    if (!date || !time) return null;
    const ms = new Date(`${date}T${time}`).getTime();
    return Number.isFinite(ms) ? ms : null;
}

// A minute, which is what the server asks for too: under that, Send later is
// Send now with extra steps, and the sweeper runs every half minute so a
// message held for ten seconds would arrive at a time nobody chose.
const LEAD_MS = 60 * 1000;

export default function SendLater({ conversation, picking, onClosePicker, getText, onHeld }) {
    const [held, setHeld] = useState([]);
    const [them, setThem] = useState(null);
    const [trouble, setTrouble] = useState("");
    const [busy, setBusy] = useState(false);
    const [editing, setEditing] = useState(null);

    const [date, setDate] = useState("");
    const [time, setTime] = useState("");
    const [words, setWords] = useState("");

    const isDm = Boolean(conversation && conversation.kind === "dm");
    const id = conversation && conversation.conversation_id;

    const load = useCallback(async () => {
        if (!isDm || !id) { setHeld([]); setThem(null); return; }
        try {
            const data = await api.get(`/api/v1/scheduled?conversation_id=${id}`);
            setHeld(Array.isArray(data.held) ? data.held : []);
            setThem(data.them || null);
        } catch (e) {
            // A DM whose held messages cannot be read still works as a DM.
            // The strip simply does not draw.
            setHeld([]);
        }
    }, [id, isDm]);

    useEffect(() => { load(); }, [load]);

    // THE MOMENT IT GOES, THE STRIP KNOWS. The server tells the sender and
    // nobody else when a held message is posted or fails, because nobody
    // else knows it exists. Without this the strip went on offering Edit
    // and Cancel on a message that had already arrived in the room, until
    // the page was reloaded.
    useEffect(() => {
        const socket = typeof getSocket === "function" ? getSocket() : null;
        if (!socket || !isDm || !id) return undefined;

        const gone = (payload) => {
            if (!payload || Number(payload.conversation_id) !== Number(id)) return;
            // Taken off the strip at once, and the list read again so that
            // a failure arrives with its reason on it.
            setHeld((was) => was.filter(
                (one) => Number(one.scheduled_message_id) !== Number(payload.scheduled_message_id)
            ));
            load();
        };

        socket.on("scheduled:sent", gone);
        socket.on("scheduled:failed", gone);
        return () => {
            socket.off("scheduled:sent", gone);
            socket.off("scheduled:failed", gone);
        };
    }, [id, isDm, load]);

    // Opening the picker empties it, every time. See the note at the top:
    // no default, and no leftovers from the last time either.
    useEffect(() => {
        if (!picking) return;
        setDate("");
        setTime("");
        setWords("");
        setEditing(null);
        setTrouble("");
    }, [picking]);

    const at = useMemo(() => momentOf(date, time), [date, time]);
    const zone = deviceZone();

    // "That's 7:30 PM for Dana", or nothing at all.
    const hint = at && them && them.zone ? hintFor(at, them.zone, them.name) : "";

    // The one sentence a greyed Schedule button carries.
    const missing = useMemo(() => {
        const text = editing ? words.trim() : String(getText ? getText() : "").trim();
        if (!text) return "Type the message first";
        if (!date) return "Pick a date";
        if (!time) return "Pick a time";
        if (at === null) return "That is not a date and time";
        // A DAY THAT HAS GONE, AND A TIME TODAY THAT HAS GONE, are two
        // different mistakes and they read better as two sentences. The
        // calendar will not offer a past day, but a date can still be
        // typed, so it is checked here as well as refused there.
        if (date < deviceDay()) return "That day has already gone. Pick today or later";
        if (at <= Date.now()) return "That time has already gone today. Pick a later time";
        if (at < Date.now() + LEAD_MS) return "Pick a time at least a minute from now";
        return "";
    }, [editing, words, getText, date, time, at]);

    async function hold() {
        if (missing || busy) return;
        setBusy(true);
        setTrouble("");
        try {
            const body = editing ? words.trim() : String(getText()).trim();
            if (editing) {
                await api.patch(`/api/v1/scheduled/${editing}`, {
                    body, send_at_ms: at, send_zone: zone,
                });
            } else {
                await api.post("/api/v1/scheduled", {
                    conversation_id: id, body, send_at_ms: at, send_zone: zone,
                });
                // The words leave the box, exactly as they do when a message
                // is sent: they are somewhere now, and leaving them behind
                // is how the same thing gets sent twice.
                if (onHeld) onHeld();
            }
            await load();
            setEditing(null);
            if (onClosePicker) onClosePicker();
        } catch (e) {
            setTrouble(e.message || "Could not hold that message.");
        } finally {
            setBusy(false);
        }
    }

    async function drop(one) {
        setBusy(true);
        setTrouble("");
        try {
            if (one.state === "failed") {
                await api.del(`/api/v1/scheduled/${one.scheduled_message_id}/failed`);
            } else {
                await api.del(`/api/v1/scheduled/${one.scheduled_message_id}`);
            }
            await load();
        } catch (e) {
            setTrouble(e.message || "Could not cancel that.");
        } finally {
            setBusy(false);
        }
    }

    function startEdit(one) {
        const when = new Date(one.send_at_ms);
        setEditing(one.scheduled_message_id);
        setWords(one.body);
        setDate(`${when.getFullYear()}-${pad(when.getMonth() + 1)}-${pad(when.getDate())}`);
        setTime(`${pad(when.getHours())}:${pad(when.getMinutes())}`);
        setTrouble("");
    }

    if (!isDm) return null;
    if (!picking && !editing && held.length === 0) return null;

    return (
        <div className="dz-later">
            {trouble && <p className="dz-later-trouble" role="alert">{trouble}</p>}

            {held.length > 0 && (
                <ul className="dz-later-list">
                    {held.map((one) => (
                        <li
                            key={one.scheduled_message_id}
                            className={`dz-later-one${one.state === "failed" ? " is-failed" : ""}`}
                        >
                            <span className="dz-later-when">
                                {one.state === "failed"
                                    ? <FiAlertTriangle aria-hidden="true" />
                                    : <FiClock aria-hidden="true" />}
                                {/* THE TIME AND THE ZONE TAG, as sir asked.
                                    Read on the clock of whoever is looking,
                                    with the zone named, so a sender who
                                    travels is never shown a time that has
                                    quietly moved. */}
                                {whenWithZone(one.send_at_ms)}
                            </span>
                            <span className="dz-later-words">{one.body}</span>
                            {one.state === "failed" ? (
                                <span className="dz-later-why">{one.failed_reason}</span>
                            ) : null}
                            <span className="dz-later-tools">
                                {one.state !== "failed" && (
                                    <button
                                        type="button"
                                        className="dz-tkt-link"
                                        onClick={() => startEdit(one)}
                                        disabled={busy}
                                        title="Change the words or the time"
                                    >
                                        <FiEdit2 aria-hidden="true" /> Edit
                                    </button>
                                )}
                                <button
                                    type="button"
                                    className="dz-tkt-link"
                                    onClick={() => drop(one)}
                                    disabled={busy}
                                    title={one.state === "failed"
                                        ? "Clear this off the screen"
                                        : "Do not send this after all"}
                                >
                                    <FiTrash2 aria-hidden="true" />
                                    {one.state === "failed" ? " Clear" : " Cancel"}
                                </button>
                            </span>
                        </li>
                    ))}
                </ul>
            )}

            {(picking || editing) && (
                <div className="dz-later-form">
                    <div className="dz-later-head">
                        <strong>{editing ? "Change when it goes" : "Send this later"}</strong>
                        <button
                            type="button"
                            className="dz-icon-button dz-icon-button--sm"
                            onClick={() => { setEditing(null); if (onClosePicker) onClosePicker(); }}
                            title="Close"
                            aria-label="Close"
                        >
                            <FiX aria-hidden="true" />
                        </button>
                    </div>

                    {editing && (
                        <textarea
                            className="dz-later-words-box"
                            value={words}
                            rows={2}
                            onChange={(e) => setWords(e.target.value)}
                            aria-label="The message"
                        />
                    )}

                    {/* BOTH BOXES OPEN WHEN THE BOX IS CLICKED, not only
                        when the little icon at the end is hit, and the
                        calendar cannot offer a day that has already gone.
                        See utils/DateField.js. */}
                    <div className="dz-later-fields">
                        <DateField
                            label="Date"
                            value={date}
                            onChange={setDate}
                            min={deviceDay()}
                            ariaLabel="Date to send it"
                            fieldClassName="dz-tkt-field"
                            labelClassName=""
                            inputClassName=""
                        />
                        <DateField
                            type="time"
                            label="Time"
                            value={time}
                            onChange={setTime}
                            ariaLabel="Time to send it"
                            fieldClassName="dz-tkt-field"
                            labelClassName=""
                            inputClassName=""
                        />
                    </div>

                    <p className="dz-later-note">
                        {at === null
                            ? `You are picking a time in ${zone}.`
                            : `${whenWithZone(at)} on your clock.`}
                        {hint ? ` ${hint}.` : ""}
                    </p>

                    <div className="dz-later-foot">
                        <button
                            type="button"
                            className="dz-button dz-button--quiet"
                            onClick={() => { setEditing(null); if (onClosePicker) onClosePicker(); }}
                        >
                            Cancel
                        </button>
                        <button
                            type="button"
                            className="dz-button dz-button--primary"
                            onClick={hold}
                            disabled={Boolean(missing) || busy}
                            title={missing || undefined}
                        >
                            {busy
                                ? "Holding it."
                                : (missing || (editing ? "Save" : "Schedule it"))}
                        </button>
                    </div>
                </div>
            )}
        </div>
    );
}
