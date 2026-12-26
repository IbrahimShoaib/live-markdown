import http from "node:http";
import { makeDocument } from "./documents.mjs";

// A stand-in for Supabase, so measuring never touches real data. The database
// and sign-in are a local web server. Live messages are passed between browsers
// by Playwright.

export const PORT = 54321;

/** How long the fake backend takes to answer, in milliseconds. */
export const delay = { database: 0, live: 0 };
export const sent = { messages: 0, bytes: 0 };

export const people = ["a", "b"].map((letter) => ({
  id: `${letter.repeat(8)}-0000-4000-8000-000000000000`,
  email: `${letter}@test.local`,
  aud: "authenticated",
  role: "authenticated",
}));

const documents = new Map();
let updates = [];
let nextUpdateId = 1;

/** Creates a document that anyone can edit. `content` can also be a size. */
export function addDocument(content) {
  const id = `${String(documents.size + 1).padStart(8, "0")}-0000-4000-8000-000000000000`;
  documents.set(id, {
    id,
    owner_id: people[0].id,
    title: "Test document",
    content: typeof content === "number" ? makeDocument(content) : content,
    is_public: true,
    public_access_level: "editor",
    updated_at: "2026-01-01T00:00:00Z",
  });
  return id;
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const encode = (value) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");

/** The cookie that @supabase/ssr reads the signed-in person from. */
export function sessionCookie(person) {
  const expires_at = Math.floor(Date.now() / 1000) + 86400;
  const token = { sub: person.id, exp: expires_at, role: "authenticated" };
  const session = {
    access_token: `${encode({ alg: "HS256", typ: "JWT" })}.${encode(token)}.c2ln`,
    refresh_token: "refresh",
    token_type: "bearer",
    expires_in: 86400,
    expires_at,
    user: person,
  };
  return {
    name: "sb-localhost-auth-token",
    value: `base64-${encode(session)}`,
    domain: "localhost",
    path: "/",
  };
}

const updatesOf = (id) => updates.filter((row) => row.document_id === id);

/** The database functions that store text. See supabase/migrations. */
function callFunction(name, args) {
  const id = args.doc_id;
  const add = (data) => {
    const row = { id: nextUpdateId++, document_id: id, data };
    updates.push(row);
    return row.id;
  };
  if (name === "start_document") {
    if (updatesOf(id).length) return false;
    add(args.update_data);
    return true;
  }
  if (name === "save_document") {
    documents.get(id).content = args.full_text;
    return add(args.update_data);
  }
  if (name === "merge_document_updates") {
    updates = updates.filter((row) => !args.update_ids.includes(row.id));
    add(args.merged_data);
    return true;
  }
  return null;
}

function answer(request, url, body) {
  if (url.pathname === "/auth/v1/user") {
    const token = request.headers.authorization.split(".")[1];
    const { sub } = JSON.parse(Buffer.from(token, "base64url"));
    return people.find((person) => person.id === sub);
  }
  if (url.pathname === "/rest/v1/documents") {
    const id = url.searchParams.get("id")?.replace("eq.", "");
    if (!id) {
      return [...documents.values()].map((document) => ({
        id: document.id,
        title: document.title,
        updated_at: document.updated_at,
        owner_id: document.owner_id,
        document_collaborators: [],
      }));
    }
    if (request.method === "PATCH") {
      Object.assign(documents.get(id), JSON.parse(body));
    }
    const embedded = {
      document_updates: updatesOf(id),
      document_collaborators: [],
    };
    return [{ ...documents.get(id), ...embedded }];
  }
  if (url.pathname === "/rest/v1/document_updates") {
    const filter = (name) => url.searchParams.get(name).split(".")[1];
    return updatesOf(filter("document_id")).filter(
      (row) => row.id > Number(filter("id")),
    );
  }
  if (url.pathname.startsWith("/rest/v1/rpc/")) {
    return callFunction(url.pathname.split("/").at(-1), JSON.parse(body));
  }
  return [];
}

export function startBackend() {
  const server = http.createServer(async (request, response) => {
    const headers = {
      "access-control-allow-origin": request.headers.origin ?? "*",
      "access-control-allow-headers":
        request.headers["access-control-request-headers"] ?? "*",
      "access-control-allow-methods": "*",
      "access-control-max-age": "600",
      "content-type": "application/json",
    };
    if (request.method === "OPTIONS") {
      return response.writeHead(204, headers).end();
    }
    let body = "";
    for await (const chunk of request) body += chunk;
    await wait(delay.database);
    const url = new URL(request.url, "http://localhost");
    response
      .writeHead(200, headers)
      .end(JSON.stringify(answer(request, url, body)));
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(PORT, () => resolve(server));
  });
}

const listeners = new Map();

/**
 * Speaks the Supabase Realtime protocol to one browser. Text messages are
 * [joinRef, ref, topic, event, payload]. Broadcasts are binary, see
 * @supabase/realtime-js/dist/module/lib/serializer.js.
 */
export function connectLive(socket) {
  socket.onMessage(async (message) => {
    if (delay.live) await wait(delay.live);

    if (typeof message === "string") {
      const [joinRef, ref, topic, event] = JSON.parse(message);
      if (!listeners.has(topic)) listeners.set(topic, new Set());
      if (event === "phx_join") listeners.get(topic).add(socket);
      if (event === "phx_leave") listeners.get(topic).delete(socket);
      const reply = { status: "ok", response: {} };
      socket.send(JSON.stringify([joinRef, ref, topic, "phx_reply", reply]));
      return;
    }

    sent.messages += 1;
    sent.bytes += message.length;
    const [, joinRefSize, refSize, topicSize, eventSize, metaSize, encoding] =
      message;
    const topicStart = 7 + joinRefSize + refSize;
    const eventStart = topicStart + topicSize;
    const metaStart = eventStart + eventSize;
    const topic = message.subarray(topicStart, eventStart);
    const forwarded = Buffer.concat([
      Buffer.from([4, topicSize, eventSize, 0, encoding]),
      topic,
      message.subarray(eventStart, metaStart),
      message.subarray(metaStart + metaSize),
    ]);
    for (const peer of listeners.get(topic.toString()) ?? []) {
      if (peer !== socket) peer.send(forwarded);
    }
  });
  socket.onClose(() => listeners.forEach((sockets) => sockets.delete(socket)));
}
