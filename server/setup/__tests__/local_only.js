// ============================================================================
//  FILES THAT ARE NOT IN THE REPOSITORY, AND THE TESTS THAT READ THEM.
//
//  Some checks read a file that is deliberately gitignored: everything under
//  sql/local (one-off repairs and fixtures, run by hand on one machine) and
//  e2e/accounts.json (test logins, which never go in a public repository).
//
//  THOSE CHECKS USED TO CRASH ON A FRESH CLONE. readFileSync threw ENOENT,
//  node:test reported a failure, and the failure said "no such file or
//  directory" with an absolute path from somebody else's laptop. Nothing
//  was wrong: the file is not meant to be there. A new person's first run
//  of the suite told them the build was broken when it was not.
//
//  So a check that needs a local file now SKIPS, and says in one sentence
//  which file it wanted and why it is allowed to be missing. A skip is
//  visible in the output and does not fail the run, which is exactly the
//  weight this deserves.
//
//  NOT A TEST FILE. It has no .test.js in its name, so the suite's glob
//  (server/<area>/__tests__/*.test.js) does not pick it up.
//
//  HOW TO USE IT. Take `t` and return the moment it hands back null:
//
//      const { localFile } = require("./local_only");
//      test("the repair puts the guard back", (t) => {
//          const sql = localFile(t, "sql/local/restore_something.sql");
//          if (sql === null) return;
//          ...
//      });
//
//  t.skip() marks the test and then carries straight on, so the return is
//  not optional: without it the body runs against null and fails anyway,
//  which is the thing this file exists to prevent.
// ============================================================================

const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..", "..", "..");

function why(relative) {
    return `${relative} is not on this machine. It is gitignored on purpose,`
        + " so a fresh clone has none and this check is skipped rather than"
        + " failed. It runs for anybody who has the file.";
}

// The contents, or null after marking the test skipped.
function localFile(t, relative) {
    const full = path.join(ROOT, relative);
    if (!fs.existsSync(full)) {
        t.skip(why(relative));
        return null;
    }
    return fs.readFileSync(full, "utf8");
}

// Every .sql file in a local folder, or null after marking the test
// skipped when the folder itself is not there.
function localSqlFiles(t, folder = "sql/local") {
    const full = path.join(ROOT, folder);
    if (!fs.existsSync(full)) {
        t.skip(why(folder));
        return null;
    }
    return fs.readdirSync(full).filter((f) => f.toLowerCase().endsWith(".sql")).sort();
}

// Is it there at all? For the rare check that wants to decide for itself.
function hasLocalFile(relative) {
    return fs.existsSync(path.join(ROOT, relative));
}

module.exports = { ROOT, localFile, localSqlFiles, hasLocalFile, why };
