const base = process.env.TEST_DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/aido_test";
if (!new URL(base).pathname.endsWith("_test")) throw new Error("TEST_DATABASE_URL must name a database ending in _test");

const as = (user: string) => Object.assign(new URL(base), { username: user, password: "test-password" }).toString();
process.env.DATABASE_OWNER_URL = base;
process.env.DATABASE_APP_URL = as("aido_app");
process.env.DATABASE_WORKER_URL = as("aido_worker");
process.env.APP_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
