// The coloured square in front of a file, as the F1 screens draw it.
//
// It is decoration with a word in it. The word is the point: colour alone
// would say nothing to a colour-blind reader or to a screen reader, so
// the short name is real text inside the tile and the full name is on the
// title. aria-hidden is NOT used here for that reason.
//
// A picture gets its thumbnail in this same square when one has been
// loaded, so the two kinds of row line up rather than one being inset.

import React from "react";
import { fileType } from "./fileType";
import "./FileTile.css";

export default function FileTile({ name, mime, thumbnail = null, size = "md" }) {
    const type = fileType(name, mime);

    if (thumbnail) {
        return (
            <span className={`dz-ftile dz-ftile--${size} dz-ftile--picture`}>
                <img src={thumbnail} alt="" />
            </span>
        );
    }

    return (
        <span
            className={`dz-ftile dz-ftile--${size} dz-ftile--${type.tone}`}
            title={type.label}
        >
            <span className="dz-ftile-short">{type.short}</span>
        </span>
    );
}
