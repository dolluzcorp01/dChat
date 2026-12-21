// ============================================================================
//  AN EXPORT HAPPENS WHEN SOMEBODY PRESSES EXPORT. NEVER OTHERWISE.
//
//  Pavithran saw a file arrive he had not asked for. Every export in this
//  app already sat inside an onClick, so the likeliest cause was an older
//  export of his own or one of mine while testing. "Likeliest" is not good
//  enough for a feature that writes a permanent audit row and puts a copy
//  of company data on somebody's disk, so the rule is enforced here rather
//  than left to where the call happens to be written.
//
//  WHAT THIS GUARANTEES:
//
//    It can only run from a handler. The hook hands back a function; it
//    starts nothing itself, has no effect, and ignores its own existence.
//    A re-render re-creates it and downloads nothing, which is the thing a
//    useEffect in this position would get wrong.
//
//    One press is one file. A second press while the first is in flight is
//    dropped, not queued, so a double click is one export and one audit
//    row rather than two of each.
//
//    The button says what is happening. `busy` is true for as long as the
//    server is building the file, which on a slow export is the difference
//    between waiting and pressing again.
//
//  The tests in CommandCentre.export.test.js hold the other half of this:
//  they load the screen, change the filters, press Apply, switch tabs and
//  re-render, and fail if a single export request was made.
// ============================================================================

import { useCallback, useRef, useState } from "react";
import { downloadFile } from "../api";

export default function useExport() {
    const [busy, setBusy] = useState(false);
    const [trouble, setTrouble] = useState("");
    // A ref as well as the state: two clicks in the same tick both see the
    // old state, and only the ref is already true for the second one.
    const running = useRef(false);

    const run = useCallback(async (path) => {
        if (running.current) return false;
        running.current = true;
        setBusy(true);
        setTrouble("");
        try {
            await downloadFile(path);
            return true;
        } catch (e) {
            setTrouble(e.message || "That could not be downloaded.");
            return false;
        } finally {
            running.current = false;
            setBusy(false);
        }
    }, []);

    return { run, busy, trouble };
}
