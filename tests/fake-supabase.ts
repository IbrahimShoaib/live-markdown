import { vi } from "vitest";

/**
 * An in-memory stand-in for the Supabase client. It copies the behaviours the
 * app depends on and can get wrong:
 * - A write blocked by row level security is NOT an error. It matches 0 rows.
 * - Writes only return the affected rows when `.select()` is chained.
 * - Asking for a channel that already exists returns the same one.
 * - Other people's public documents are hidden unless the request names them,
 *   and only the profiles of people you share documents with are readable.
 * - Text is saved with functions, and can't be written directly.
 * - Live messages reach everyone else on the channel, but not the sender.
 */

type Row = Record<string, unknown>;
type DbError = { message: string; code?: string };
type Reply = { data: unknown; error: DbError | null };
type User = { id: string; email: string };
type Broadcast = { event: string; payload: Record<string, unknown> };
type Handler = (message: Broadcast) => void;

export const me: User = { id: "me", email: "me@x.com" };
export const bob: User = { id: "bob", email: "bob@x.com" };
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
      document_updates: [] as Row[],
    } as Record<string, Row[]>,
    nextUpdateId: 1,
    /** Every write that reached the database, in order. */
    writes: [] as { table: string; op: string; values?: Row }[],
    /** Every request this browser waited for, in order. */
    requests: [] as string[],
    /** Every broadcast this browser sent. */
    sent: [] as Broadcast[],
    channels: [] as FakeChannel[],
    /** Everyone's channels, including other people's browsers. */
    allChannels: [] as FakeChannel[],
    /** Simulates live messages going missing. */
    dropMessages: false,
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

const denied = { message: "permission denied", code: "42501" };

/** The database functions that store text. See supabase/migrations. */
async function callFunction(
  user: User | null,
  name: string,
  args: Record<string, unknown>,
): Promise<Reply> {
  const { tables } = backend;
  await wait(backend.writeDelay);
  if (backend.writeError) return { data: null, error: backend.writeError };

  const id = args.doc_id;
  const document = tables.documents.find((row) => row.id === id);
  const canEdit =
    !!user &&
    !!document &&
    !backend.blockWrites &&
    (document.owner_id === user.id ||
      (document.is_public && document.public_access_level === "editor") ||
      tables.document_collaborators.some(
        (share) =>
          share.document_id === id &&
          share.user_id === user.id &&
          share.role === "editor",
      ));
  if (!canEdit) return { data: null, error: denied };

  const add = (data: unknown) => {
    const row = { id: backend.nextUpdateId++, document_id: id, data };
    tables.document_updates.push(row);
    return row.id;
  };
  const started = tables.document_updates.some((row) => row.document_id === id);

  if (name === "start_document") {
    if (!started) add(args.update_data);
    return { data: !started, error: null };
  }
  if (name === "save_document") {
    if (!started) return { data: null, error: { message: "not started" } };
    document.content = args.full_text;
    backend.writes.push({
      table: "documents",
      op: "save",
      values: { content: args.full_text },
    });
    return { data: add(args.update_data), error: null };
  }
  const ids = args.update_ids as number[];
  const old = tables.document_updates.filter((row) =>
    ids.includes(row.id as number),
  );
  if (old.length !== ids.length) return { data: false, error: null };
  tables.document_updates = tables.document_updates.filter(
    (row) => !old.includes(row),
  );
  add(args.merged_data);
  return { data: true, error: null };
}

class Query implements PromiseLike<Reply> {
  private op = "select";
  private values?: Row;
  private filters: ((row: Row) => boolean)[] = [];
  private returning = false;
  private one: "single" | "maybeSingle" | null = null;
  private link?: string;
  private columns = "";
  private max = Infinity;

  constructor(
    private table: string,
    private user: User | null,
    private onRequest: (name: string) => void,
  ) {}

