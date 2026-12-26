import { migrate } from "@/db/migrate";
import { env } from "@/env";

migrate(env("DATABASE_OWNER_URL"), [env("DATABASE_APP_URL"), env("DATABASE_WORKER_URL")]).then(
  (applied) => console.log(applied.length ? `Applied: ${applied.join(", ")}` : "Nothing to apply"),
  (error) => { console.error(error); process.exit(1); },
);
