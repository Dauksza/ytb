import { spawnSync } from "node:child_process";
import { writeFileSync, rmSync, existsSync } from "node:fs";
import { resolve } from "node:path";

const args = new Set(process.argv.slice(2));
const known = new Set(["--production", "--initialize", "--dry-run"]);
for (const arg of args) if (!known.has(arg)) throw new Error("Unknown option: " + arg);
const production = args.has("--production");
const dry = args.has("--dry-run");
const dbName = process.env.D1_DATABASE_NAME || "ytboob-db";
const configPath = resolve(".wrangler-deploy-" + process.pid + ".json");
const cli = resolve("node_modules/wrangler/bin/wrangler.js");
if (!existsSync(cli)) throw new Error("Run npm install first.");

function wrangler(argv, capture = false) {
  const result = spawnSync(process.execPath, [cli, ...argv, "--config", configPath], {
    stdio: capture ? ["inherit", "pipe", "inherit"] : "inherit",
    encoding: "utf8",
    env: { ...process.env, WRANGLER_SEND_METRICS: "false" }
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error("Wrangler failed: " + argv.slice(0, 2).join(" "));
  return capture ? JSON.parse(result.stdout) : null;
}
const config = {
  name: production ? "ytboob-ytb" : "ytboob-ytb-preview",
  main: "src/index.js",
  compatibility_date: "2026-12-01",
  workers_dev: true,
  preview_urls: true,
  triggers: { crons: production ? ["0 */6 * * *"] : [] }
};
if (process.env.CLOUDFLARE_ACCOUNT_ID) config.account_id = process.env.CLOUDFLARE_ACCOUNT_ID;
function save() { writeFileSync(configPath, JSON.stringify(config, null, 2)); }
try {
  save();
  let id = "00000000-0000-4000-8000-000000000000";
  if (!dry) {
    let databases = wrangler(["d1", "list", "--json"], true);
    if (!Array.isArray(databases)) throw new Error("Unexpected D1 list response.");
    let matching = databases.filter(d => d.name === dbName);
    console.log("Available D1 database names:", databases.map(d => d.name).join(", ") || "(none)");
    if (matching.length === 0 && args.has("--initialize") && !production && !process.env.D1_DATABASE_ID) {
      console.log("Creating requested preview catalog database:", dbName);
      wrangler(["d1", "create", dbName, "--update-config=false"]);
      databases = wrangler(["d1", "list", "--json"], true);
      matching = databases.filter(d => d.name === dbName);
    }
    if (matching.length !== 1) throw new Error("Expected exactly one D1 database named " + dbName + ". For preview, use --initialize to create it, or set D1_DATABASE_NAME to the intended existing catalog database.");
    id = matching[0].uuid || matching[0].id;
    if (!/^[0-9a-f-]{36}$/i.test(id || "")) throw new Error("Invalid database UUID.");
    if (process.env.D1_DATABASE_ID && process.env.D1_DATABASE_ID !== id) throw new Error("Database ID mismatch.");
  }
  config.d1_databases = [{ binding: "DB", database_name: dbName, database_id: id }];
  if (production) config.routes = [{ pattern: "ytboob.net", custom_domain: true }];
  save();
  if (dry) {
    wrangler(["deploy", "--dry-run"]);
  } else {
    if (args.has("--initialize")) wrangler(["d1", "execute", "DB", "--remote", "--file", "schema.sql", "--yes"]);
    // Validate every column needed by the catalog, membership and sponsor queries.
    const query = "SELECT video_id,slug,youtube_url,title,category,sub_collection,author_name,author_handle,author_url,thumbnail_url,curator_summary,embeddable,status,views_internal,created_at,verified_at FROM videos LIMIT 0; SELECT id,slot_key,brand_name,headline,cta_text,target_url,badge_text,active FROM sponsors LIMIT 0; SELECT id,email,stripe_customer,stripe_subscription,status,created_at,updated_at FROM pro_members LIMIT 0; SELECT COUNT(*) AS total FROM videos WHERE status='active'";
    const results = wrangler(["d1", "execute", "DB", "--remote", "--command", query, "--json"], true);
    if (!Array.isArray(results) || results.some(r => r.success === false)) throw new Error("D1 schema validation failed.");
    const count = results.at(-1)?.results?.[0]?.total;
    if (!Number.isFinite(Number(count)) || count == null) throw new Error("Unable to verify active catalog count.");
    console.log("Verified active catalog entries:", count);
    if (production && Number(count) === 0) throw new Error("Production cutover refused: catalog is empty.");
    wrangler(["deploy", "--dry-run"]);
    wrangler(["deploy", "--keep-vars"]);
    console.log(production ? "Check https://ytboob.net/healthz and /directory. Existing ads hostname is not included in this deployment." : "Check the workers.dev deployment URL printed by Wrangler, including /healthz and /directory.");
  }
} finally {
  rmSync(configPath, { force: true });
}
