// ============================================================================
//  WHO A MEMBER KEY IS, in words.
//
//  A member key is "e:<emp_id>" or "c:<client_user_id>" and appears on every
//  message, every attachment and every search hit. Turning a page full of
//  them into names is the same three steps every time: split the keys, ask
//  dAdmin for the employees and the dchat database for the client users,
//  then look each one up. Two screens were doing it, which is one more than
//  it should be done in, so it lives here.
//
//  TWO DIRECTORIES, ONE PASS. Both lists are fetched once for the whole
//  page rather than once per row, and neither is fetched at all when the
//  page holds nobody of that kind.
//
//  A NAME IS NOT A PERMISSION. Resolving a key says who somebody is, not
//  that the person asking may see them. Whatever called this has already
//  restricted its rows to conversations the viewer is in; nothing here
//  widens that, and nothing here should ever be handed a key that did not
//  come out of such a row.
// ============================================================================

const getDBConnection = require("../../../config/db");
const conv = require("./conversations");
const { clientName } = require("./client_name");
const dadmin = require("../../../server/auth/dadmin");

const db = () => getDBConnection(process.env.DB_NAME);

const q = (sql, params = []) =>
    new Promise((resolve, reject) =>
        db().query(sql, params, (e, r) => (e ? reject(e) : resolve(r)))
    );

// Hands back a function from member key to name. Call it once per page.
async function namerFor(keys) {
    const parts = [...new Set(keys.filter(Boolean))]
        .map((key) => ({ key, ...(conv.splitMemberKey(key) || {}) }))
        .filter((x) => x.member_type);

    const staff = parts.some((x) => x.member_type === "employee")
        ? await dadmin.listActiveEmployees()
        : [];
    const byEmp = new Map(staff.map((p) => [p.emp_id, p]));

    const userIds = parts
        .filter((x) => x.member_type === "client_user")
        .map((x) => Number(x.client_user_id));

    const users = userIds.length
        ? await q(
            `SELECT client_user_id, first_name, last_name, email
               FROM client_user
              WHERE client_user_id IN (?) AND deleted_time IS NULL`,
            [userIds]
        )
        : [];
    const byUser = new Map(users.map((u) => [Number(u.client_user_id), u]));

    // SOMEBODY WHO HAS LEFT STILL HAS MESSAGES. Their rows do not disappear
    // with them, so the name has to say something rather than show a raw
    // key or an empty space.
    return function nameOf(key) {
        const split = conv.splitMemberKey(key);
        if (!split) return String(key || "");

        if (split.member_type === "employee") {
            const person = byEmp.get(split.emp_id);
            return person ? person.name : split.emp_id;
        }

        const user = byUser.get(Number(split.client_user_id));
        if (!user) return "Former member";
        // Never the raw address: see utils/client_name.js.
        return clientName(user);
    };
}

module.exports = { namerFor };
