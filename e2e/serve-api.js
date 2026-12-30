// The smoke suite's OWN copy of the dChat API.
//
// WHY A SECOND COPY. The suite has to read the sign-in code it is sent,
// and the server only writes codes to .mail-dev when there is no SendGrid
// key. Unsetting the key on the developer's own server would stop dChat
// sending real mail while they are working, so the suite stands up a copy
// of its own instead: a spare port, no key, no sweeps, and it goes away
// when the run does. The 4015 server is never touched.
//
// WHY NO SWEEPS. Both copies point at one database. The sweeps send mail,
// post messages that were waiting for their time and write "we told them"
// marks, and two copies would each do all of it. The real server keeps
// them; this one is told to leave them alone.
//
// SAME DATABASE, SAME CODE, SAME PORT NUMBER IN THE FRONT END. The built
// bundle the suite serves is told to talk here rather than to 4015, by
// e2e/run-fast.js, so nothing in the browser knows the difference.

const path = require("node:path");

// BEFORE server.js IS REQUIRED, because that is what triggers dotenv, and
// dotenv fills in only the keys that are not already set. An empty string
// counts as set, which is how the key in .env is kept out of this process
// without editing the file.
process.env.SENDGRID_API_KEY = "";
process.env.DCHAT_PORT = String(process.env.SMOKE_API_PORT || 4115);
process.env.DCHAT_NO_SWEEPS = "1";

// Never production: viaFile refuses to write mail to disk there, which is
// exactly the thing this copy exists to do.
if (process.env.NODE_ENV === "production") process.env.NODE_ENV = "development";

console.log(`smoke API starting on ${process.env.DCHAT_PORT},`
    + " no SendGrid key, no sweeps. Codes are written to .mail-dev.");

require(path.join(__dirname, "..", "server.js"));
