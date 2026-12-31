// ============================================================================
//  PEOPLE, AND MY PROFILE. F1 page 6, drawn the way sir's screen draws it.
//
//  Two columns. On the left, one list per workspace, headed "Your <client>
//  team", each row a face with a dot, the person's side, their status
//  message and the time it is where they are. On the right, the person's own
//  card: Status, Status message, Time zone (shown to your team),
//  Notifications, Change password, Sign out of all devices, Sign out.
//
//  TWO WAYS OUT, AND THEY ARE NOT THE SAME SIZE. Sign out ends this
//  browser and leaves the phone in your pocket signed in. Sign out of all
//  devices ends everything, asks first, and is the one for a laptop you
//  have handed back.
//
//  NOTHING ON THE LEFT IS A DECISION. Every row arrives from the server
//  already scoped to the workspaces this person is in, and a client is sent
//  a dot and nothing else. The screen cannot leak what it was never given.
//
//  THE TIME ZONE IS A REPORT, NOT A CHOOSER. It is whatever this person's
//  browser last told the server, rewritten on every connection, so there is
//  nothing here to pick. The screen says that out loud rather than offering
//  a dropdown that would silently lose whatever somebody set.
// ============================================================================

import React, { useCallback, useEffect, useRef, useState } from "react";
import {
    FiBell, FiCheck, FiClock, FiEdit3, FiKey, FiLogOut, FiMessageSquare, FiShield,
    FiSmartphone, FiTrash2, FiUsers,
} from "react-icons/fi";
import { api } from "../api";
import {
    addWord, forgetWords, isOn, myWords, removeWord, setOn,
} from "../chat/autocorrect/myWords";
import Avatar from "../chat/Avatar";
import { getSocket } from "../realtime";
import useRefetchOnFocus from "../utils/useRefetchOnFocus";
import { useSession } from "../session";
import { dzConfirm } from "../ui/Confirm";
import "./People.css";

const CHOICES = [
    { key: "auto", label: "Online" },
    { key: "away", label: "Away" },
    { key: "dnd", label: "Do not disturb - 1 hour" },
];

const SWITCHES = [
    { key: "notify_browser", label: "Browser notifications" },
    {
        key: "notify_unread_email",
        label: "Email me if a mention or DM is unread for 15 min",
    },
    { key: "notify_escalations", label: "Escalation updates" },
];

const MAX_SAID = 80;

function Row({ person }) {
    const bits = [person.side];
    const dot = { online: "Online", away: "Away", dnd: "Do not disturb" }[person.status];
    if (dot) bits.push(dot);
    if (person.their_time) bits.push(person.their_time);
    return (
        <li className="dz-person">
            <Avatar name={person.name} seed={person.member_key} status={person.status} size={36} />
            <span className="dz-person-text">
                <span className="dz-person-name">{person.name}</span>
                <span className="dz-person-sub">{bits.join(" - ")}</span>
                {person.status_message && (
                    <span className="dz-person-said">{person.status_message}</span>
                )}
            </span>
        </li>
    );
}

