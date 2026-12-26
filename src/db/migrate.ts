import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { Client, escapeIdentifier, escapeLiteral } from "pg";

const DIR = path.join(process.cwd(), "db/migrations");

/** מריץ מיגרציות שעוד לא רצו, ואז פותח כניסה לשני התפקידים המוגבלים לפי כתובות החיבור שלהם. */
export async function migrate(ownerUrl: string, loginUrls: string[]): Promise<string[]> {
  const client = new Client({ connectionString: ownerUrl });
  await client.connect();
  const applied: string[] = [];
  try {
    await client.query("select pg_advisory_lock(hashtext('aido_migrate'))");
    await client.query("create table if not exists schema_migrations (name text primary key, at timestamptz not null default now())");
    const done = new Set((await client.query("select name from schema_migrations")).rows.map((r) => r.name));
    for (const name of (await readdir(DIR)).filter((f) => f.endsWith(".sql")).sort()) {
      if (done.has(name)) continue;
      await client.query("begin");
      try {
        await client.query(await readFile(path.join(DIR, name), "utf8"));
        await client.query("insert into schema_migrations (name) values ($1)", [name]);
        await client.query("commit");
      } catch (error) {
        await client.query("rollback");
        throw new Error(`Migration ${name} failed`, { cause: error });
      }
      applied.push(name);
    }
    for (const url of loginUrls) {
      const { username, password } = new URL(url);
      if (!["aido_app", "aido_worker"].includes(username) || !password) {
        throw new Error("Runtime database URLs must use aido_app or aido_worker, with a password");
      }
      await client.query(
        `alter role ${escapeIdentifier(username)} login password ${escapeLiteral(decodeURIComponent(password))}`,
      );
    }
  } finally {
    await client.end();
  }
  return applied;
}
