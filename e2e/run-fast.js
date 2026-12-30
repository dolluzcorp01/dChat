// The fast smoke run: the built app, no retries, stop after ten failures.
//
// A node script rather than a line of shell, because setting a variable
// in front of a command is written one way on Windows and another way
// everywhere else, and this has to work in the terminal people here
// actually use.
//
// Anything already in the environment wins, so a single run can still be
// told to behave differently without editing this.

const { spawn, spawnSync } = require("node:child_process");

// Node refuses to start a .cmd without a shell on Windows, and npx is a
// .cmd there. One place for that, so neither call below has to know.
const RUN = { shell: process.platform === "win32" };
const NPX = "npx";

const env = { ...process.env };

// THE BUILT APP MUST BE TOLD WHERE THE API IS. A production build with no
// REACT_APP_API talks to its own origin, which is right on the real server,
// where one process serves both. Here the bundle is on its own port and the
// API is on 4015, so it has to be said out loud or every request would go
// to the static server and come back as the page itself.
// AND IT IS NOT 4015. The suite stands up its own copy of the API, on a
// spare port, with no SendGrid key so the sign-in codes are written to
// .mail-dev where the suite can read them. The developer's own server on
// 4015 is left alone and keeps sending real mail. See e2e/serve-api.js.
env.SMOKE_API_PORT = env.SMOKE_API_PORT || "4115";
env.REACT_APP_API = env.REACT_APP_API || `http://localhost:${env.SMOKE_API_PORT}`;

if (!process.env.SMOKE_SKIP_BUILD) {
    const built = spawnSync(NPX, ["react-scripts", "build"], {
        stdio: "inherit",
        env,
        ...RUN,
    });
    if (built.status !== 0) process.exit(built.status === null ? 1 : built.status);
}
env.SMOKE_URL = env.SMOKE_URL || "http://localhost:3100";
env.SMOKE_BUILD = "1";
if (env.SMOKE_RETRIES === undefined) env.SMOKE_RETRIES = "0";
if (env.SMOKE_MAX_FAILURES === undefined) env.SMOKE_MAX_FAILURES = "10";

const run = spawn(NPX, ["playwright", "test", ...process.argv.slice(2)], {
    stdio: "inherit",
    env,
    ...RUN,
});
run.on("exit", (code) => process.exit(code === null ? 1 : code));