export default function People() {
    const { viewer, signOut } = useSession();

    // ── TYPO FIXING, AND IT LIVES IN THIS BROWSER ────────────────────────
    // Both of these are read from and written to local storage and never
    // reach the server: see src/chat/autocorrect/myWords.js for why. The
    // switch starts off for everybody, and the word list is wiped when
    // this person signs out of this browser.
    const whoKey = (viewer && viewer.member_key) || "";
    const [fixTypos, setFixTypos] = useState(() => isOn(whoKey));
    const [words, setWords] = useState(() => myWords(whoKey));
    const [newWord, setNewWord] = useState("");
    // A phone does its own correcting and dChat stays out of its way, so
    // the switch would be a promise the screen cannot keep.
    const onTouch = typeof window !== "undefined" && window.matchMedia
        ? window.matchMedia("(pointer: coarse)").matches
        : false;

    useEffect(() => {
        setFixTypos(isOn(whoKey));
        setWords(myWords(whoKey));
    }, [whoKey]);

    // The message box is on another screen and in another part of the
    // tree, so it is told rather than asked.
    const tellTheBox = () => window.dispatchEvent(new Event("dchat:autocorrect"));

    function toggleFixTypos(on) {
        setOn(whoKey, on);
        setFixTypos(on);
        tellTheBox();
    }

    function addMyWord() {
        const one = newWord.trim();
        if (!one) return;
        setWords(addWord(whoKey, one));
        setNewWord("");
        tellTheBox();
    }

    function dropMyWord(word) {
        setWords(removeWord(whoKey, word));
        tellTheBox();
    }

    async function forgetMyWords() {
        const yes = await dzConfirm({
            title: "Forget every word you have added?",
            message: "dChat will go back to fixing them like any other word."
                + " The list is only in this browser, so this cannot be undone.",
            confirmLabel: "Forget my words",
            danger: true,
        });
        if (!yes) return;
        forgetWords(whoKey);
        setWords([]);
        tellTheBox();
    }

    // "Ask me for a code again." Ticking "trust this device" after a code
    // means the next sign-in skips the code step and sends no email, and
    // until now there was no way back from that inside dChat. Employees
    // only: a client is asked for a code every time and has nothing to
    // forget.
    const [forgetting, setForgetting] = useState(false);
    const [forgot, setForgot] = useState(false);

    // "Sign out of all devices." Sign out at the bottom of this card ends
    // THIS browser and nothing else, which is what people mean by it. This
    // is the other thing they sometimes mean: a phone left somewhere, a
    // laptop handed back, a password they have just changed. It ends every
    // session they have, including this one, so it asks first.
    const [endingAll, setEndingAll] = useState(false);

    async function forgetTrusted() {
        // THE BUTTON SAYS DEVICES AND THE BUTTON IS RIGHT. This clears every
        // browser you have ever trusted, not only the one you are reading
        // this on: that is what the route does. The question used to name a
        // single browser, in its words and on its button, which promised
        // something smaller than it did.
        const yes = await dzConfirm({
            title: "Ask for a code at the next sign-in, everywhere?",
            message: "A trusted browser signs you straight in without emailing a"
                + " code. This forgets all of them, on every device you have"
                + " trusted, so the next sign-in on any of them emails a code"
                + " again. You stay signed in now, and your other Dolluz apps"
                + " are not affected.",
            confirmLabel: "Forget trusted devices",
        });
        if (!yes) return;
        setForgetting(true);
        try {
            await api.post("/api/v1/login/me/forget-trusted");
            setForgot(true);
        } catch (e) {
            setProblem(e.message || "Could not do that just now.");
        } finally {
            setForgetting(false);
        }
    }
    async function signOutEverywhere() {
        const yes = await dzConfirm({
            title: "Sign out of dChat everywhere?",
            message: "Every browser and phone you are signed in to dChat on will be"
                + " signed out, including this one. Your other Dolluz apps are not"
                + " affected, and nothing you have sent is removed.",
            confirmLabel: "Sign out everywhere",
            danger: true,
        });
        if (!yes) return;

        setEndingAll(true);
        try {
            await api.post(
                viewer && viewer.kind === "client"
                    ? "/api/v1/client/logout-all"
                    : "/api/v1/login/logout-all"
            );
            // The server has already cleared this browser's cookies. signOut
            // puts the screen back to sign-in; its own call fails on a
            // session that has just ended, which it is written to ignore.
            await signOut();
        } catch (e) {
            setProblem(e.message || "Could not do that just now.");
            setEndingAll(false);
        }
    }

    const [teams, setTeams] = useState([]);
    const [me, setMe] = useState(null);
    const [loading, setLoading] = useState(true);
    const [problem, setProblem] = useState("");
    const [said, setSaid] = useState("");
    const [saving, setSaving] = useState(false);
    const [saved, setSaved] = useState(false);
    const typed = useRef(false);

    const load = useCallback(async () => {
        try {
            const answer = await api.get("/api/v1/people");
            setTeams(answer.teams || []);
            setMe(answer.me || null);
            if (!typed.current) setSaid((answer.me && answer.me.status_message) || "");
            setProblem("");
        } catch (e) {
            setProblem(e.message || "That did not load.");
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => { load(); }, [load]);

    // A dot that moves while this screen is open moves here too, and so does
    // somebody else's status message. The row is patched in place rather
    // than the whole list reloaded: a list that flickered every time anybody
    // opened a laptop would be unreadable.
    useEffect(() => {
        const socket = typeof getSocket === "function" ? getSocket() : null;
        if (!socket || typeof socket.on !== "function") return undefined;
        const onPresence = (detail) => {
            if (!detail || !detail.member_key) return;
            setTeams((was) => was.map((team) => ({
                ...team,
                people: team.people.map((p) => (
                    p.member_key === detail.member_key
                        ? {
                            ...p,
                            status: detail.status || p.status,
                            status_message: detail.status_message !== undefined
                                ? detail.status_message
                                : p.status_message,
                        }
                        : p
                )),
            })));
        };
        socket.on("presence:changed", onPresence);
        return () => { socket.off("presence:changed", onPresence); };
    }, []);

    // ── SOMEBODY JOINED OR LEFT A TEAM ───────────────────────────────────
    //
    //  A dot is patched in place above because it moves all day. An
    //  arrival or a departure is rare and changes the shape of the list,
    //  so the whole roster is re-read instead: the server decides who is
    //  on it, as it always does, and nothing here works out who to add.
    //
    //  THE EVENT IS THE TEAM'S OWN, so somebody is only ever told about a
    //  team they are in. A person who has just been removed is out of that
    //  room before it is sent and hears nothing about the team they left.
    useEffect(() => {
        const socket = typeof getSocket === "function" ? getSocket() : null;
        if (!socket || typeof socket.on !== "function") return undefined;
        const onTeamChanged = () => { load(); };
        socket.on("team:changed", onTeamChanged);
        return () => { socket.off("team:changed", onTeamChanged); };
    }, [load]);

    // And the backup: a tab that was asleep when somebody joined.
    useRefetchOnFocus(() => load());

    const save = useCallback(async (patch) => {
        setSaving(true);
        setProblem("");
        try {
            const answer = await api.patch("/api/v1/people/me", patch);
            setMe(answer.me || null);
            setSaved(true);
            window.setTimeout(() => setSaved(false), 1800);
        } catch (e) {
            setProblem(e.message || "That did not save.");
        } finally {
            setSaving(false);
        }
    }, []);

    if (loading) {
        return (
            <div className="dz-page dz-people">
                <p className="dz-people-empty">Loading the people on your teams...</p>
            </div>
        );
    }

    const nobody = !teams.some((t) => (t.people || []).length);
    const dirty = me ? said.trim() !== (me.status_message || "") : false;

    return (
        <div className="dz-page dz-people">
            <header className="dz-page-head">
                <h1 className="dz-page-title">People</h1>
                <p className="dz-page-summary">
                    The people on your teams, and your own status.
                </p>
            </header>

            {problem && <p className="dz-people-problem">{problem}</p>}

            <div className="dz-people-split">
                <section className="dz-people-teams">
                    {nobody && (
                        <p className="dz-people-empty">
                            Nobody else is on your teams yet.
                        </p>
                    )}
                    {teams.map((team) => (
                        <div className="dz-people-team" key={team.team_id}>
                            <h2 className="dz-people-heading">
                                <FiUsers aria-hidden="true" />
                                {team.heading}
                            </h2>
                            {(team.people || []).length === 0 ? (
                                <p className="dz-people-empty">
                                    You are the only person in this workspace so far.
                                </p>
                            ) : (
                                <ul className="dz-people-list">
                                    {team.people.map((p) => (
                                        <Row key={`${team.team_id}:${p.member_key}`} person={p} />
                                    ))}
                                </ul>
                            )}
                        </div>
                    ))}
                    {/* WHAT THIS LINE SAYS HAS TO BE WHAT THE ROWS SHOW.
                        It used to read "You see an online or away dot
                        only" to everybody, and the row beside it read
                        "Dolluz - Online - 6:17 PM GMT+5:30": the word in
                        writing and the person's own clock, neither of
                        them a dot. Found by testing on 31 December. The
                        rows are right and the sentence was wrong, so the
                        sentence changed.

                        WHAT A CLIENT IS ACTUALLY GIVEN, and the server
                        decides this, not the screen: the dot, the word
                        for it, whatever the person typed as their status,
                        and the time where they are. No address, no
                        employee id, no role, no last seen and no hours.
                        See People_server.js.

                        A Dolluz person sees more than that - the address
                        and the role - so they were being told something
                        untrue about their own screen as well. They get
                        their own sentence. */}
                    <p className="dz-people-foot">
                        {viewer.kind === "client" ? (
                            <>
                                You see whether somebody is online or away and the time
                                where they are, and nothing else about them. Your Dolluz
                                admin manages who is on your team.
                            </>
                        ) : (
                            <>
                                Your dChat admin manages who is on each team.
                            </>
                        )}
                    </p>
                </section>

                <aside className="dz-people-me">
                    <h2 className="dz-people-me-title">My profile</h2>
                    {me && (
                        <div className="dz-people-me-head">
                            <Avatar name={me.name} seed={me.member_key} size={44} />
                            <span className="dz-person-text">
                                <span className="dz-person-name">{me.name}</span>
                                <span className="dz-person-sub">{me.org || me.email}</span>
                            </span>
                        </div>
                    )}

                    <div className="dz-people-card">
                        <h3 className="dz-people-card-title">
                            <FiMessageSquare aria-hidden="true" />
                            Status
                        </h3>
                        <div className="dz-people-choices">
                            {CHOICES.map((c) => (
                                <button
                                    type="button"
                                    key={c.key}
                                    className={`dz-people-choice${me && me.choice === c.key ? " is-on" : ""}`}
                                    disabled={saving}
                                    onClick={() => save({ choice: c.key })}
                                >
                                    <span className={`dz-people-dot is-${c.key}`} aria-hidden="true" />
                                    {c.label}
                                    {me && me.choice === c.key && <FiCheck aria-hidden="true" />}
                                </button>
                            ))}
                        </div>
                        {me && me.choice === "dnd" && me.dnd_until_ms > Date.now() && (
                            <p className="dz-people-note">
                                Do not disturb runs for an hour, then your dot goes back
                                to what you are actually doing.
                            </p>
                        )}
                    </div>

                    <div className="dz-people-card">
                        <h3 className="dz-people-card-title">Status message</h3>
                        <input
                            className="dz-people-input"
                            type="text"
                            maxLength={MAX_SAID}
                            value={said}
                            placeholder="In a review until 4"
                            onChange={(e) => { typed.current = true; setSaid(e.target.value); }}
                        />
                        <div className="dz-people-row">
                            <button
                                type="button"
                                className="dz-button dz-button--primary"
                                disabled={saving || !dirty}
                                title={
                                    saving ? "Saving" : (!dirty ? "Nothing changed yet" : "")
                                }
                                onClick={() => {
                                    typed.current = false;
                                    save({ status_message: said.trim() });
                                }}
                            >
                                Save
                            </button>
                            {said && (
                                <button
                                    type="button"
                                    className="dz-button dz-button--quiet"
                                    disabled={saving}
                                    onClick={() => {
                                        typed.current = false;
                                        setSaid("");
                                        save({ status_message: "" });
                                    }}
                                >
                                    Clear
                                </button>
                            )}
                            {saved && <span className="dz-people-saved">Saved</span>}
                        </div>
                    </div>

                    <div className="dz-people-card">
                        <h3 className="dz-people-card-title">
                            <FiClock aria-hidden="true" />
                            Time zone (shown to your team)
                        </h3>
                        <p className="dz-people-zone">
                            {me && me.zone ? me.zone : "Not known yet"}
                        </p>
                        <p className="dz-people-note">
                            Taken from this device, so your team sees the time where you
                            are. There is nothing to pick.
                        </p>
                    </div>

                    <div className="dz-people-card">
                        <h3 className="dz-people-card-title">
                            <FiBell aria-hidden="true" />
                            Notifications
                        </h3>
                        {SWITCHES.map((s) => (
                            <label className="dz-people-switch" key={s.key}>
                                <input
                                    type="checkbox"
                                    checked={Boolean(me && me[s.key])}
                                    disabled={saving}
                                    onChange={(e) => save({ [s.key]: e.target.checked })}
                                />
                                <span>{s.label}</span>
                            </label>
                        ))}
                    </div>

                    {/* ── WRITING, which is the typo fixer and nothing
                        else. Its own card rather than a line under
                        Notifications, because it is the one setting here
                        that changes what a message says. */}
                    <div className="dz-people-card">
                        <h3 className="dz-people-card-title">
                            <FiEdit3 aria-hidden="true" />
                            Writing
                        </h3>

                        <label className="dz-people-switch">
                            <input
                                type="checkbox"
                                checked={fixTypos}
                                disabled={onTouch}
                                onChange={(e) => toggleFixTypos(e.target.checked)}
                            />
                            <span>Fix obvious typos as I type</span>
                        </label>
                        <p className="dz-people-note">
                            {onTouch
                                ? "Your keyboard already does this, so dChat stays out of"
                                  + " its way. The switch is for a computer."
                                : "On a space or a full stop, dChat fixes a word only when"
                                  + " there is one obvious answer, and tells you what it"
                                  + " changed with an Undo beside it. Names, capitals,"
                                  + " links and anything it is unsure of are left with the"
                                  + " red underline. The dictionary is your browser's own:"
                                  + " nothing you type is sent anywhere."}
                        </p>

                        <h4 className="dz-people-sub-title">My words</h4>
                        <p className="dz-people-note">
                            Words dChat must never change, and words it corrects
                            towards: once "aywo" is on the list, typing "ayw"
                            gives you "aywo". It needs to be one slip out and
                            match only one word here, and it never touches a word
                            that is already spelt right. They are kept in this
                            browser only, never on our server, and they are
                            cleared when you sign out.
                        </p>
                        <div className="dz-people-wordadd">
                            <input
                                className="dz-people-input"
                                type="text"
                                value={newWord}
                                placeholder="Add a word"
                                spellCheck="false"
                                maxLength={40}
                                onChange={(e) => setNewWord(e.target.value)}
                                onKeyDown={(e) => {
                                    if (e.key === "Enter") {
                                        e.preventDefault();
                                        addMyWord();
                                    }
                                }}
                            />
                            <button
                                type="button"
                                className="dz-people-wordadd-go"
                                onClick={addMyWord}
                                disabled={!newWord.trim()}
                                title={newWord.trim() ? "Add this word" : "Type a word first"}
                            >
                                Add
                            </button>
                        </div>

                        {words.length > 0 ? (
                            <>
                                <ul className="dz-people-words">
                                    {words.map((w) => (
                                        <li key={w} className="dz-people-word">
                                            {w}
                                            <button
                                                type="button"
                                                onClick={() => dropMyWord(w)}
                                                title={`Remove ${w}`}
                                                aria-label={`Remove ${w}`}
                                            >
                                                &times;
                                            </button>
                                        </li>
                                    ))}
                                </ul>
                                <button
                                    type="button"
                                    className="dz-people-link"
                                    onClick={forgetMyWords}
                                >
                                    <FiTrash2 aria-hidden="true" />
                                    Forget my words
                                </button>
                            </>
                        ) : (
                            <p className="dz-people-note">You have not added any words yet.</p>
                        )}
                    </div>

                    <div className="dz-people-card">
                        <a
                            className="dz-people-link"
                            href={
                                process.env.REACT_APP_DADMIN_URL
                                || "https://dadmin.dolluzcorp.com"
                            }
                            target="_blank"
                            rel="noopener noreferrer"
                        >
                            <FiKey aria-hidden="true" />
                            Change password (dAdmin)
                        </a>

                        {/* EMPLOYEES ONLY. A client is asked for a code at
                            every sign-in and has no trusted browser to
                            forget, so the row is not drawn for them at all
                            rather than drawn and refused. */}
                        {viewer && viewer.kind !== "client" && (
                            <>
                                <button
                                    type="button"
                                    className="dz-people-link"
                                    disabled={forgetting || forgot}
                                    title={forgot
                                        ? "Already done. The next sign-in will email a code."
                                        : "Make the next sign-in email a code again"}
                                    onClick={forgetTrusted}
                                >
                                    <FiShield aria-hidden="true" />
                                    {forgetting
                                        ? "Forgetting..."
                                        : forgot ? "Trusted browsers forgotten" : "Forget trusted devices"}
                                </button>
                                <p className="dz-people-note">
                                    {forgot
                                        ? "Done. The next time you sign in to dChat we will email"
                                          + " you a code. You are still signed in now."
                                        : "If you ticked \"do not ask for a code again\" on any"
                                          + " browser, dChat signs you in there without emailing"
                                          + " a code. This forgets every one of them and asks for"
                                          + " a code again, for dChat only."}
                                </p>
                            </>
                        )}

                        {/* EVERYBODY, staff and client both. A client signs
                            in on a phone and a laptop like anybody else, so
                            the button that reaches both is theirs too. */}
                        <button
                            type="button"
                            className="dz-people-link"
                            disabled={endingAll}
                            title="End every dChat session you have, on every device"
                            onClick={signOutEverywhere}
                        >
                            <FiSmartphone aria-hidden="true" />
                            {endingAll ? "Signing out everywhere..." : "Sign out of all devices"}
                        </button>
                        <p className="dz-people-note">
                            Signs you out of dChat on every browser and phone,
                            this one included. Use it if you have left yourself
                            signed in somewhere you cannot reach.
                        </p>

                        <button
                            type="button"
                            className="dz-people-link dz-people-out"
                            disabled={endingAll}
                            title="End this browser's session. Your other devices stay signed in."
                            onClick={signOut}
                        >
                            <FiLogOut aria-hidden="true" />
                            Sign out
                        </button>
                    </div>
                </aside>
            </div>
        </div>
    );
}
