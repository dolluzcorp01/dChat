// A page that does not exist yet.
//
// Every destination in the rail routes to one of these until its real screen
// is built, so the shell can be walked end to end and judged against the
// designs. Each one says plainly what it will hold and which phase builds it,
// because a blank panel reads as a bug and sends somebody looking for a fault
// that is not there.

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
                    You are looking at the shell as <strong>{viewer.name}</strong>. Switch
                    views by adding <code>?as=client</code>, <code>?as=employee</code> or{" "}
                    <code>?as=admin</code> to the address.
                </p>
            </div>
        </div>
    );
}
