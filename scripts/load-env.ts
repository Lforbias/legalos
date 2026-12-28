import fs from "node:fs";
import path from "node:path";

// CLI scripts follow Next's local env precedence: shell > .env.local > .env.
for (const name of [".env.local", ".env"]) {
  const file = path.resolve(process.cwd(), name);
  if (!fs.existsSync(file)) continue;
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!m || line.trim().startsWith("#")) continue;
    const [, key, raw] = m;
    if (key && process.env[key] === undefined) process.env[key] = (raw ?? "").replace(/^["']|["']$/g, "");
  }
}
