import { vi } from "vitest";

/**
 * An in-memory stand-in for the Supabase client. It copies the behaviours the
 * app depends on and can get wrong:
 * - A write blocked by row level security is NOT an error. It matches 0 rows.
 * - Writes only return the affected rows when `.select()` is chained.
 * - Asking for a channel that already exists returns the same one.
 * - Other people's public documents are hidden unless the request names them,
 *   and only the profiles of people you share documents with are readable.
 */

type Row = Record<string, unknown>;
type DbError = { message: string; code?: string };
type Reply = { data: unknown; error: DbError | null };
type User = { id: string; email: string };
type Broadcast = { payload: Record<string, unknown> };
type Handler = (message: Broadcast) => void;

export const me: User = { id: "me", email: "me@x.com" };
export const router = { push: vi.fn(), refresh: vi.fn() };

function initialState() {
  return {
    user: me as User | null,
    signUp: { session: null as { user: User } | null },
    /** Simulates row level security refusing updates and deletes. */
    blockWrites: false,
    publicDocsNeedLink: true,
    /** Simulates updates and deletes failing outright, e.g. no network. */
    writeError: null as DbError | null,
    readError: null as DbError | null,
    readDelay: 0,
    writeDelay: 0,
    tables: {
      documents: [
        {
          id: "d1",
          owner_id: me.id,
          title: "Doc",
          content: "hello",
          is_public: false,
          public_access_level: null,
          updated_at: "2026-01-01T00:00:00.000Z",
        },
      ] as Row[],
      profiles: [{ id: "bob", email: "bob@x.com" }] as Row[],
      document_collaborators: [] as Row[],
    } as Record<string, Row[]>,
    /** Every write that reached the database, in order. */
    writes: [] as { table: string; op: string; values?: Row }[],
    /** Every broadcast this browser sent. */
    sent: [] as Broadcast[],
    channels: [] as FakeChannel[],
  };
}

export let backend = initialState();

export function resetBackend() {
  backend = initialState();
  router.push.mockClear();
  router.refresh.mockClear();
  client.realtime.setAuth.mockClear();
}

const wait = (ms: number) =>
  ms ? new Promise((resolve) => setTimeout(resolve, ms)) : undefined;

/** Parses the PostgREST `or` syntax the app uses: `a.eq.1,b.in.(2,3)`. */
function parseOr(expression: string) {
  const tests = [...expression.matchAll(/(\w+)\.(eq|in)\.(\([^)]*\)|[^,]+)/g)];
  return (row: Row) =>
    tests.some(([, column, op, value]) =>
      op === "eq"
        ? row[column] === value
        : value.slice(1, -1).split(",").includes(String(row[column])),
    );
}

class Query implements PromiseLike<Reply> {
  private op = "select";
  private values?: Row;
  private filters: ((row: Row) => boolean)[] = [];
  private returning = false;
  private one: "single" | "maybeSingle" | null = null;
  private link?: string;

  constructor(private table: string) {}

  select() {
    this.returning = true;
    return this;
  }
  insert(values: Row) {
    this.op = "insert";
    this.values = values;
    return this;
  }
  update(values: Row) {
    this.op = "update";
    this.values = values;
    return this;
  }
  delete() {
    this.op = "delete";
    return this;
  }
  eq(column: string, value: unknown) {
    this.filters.push((row) => row[column] === value);
    return this;
  }
  in(column: string, values: unknown[]) {
    this.filters.push((row) => values.includes(row[column]));
    return this;
  }
  or(expression: string) {
    this.filters.push(parseOr(expression));
    return this;
  }
  order() {
    return this;
  }
  setHeader(name: string, value: string) {
    if (name === "x-document-id") this.link = value;
    return this;
  }
  single() {
    this.one = "single";
    return this;
  }
  maybeSingle() {
    this.one = "maybeSingle";
    return this;
  }

