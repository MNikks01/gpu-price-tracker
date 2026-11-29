import pg from "pg";
import { buildApp } from "./api/app.js";
import { loadConfig } from "./config.js";
import { migrate } from "./db/migrate.js";
import { PgRepository } from "./db/repository.js";

const config = loadConfig();
const pool = new pg.Pool({ connectionString: config.DATABASE_URL, max: 10 });
await migrate(pool);
const app = buildApp({ config, repo: new PgRepository(pool) });
const server = app.listen(config.PORT, config.HOST, () => console.log(JSON.stringify({ level: "info", msg: "listening", port: config.PORT })));

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    server.close(async () => {
      await pool.end();
      process.exit(0);
    });
  });
}
