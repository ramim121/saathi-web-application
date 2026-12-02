/**
 * Writes evidence checks (migration 019) from a reconciliation file.
 *
 *   node db/import-verifications.mjs <checks.json> <batch> [--apply] [--skip-missing] [--env .env.x]
 *
 * <checks.json> is an array of
 *   { booking: "000060", line: 277 | null, aspect, result, method, amount, evidence }
 * Every row of <batch> is replaced in one transaction: delete the batch, then
 * insert the file. Each booking must exist, and each line must belong to its
 * booking. Without --apply the transaction is rolled back. --skip-missing
 * leaves out rows whose booking does not exist (a staging copy older than the
 * file); without it a missing booking stops the run.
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
    console.error("Usage: node db/import-verifications.mjs <checks.json> <batch> [--apply]");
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

const ASPECTS = ["payment", "rollover", "payout"];
const RESULTS = ["verified", "partial", "not_found"];
const METHODS = ["bank_statement", "receipt", "rollover", "owner"];
const rows = JSON.parse(fs.readFileSync(file, "utf8"));

const db = await mysql.createConnection({ host: env.DB_HOST, port: Number(env.DB_PORT || 3306), user: env.DB_USER, password: env.DB_PASSWORD, database: env.DB_NAME });
const [[{ d }]] = await db.query("SELECT DATABASE() d");
console.log(`database ${d}, batch ${batch}, ${rows.length} rows, ${apply ? "APPLY" : "dry run"}`);
await db.beginTransaction();
try {
    const [[sys]] = await db.query("SELECT id_users FROM users WHERE user_type = 'admin' AND full_name = 'System'");
    const [del] = await db.query("DELETE FROM money_verifications WHERE batch = ?", [batch]);
    console.log(`replaced ${del.affectedRows} earlier rows of this batch`);
    const counts = {};
    for (const r of rows) {
        if (!ASPECTS.includes(r.aspect) || !RESULTS.includes(r.result) || !METHODS.includes(r.method)) throw new Error(`bad values in ${JSON.stringify(r)}`);
        const [[b]] = await db.query("SELECT id_project_investment_bookings id FROM project_investment_bookings WHERE booking_id = ?", [r.booking]);
        if (!b && skipMissing) {
            counts.skipped = (counts.skipped || 0) + 1;
            continue;
        }
        if (!b) throw new Error(`no booking #${r.booking}`);
        if (r.line) {
            const [[l]] = await db.query("SELECT id_project_investors id FROM project_investors WHERE id_project_investors = ? AND id_project_investment_bookings = ?", [r.line, b.id]);
            if (!l) throw new Error(`line ${r.line} is not in booking #${r.booking}`);
        }
        await db.query(
            "INSERT INTO money_verifications (id_project_investment_bookings, id_project_investors, aspect, result, method, amount, evidence, batch, created_by) VALUES (?,?,?,?,?,?,?,?,?)",
            [b.id, r.line || null, r.aspect, r.result, r.method, r.amount ?? null, String(r.evidence).slice(0, 500), batch, sys?.id_users ?? null],
        );
        const k = `${r.aspect}/${r.result}`;
        counts[k] = (counts[k] || 0) + 1;
    }
    console.log(counts);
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
