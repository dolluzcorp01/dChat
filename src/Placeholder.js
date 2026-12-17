// A page that does not exist yet.
//
// Every destination in the rail routes to one of these until its real screen
// is built, so the shell can be walked end to end and judged against the
// designs. Each one says plainly what it will hold and which phase builds it,
// because a blank panel reads as a bug and sends somebody looking for a fault
// that is not there.
//
// There is no "view as" switch, here or anywhere. Before sign-in existed, the
// shell read ?as=client, ?as=employee or ?as=admin out of the address so the
// rail could be judged against the designs without a database. A real session
// replaced it in step 5, and the switch was deleted rather than left behind a
// flag: a way to assume another role, reachable from the address bar, is the
// kind of scaffolding that survives into production and is then found by
// somebody else. What the rail shows now comes from the server and nothing
// the browser can type changes it. A boundary test fails if ?as= returns.

import React from "react";
import { useOutletContext } from "react-router-dom";
import "./Placeholder.css";

export default function Placeholder({ title, summary, phase }) {
    const { viewer } = useOutletContext();

    return (
        <div className="dz-page">
            <header className="dz-page-head">
                <h1 className="dz-page-title">{title}</h1>
                <p className="dz-page-summary">{summary}</p>
            </header>

            <div className="dz-placeholder">
                <p className="dz-placeholder-lead">This screen is not built yet.</p>
                <p className="dz-placeholder-when">It arrives in {phase}.</p>
                <p className="dz-placeholder-viewer">
                    You are signed in as <strong>{viewer.name}</strong>.
                </p>
            </div>
        </div>
    );
}
