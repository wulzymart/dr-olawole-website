import { createClient } from "@supabase/supabase-js";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) throw new Error("Configure the target Supabase project and its server-side service role key.");
if (process.argv[2] !== "--delete") throw new Error("Pass --delete to remove all objects under media/notes/.");

const bucket = createClient(url, key, { auth: { persistSession: false } }).storage.from("media");
const pageSize = 100;
const folders = ["notes"];
let deleted = 0;

// Restart each listing after deleting its files so pagination never skips a remaining object.
while (folders.length) {
  const prefix = folders.pop()!;
  let offset = 0;
  while (true) {
    const { data, error } = await bucket.list(prefix, { limit: pageSize, offset, sortBy: { column: "name", order: "asc" } });
    if (error) throw new Error("Could not list legacy note uploads.");
    const files = data.filter((entry) => entry.id).map((entry) => `${prefix}/${entry.name}`);
    if (files.length) {
      const { data: removed, error: removalError } = await bucket.remove(files);
      if (removalError || removed.length !== files.length) throw new Error("Could not remove every listed legacy note upload. The command can be retried.");
      deleted += removed.length;
      continue;
    }
    folders.push(...data.map((entry) => `${prefix}/${entry.name}`));
    if (data.length < pageSize) break;
    offset += data.length;
  }
}

console.log(`Removed ${deleted} legacy note upload(s).`);
