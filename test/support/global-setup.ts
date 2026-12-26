import "./env";
import { Client } from "pg";
import { migrate } from "@/db/migrate";

export default async function setup() {
  const url = new URL(process.env.DATABASE_OWNER_URL!);
  const name = url.pathname.slice(1);
  const admin = new Client({ connectionString: Object.assign(new URL(url), { pathname: "/postgres" }).toString() });
  await admin.connect();
  await admin.query(`drop database if exists "${name}" with (force)`);
  await admin.query(`create database "${name}"`);
  await admin.end();
  await migrate(url.toString(), [process.env.DATABASE_APP_URL!, process.env.DATABASE_WORKER_URL!]);
}
