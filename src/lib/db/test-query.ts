import { type SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { vi } from "vitest";

export function querySql(query: SQL) {
  return new PgDialect().sqlToQuery(query);
}

/** Fixture rows for a Drizzle query, with SQL predicates available to test. */
export function stubRows(read: (where?: SQL, limit?: number) => unknown[]) {
  let where: SQL | undefined;
  let limit: number | undefined;
  const rows = () => read(where, limit);
  const join = vi.fn<(table: unknown, conditions?: SQL) => unknown>();
  const query = {
    where: vi.fn((predicate: SQL) => { where = predicate; return query; }),
    limit: vi.fn((count: number) => { limit = count; return query; }),
    for: vi.fn(() => query),
    orderBy: vi.fn(() => query),
    innerJoin: join,
    then: (resolve: (value: unknown[]) => unknown) => Promise.resolve(rows()).then(resolve),
  };
  join.mockReturnValue(query);
  return query;
}

/** Captures update patches and lets the fixture expose the resulting row. */
export function stubUpdate(apply: (patch: Record<string, unknown>) => unknown[]) {
  return vi.fn((patch: Record<string, unknown>) => ({
    where: () => {
      const result = Promise.resolve(apply(patch));
      return Object.assign(result, { returning: () => result });
    },
  }));
}