  /** The database's read rules, for the cases the app has to handle. */
  private canRead(row: Row) {
    const userId = backend.user?.id;
    const shares = backend.tables.document_collaborators;
    if (this.table === "profiles") {
      return row.id === userId || shares.some((s) => s.user_id === row.id);
    }
    if (this.table === "documents" && row.is_public) {
      return (
        !backend.publicDocsNeedLink ||
        row.id === this.link ||
        (!!userId && row.owner_id === userId) ||
        shares.some((s) => s.document_id === row.id && s.user_id === userId)
      );
    }
    return true;
  }

  private async run() {
    const { table, op, values } = this;
    await wait(op === "select" ? backend.readDelay : backend.writeDelay);

    if (op === "insert") {
      const row = { id: `new-${backend.writes.length}`, ...values };
      backend.tables[table].push(row);
      backend.writes.push({ table, op, values });
      return this.reply([row]);
    }

    const rows = backend.tables[table].filter(
      (row) =>
        this.canRead(row) && this.filters.every((matches) => matches(row)),
    );
    if (op === "select") {
      if (backend.readError) return { data: null, error: backend.readError };
      return this.reply(rows);
    }
    if (backend.writeError) return { data: null, error: backend.writeError };
    if (backend.blockWrites) return this.reply([]);

    backend.writes.push({ table, op, values });
    if (op === "update") rows.forEach((row) => Object.assign(row, values));
    if (op === "delete") {
      backend.tables[table] = backend.tables[table].filter(
        (row) => !rows.includes(row),
      );
    }
    return this.reply(rows);
  }

  private reply(rows: Row[]) {
    if (!this.returning) return { data: null, error: null };
    if (!this.one) return { data: rows, error: null };
    if (!rows.length && this.one === "single")
      return { data: null, error: { message: "no rows" } };
    return { data: rows[0] ?? null, error: null };
  }

  then: Promise<Reply>["then"] = (onFulfilled, onRejected) =>
    this.run().then(onFulfilled, onRejected);
}

class FakeChannel {
  status: "closed" | "joined" = "closed";
  track = vi.fn();
  private handlers: Record<string, Handler> = {};

  constructor(
    public topic: string,
    public isPrivate: boolean,
  ) {}

  on(type: string, _filter: unknown, handler: Handler) {
    this.handlers[type] = handler;
    return this;
  }
  subscribe(callback: (status: string) => void) {
    if (this.status === "closed") {
      this.status = "joined";
      callback("SUBSCRIBED");
    }
    return this;
  }
  presenceState() {
    return {};
  }
  send(message: Broadcast) {
    backend.sent.push(message);
  }
  /** Delivers a broadcast from another browser. */
  receive(payload: Record<string, unknown>) {
    if (this.status === "joined") this.handlers.broadcast?.({ payload });
  }
}

export const client = {
  auth: {
    getSession: async () => ({
      data: { session: backend.user ? { user: backend.user } : null },
    }),
    getUser: async () => ({ data: { user: backend.user } }),
    signUp: async () => ({ data: backend.signUp, error: null }),
    signInWithPassword: async () => ({ data: {}, error: null }),
    signOut: async () => ({ error: null }),
  },
  from: (table: string) => new Query(table),
  getChannels: () => backend.channels,
  realtime: { setAuth: vi.fn(async () => {}) },
  rpc: async (name: string, args: { lookup_email: string }) => {
    if (name !== "find_user_by_email") throw new Error(`Unknown rpc ${name}`);
    if (backend.readError) return { data: null, error: backend.readError };
    const match = backend.tables.profiles.find(
      (row) => row.email === args.lookup_email.trim().toLowerCase(),
    );
    return { data: match?.id ?? null, error: null };
  },
  channel: (name: string, options?: { config?: { private?: boolean } }) => {
    const topic = `realtime:${name}`;
    const existing = backend.channels.find((c) => c.topic === topic);
    if (existing) return existing;
    const channel = new FakeChannel(topic, !!options?.config?.private);
    backend.channels.push(channel);
    return channel;
  },
  removeChannel: async (channel: FakeChannel) => {
    channel.status = "closed";
    backend.channels = backend.channels.filter((c) => c !== channel);
    return "ok";
  },
};
