// Minimal in-memory stand-in for @supabase/supabase-js, only for testing the checkout function.
// Supports exactly the query shapes index.ts uses.

type Row = Record<string, unknown>;
export const store: Record<string, Row[]> = {};

class Query {
  private filters: Array<(r: Row) => boolean> = [];
  private op: "select" | "insert" | "update" | "upsert" = "select";
  private payload: Row = {};
  private wantCount = false;
  constructor(private table: string) {}

  select(_cols?: string, opts?: { count?: string; head?: boolean }) {
    if (this.op === "select") this.wantCount = !!opts?.count;
    return this;
  }
  eq(col: string, val: unknown) { this.filters.push((r) => r[col] === val); return this; }
  gte(col: string, val: unknown) { this.filters.push((r) => String(r[col]) >= String(val)); return this; }
  insert(row: Row) { this.op = "insert"; this.payload = row; return this; }
  update(row: Row) { this.op = "update"; this.payload = row; return this; }
  upsert(row: Row) { this.op = "upsert"; this.payload = row; return this; }
  maybeSingle() { return this.run(true); }
  // deno-lint-ignore no-explicit-any
  then(res: any, rej: any) { return this.run(false).then(res, rej); }

  private async run(single: boolean) {
    const rows = (store[this.table] ??= []);
    const matched = rows.filter((r) => this.filters.every((f) => f(r)));
    if (this.op === "insert") {
      rows.push({ created_at: new Date().toISOString(), ...this.payload });
      return { data: null, error: null };
    }
    if (this.op === "update") {
      matched.forEach((r) => Object.assign(r, this.payload));
      return { data: null, error: null };
    }
    if (this.op === "upsert") {
      const i = rows.findIndex((r) => r.base_currency === this.payload.base_currency && r.quote_currency === this.payload.quote_currency);
      if (i >= 0) rows[i] = { ...this.payload }; else rows.push({ ...this.payload });
      return { data: null, error: null };
    }
    if (this.wantCount) return { count: matched.length, data: null, error: null };
    return { data: single ? (matched[0] ?? null) : matched, error: null };
  }
}

export function createClient() {
  return { from: (table: string) => new Query(table) };
}