  select(columns = "*") {
    this.returning = true;
    this.columns = columns;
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
  gt(column: string, value: number) {
    this.filters.push((row) => (row[column] as number) > value);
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
  limit(max: number, options?: { referencedTable?: string }) {
    if (!options?.referencedTable) this.max = max;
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
    const userId = this.user?.id;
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
    this.onRequest(`${op} ${table}`);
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
      return this.reply(rows.slice(0, this.max).map((row) => this.embed(row)));
    }
    if (table === "documents" && values && "content" in values) {
      return { data: null, error: denied };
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

  /** Adds rows from other tables, for `select("*, other_table(...)")`. */
  private embed(row: Row) {
    const others = [...this.columns.matchAll(/(\w+)\(/g)].map(([, name]) => [
      name,
      backend.tables[name].filter((other) => other.document_id === row.id),
    ]);
    return { ...row, ...Object.fromEntries(others) };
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
  status: "closed" | "joined" | "errored" = "closed";
  track = vi.fn();
  private handlers: Record<string, Handler> = {};
  private onStatus: (status: string) => void = () => {};

  constructor(
    public topic: string,
    public isPrivate: boolean,
    private mine: boolean,
  ) {}

  on(type: string, _filter: unknown, handler: Handler) {
    this.handlers[type] = handler;
    return this;
  }
  subscribe(callback: (status: string) => void) {
    if (this.status === "closed") {
      this.onStatus = callback;
      this.reconnect();
    }
    return this;
  }
  presenceState() {
    return {};
  }
  async send(message: Broadcast) {
    if (this.status !== "joined") throw new Error("Sent while disconnected");
    if (this.mine) backend.sent.push(message);
    if (backend.dropMessages) return "ok";
    // Everything arrives as JSON
    const copy = JSON.parse(JSON.stringify(message)) as Broadcast;
    backend.allChannels
      .filter((channel) => channel !== this && channel.topic === this.topic)
      .forEach((channel) => channel.receive(copy));
    return "ok";
  }
  private receive(message: Broadcast) {
    if (this.status === "joined") this.handlers.broadcast?.(message);
  }
  /** Simulates the connection dropping, and coming back. */
  disconnect() {
    this.status = "errored";
    this.onStatus("CHANNEL_ERROR");
  }
  reconnect() {
    this.status = "joined";
    this.onStatus("SUBSCRIBED");
  }
}

/** One person's browser. Everyone shares the same backend. */
function createClient(getUser: () => User | null, mine: boolean) {
  const myChannels = () =>
    backend.allChannels.filter((channel) => owners.get(channel) === fake);

  const onRequest = (name: string) => {
    if (mine) backend.requests.push(name);
  };

  const fake = {
    auth: {
      getSession: async () => {
        const user = getUser();
        return { data: { session: user ? { user } : null } };
      },
      getUser: async () => {
        onRequest("get user");
        return { data: { user: getUser() } };
      },
      signUp: async () => ({ data: backend.signUp, error: null }),
      signInWithPassword: async () => ({ data: {}, error: null }),
      signOut: async () => ({ error: null }),
    },
    from: (table: string) => new Query(table, getUser(), onRequest),
    getChannels: myChannels,
    realtime: { setAuth: vi.fn(async () => {}) },
    rpc: async (name: string, args: Record<string, unknown>) => {
      onRequest(name);
      if (name !== "find_user_by_email") {
        return callFunction(getUser(), name, args);
      }
      if (backend.readError) return { data: null, error: backend.readError };
      const email = String(args.lookup_email).trim().toLowerCase();
      const match = backend.tables.profiles.find((row) => row.email === email);
      return { data: match?.id ?? null, error: null };
    },
    channel: (name: string, options?: { config?: { private?: boolean } }) => {
      const topic = `realtime:${name}`;
      const existing = myChannels().find((c) => c.topic === topic);
      if (existing) return existing;
      const isPrivate = !!options?.config?.private;
      const channel = new FakeChannel(topic, isPrivate, mine);
      owners.set(channel, fake);
      backend.allChannels.push(channel);
      if (mine) backend.channels = myChannels();
      return channel;
    },
    removeChannel: async (channel: FakeChannel) => {
      channel.status = "closed";
      backend.allChannels = backend.allChannels.filter((c) => c !== channel);
      if (mine) backend.channels = myChannels();
      return "ok";
    },
  };
  return fake;
}

const owners = new WeakMap<FakeChannel, unknown>();

/** The browser that the page under test runs in. */
export const client = createClient(() => backend.user, true);
/** Someone else's browser. */
export const createOtherClient = (user: User | null) =>
  createClient(() => user, false);
