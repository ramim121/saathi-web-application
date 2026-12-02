/**
 * Adds money issues to resolve (migration 020) from a file.
 *
 *   node db/import-issues.mjs <issues.json> <batch> [--apply] [--skip-missing] [--env .env.x]
 *
 * <issues.json> is an array of
 *   { key, user: 375 | null, booking: "000108" | null, line: 361 | null,
 *     kind, title, detail, needed }
 * Insert only: an issue whose key exists is left as it is, so a re-run never
 * duplicates one and never reopens one an admin resolved. The investor of a
 * booking is taken from the booking when `user` is not given. Without --apply
 * the transaction is rolled back.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import mysql from "mysql2/promise";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const apply = args.includes("--apply");
const skipMissing = args.includes("--skip-missing");
const envFile = args.includes("--env") ? args[args.indexOf("--env") + 1] : ".env";
const [file, batch] = args.filter((a, i) => !a.startsWith("--") && args[i - 1] !== "--env");
if (!file || !batch || !/^[a-z0-9._-]{3,40}$/i.test(batch)) {
    console.error("Usage: node db/import-issues.mjs <issues.json> <batch> [--apply] [--skip-missing]");
    process.exit(2);
}

const env = {};
for (const line of fs.readFileSync(path.resolve(root, envFile), "utf8").split(/\r?\n/)) {
    const i = line.indexOf("=");
    if (i < 1 || line.trim().startsWith("#")) continue;
    let v = line.slice(i + 1).trim();
    if (v.length > 1 && /^["']/.test(v) && v.at(-1) === v[0]) v = v.slice(1, -1);
    env[line.slice(0, i).trim()] = v;
}

const KINDS = ["payment", "payout", "profit", "account", "bank_entry", "accounting"];
const issues = JSON.parse(fs.readFileSync(file, "utf8"));
const db = await mysql.createConnection({ host: env.DB_HOST, port: Number(env.DB_PORT || 3306), user: env.DB_USER, password: env.DB_PASSWORD, database: env.DB_NAME });
const [[{ d }]] = await db.query("SELECT DATABASE() d");
console.log(`database ${d}, batch ${batch}, ${issues.length} issues, ${apply ? "APPLY" : "dry run"}`);
await db.beginTransaction();
try {
    const [[sys]] = await db.query("SELECT id_users FROM users WHERE user_type = 'admin' AND full_name = 'System'");
    let added = 0, kept = 0, skipped = 0;
    for (const it of issues) {
        if (!it.key || !KINDS.includes(it.kind) || !it.title || !it.detail || !it.needed) throw new Error(`incomplete issue ${JSON.stringify(it).slice(0, 120)}`);
        let idBooking = null;
        let idUser = it.user ?? null;
        if (it.booking) {
            const [[b]] = await db.query("SELECT id_project_investment_bookings id, id_users u FROM project_investment_bookings WHERE booking_id = ?", [it.booking]);
            if (!b) {
                if (skipMissing) { skipped++; continue; }
                throw new Error(`no booking #${it.booking}`);
            }
            if (idUser && Number(idUser) !== Number(b.u)) throw new Error(`#${it.booking} is not investor ${idUser}'s`);
            idBooking = b.id;
            idUser = b.u;
        }
        if (it.line) {
            const [[l]] = await db.query("SELECT id_project_investors id FROM project_investors WHERE id_project_investors = ? AND id_project_investment_bookings = ?", [it.line, idBooking]);
            if (!l) throw new Error(`line ${it.line} is not in booking #${it.booking}`);
        }
        if (idUser) {
            const [[u]] = await db.query("SELECT id_users FROM users WHERE id_users = ?", [idUser]);
            if (!u) {
                if (skipMissing) { skipped++; continue; }
                throw new Error(`no user ${idUser}`);
            }
        }
        const [r] = await db.query(
            `INSERT IGNORE INTO money_issues (issue_key, id_users, id_project_investment_bookings, id_project_investors, kind, title, detail, needed, batch, created_by)
             VALUES (?,?,?,?,?,?,?,?,?,?)`,
            [it.key, idUser, idBooking, it.line || null, it.kind, it.title.slice(0, 200), it.detail.slice(0, 1000), it.needed.slice(0, 500), batch, sys?.id_users ?? null],
        );
        if (r.affectedRows) added++;
        else kept++;
    }
    console.log({ added, alreadyThere: kept, skipped });
    if (apply) {
        await db.commit();
        console.log("COMMITTED");
    } else {
        await db.rollback();
        console.log("ROLLED BACK (dry run)");
    }
} catch (e) {
    await db.rollback();
    console.error("ROLLED BACK:", e.message);
    process.exitCode = 1;
} finally {
    await db.end();
}
