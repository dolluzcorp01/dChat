// ============================================================================
//  THE VIEWER WATERMARK.
//
//  Faint, tiled, and carrying the name and id of WHOEVER IS LOOKING, and
//  nobody else. A screenshot of a conversation therefore says who took it.
//
//  SAY PLAINLY WHAT THIS IS WORTH. It stops nothing. A phone camera, a
//  second machine, the browser's own developer tools and a screen reader
//  all go straight through it. Its job is that a leak can be traced back to
//  the person who was looking at it, which is worth having and is not the
//  same thing as protection. Real capture blocking needs the operating
//  system and belongs to the desktop and mobile apps, which this build does
//  not include.
//
//  WHY AN SVG BACKGROUND AND NOT A HUNDRED DIVS. The message list scrolls
//  and can hold thousands of rows. A repeating background is drawn by the
//  browser's own tiling, costs one element, and cannot be scrolled away
//  from. A grid of absolutely positioned labels would be a hundred nodes
//  that have to be kept in step with the scroller.
//
//  IT IS NOT A SECRET AND IT IS NOT A DEFENCE. Anybody can remove it with
//  the developer tools in five seconds. That is fine: somebody who opens
//  the developer tools to strip a watermark has left careless behind and is
//  doing something deliberate, which is a different problem and one no
//  amount of CSS answers.
// ============================================================================

// What the tile says. Name first, because that is what a person reading a
// leaked screenshot sees; the id second, because that is what is unique.
// A client has no employee id, so their own id is used and marked as one.
export function watermarkText(viewer) {
    if (!viewer) return "";
    const name = String(viewer.name || "").trim();
    const id = viewer.kind === "client"
        ? (viewer.client_user_id ? `C-${viewer.client_user_id}` : "")
        : String(viewer.emp_id || "").trim();

    if (name && id) return `${name} - ${id}`;
    return name || id || "";
}

// The tile itself, as an SVG data URL. Two lines of the same text, offset
// from each other, so the pattern does not line up into readable columns
// down the page.
//
// The text is XML-escaped rather than trusted: a name with an ampersand in
// it would otherwise break the SVG and leave no watermark at all, which is
// the one failure nobody would notice.
const escapeXml = (s) => String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");

export function watermarkTile(text, { size = 340, opacity = 0.055 } = {}) {
    const safe = escapeXml(text);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${Math.round(size * 0.55)}">`
        + `<g fill="#0D1B2A" fill-opacity="${opacity}" font-family="Inter, Segoe UI, sans-serif" font-size="13" font-weight="600">`
        + `<text x="10" y="40" transform="rotate(-24 10 40)">${safe}</text>`
        + `<text x="${Math.round(size * 0.52)}" y="${Math.round(size * 0.48)}" transform="rotate(-24 ${Math.round(size * 0.52)} ${Math.round(size * 0.48)})">${safe}</text>`
        + `</g></svg>`;
    return `url("data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}")`;
}

// The style the message area wears. Empty when there is nobody to name:
// a watermark that says nothing is worse than none, because it looks like
// the feature is working.
export function watermarkStyle(viewer) {
    const text = watermarkText(viewer);
    if (!text) return {};
    return { backgroundImage: watermarkTile(text) };
}
