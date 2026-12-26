import type { RealtimeChannel, SupabaseClient } from "@supabase/supabase-js";
import {
  Awareness,
  applyAwarenessUpdate,
  encodeAwarenessUpdate,
  removeAwarenessStates,
} from "y-protocols/awareness";
import * as Y from "yjs";

export type ActiveUser = { user_id: string; email: string; color?: string };
export type StoredUpdate = { id: number; data: string };

type Options = {
  canEdit: boolean;
  /** Nobody signed in is fine: public documents can be viewed by anyone. */
  person: { id: string; email: string } | null;
  onSaveStatus: (status: string) => void;
  onPeople: (people: ActiveUser[]) => void;
};

/** What browsers send each other. Binary data travels as base64. */
type Message = {
  /** New edits. */
  update?: string;
  /** Where the sender's cursor is. */
  cursor?: string;
  /** Sent on joining: the edits the sender has, so others can send the rest. */
  have?: string;
  /** The sender saved something too big to send. */
  saved?: boolean;
};

// Other people's public documents stay hidden unless a request names the one it
// wants, so that nobody can list them all. See supabase/migrations.
export const LINK_HEADER = "x-document-id";
/** Rows to ask for at once. Supabase returns at most 1000. */
export const PAGE_SIZE = 500;

const SAVE_AFTER_PAUSE = 3000;
const SAVE_AT_LEAST_EVERY = 5000;
const RETRY_SAVE_AFTER = 5000;
const MERGE_WHEN_STORED = 100;
const CATCH_UP_EVERY = 30_000;
/** Supabase's Free plan refuses live messages over 256 KB. */
const MAX_MESSAGE_LENGTH = 200_000;
/** Marks changes that came from someone else, so they aren't sent back. */
const REMOTE = "remote";

function encode(bytes: Uint8Array) {
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(text);
}

const decode = (text: string) =>
  Uint8Array.from(atob(text), (character) => character.charCodeAt(0));

/**
 * Turns a document's plain text into its first update. The fixed client ID makes
 * the result the same in every browser, so a viewer who converted the text on
 * their own can still follow the edits that are made on top of it.
 */
function convert(content: string) {
  const doc = new Y.Doc();
  doc.clientID = 1;
  // The editor counts every line ending as one character
  doc.getText("content").insert(0, content.replace(/\r\n?/g, "\n"));
  return Y.encodeStateAsUpdate(doc);
}

function colorFor(id: string) {
  let hash = 0;
  for (let i = 0; i < id.length; i++) {
    hash = id.charCodeAt(i) + ((hash << 5) - hash);
  }
  return hash % 360;
}

/**
 * A document that several people can type in at once.
 *
 * Edits go to other browsers over a live channel, and to the database a few
 * seconds later. Yjs combines them, in any order and any number of times. Live
 * messages can get lost, so the database is what everyone catches up from.
 */
export class LiveDocument {
  readonly doc = new Y.Doc();
  readonly text = this.doc.getText("content");
  readonly awareness = new Awareness(this.doc);

  private channel: RealtimeChannel | null = null;
  private isConnected = false;
  private isDestroyed = false;
  private connections = 1;

  private firstUpdate: Uint8Array | null = null;
  private lastStoredId = 0;
  private storedIds = new Set<number>();

  private unsent: Uint8Array[] = [];
  private cursorMoved = false;
  private lastSentAt = 0;
  private sendTimer?: ReturnType<typeof setTimeout>;

  private unsaved: Uint8Array[] = [];
  private unsavedSince?: number;
  private announceSave = false;
  private saveTimer?: ReturnType<typeof setTimeout>;
  private saving = Promise.resolve();

  private catchUpTimer?: ReturnType<typeof setInterval>;
  private gapTimer?: ReturnType<typeof setTimeout>;

  constructor(
    private supabase: SupabaseClient,
    private id: string,
    private options: Options,
  ) {
    const { canEdit, person } = options;
    if (canEdit && person) {
      const hue = colorFor(person.id);
      this.awareness.setLocalStateField("user", {
        name: person.email.split("@")[0],
        color: `hsl(${hue}, 70%, 50%)`,
        colorLight: `hsla(${hue}, 70%, 50%, 0.25)`,
      });
    } else {
      this.awareness.setLocalState(null);
    }

    this.doc.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin === REMOTE) return;
      this.unsent.push(update);
      this.unsaved.push(update);
      options.onSaveStatus("Saving...");
      this.sendSoon();
      this.saveSoon();
    });
    this.awareness.on("update", (_changes: unknown, origin: unknown) => {
      if (origin !== "local") return;
      this.cursorMoved = true;
      this.sendSoon();
    });
  }

  get hasUnsavedEdits() {
    return this.unsaved.length > 0;
  }

  /**
   * Shows the stored document and goes live. `content` is only used if the
   * document has no stored updates yet. Resolves to false if that failed.
   */
  async open(stored: StoredUpdate[], content: string) {
    if (stored.length) {
      this.applyStored(stored);
      if (stored.length >= PAGE_SIZE && !(await this.catchUp())) return false;
    } else {
      this.firstUpdate = convert(content);
      if (!this.options.canEdit) {
        this.apply(this.firstUpdate);
      } else if (content && !(await this.start())) {
        return false;
      }
    }
    if (!this.isDestroyed) this.connect();
    return true;
  }

  destroy() {
    void this.save();
    removeAwarenessStates(this.awareness, [this.doc.clientID], "local");
    this.send();
    this.isDestroyed = true;
    this.isConnected = false;
    clearTimeout(this.sendTimer);
    clearTimeout(this.gapTimer);
    clearInterval(this.catchUpTimer);
    if (this.channel) void this.supabase.removeChannel(this.channel);
    this.doc.destroy();
  }

  // --- Live channel --------------------------------------------------------

  private connect() {
    const name = `document-${this.id}`;
    // Asking for a channel that already exists returns the old one
    for (const channel of this.supabase.getChannels()) {
      if (channel.topic === `realtime:${name}`) {
        void this.supabase.removeChannel(channel);
      }
    }

    const channel = this.supabase.channel(name, { config: { private: true } });
    this.channel = channel;
    channel
      .on("presence", { event: "sync" }, () => {
        const people = Object.values(channel.presenceState())
          .flat()
          .map((presence) => presence as unknown as ActiveUser);
        this.connections = people.length;
        // Someone can be here in several tabs
        const unique = new Map(people.map((user) => [user.user_id, user]));
        this.options.onPeople([...unique.values()]);
      })
      .on("broadcast", { event: "sync" }, ({ payload }) =>
        this.receive(payload as Message),
      )
      // Also called after every reconnection
      .subscribe((status) => {
        this.isConnected = status === "SUBSCRIBED";
        if (this.isConnected) this.joined();
      });

    this.catchUpTimer = setInterval(() => this.catchUp(), CATCH_UP_EVERY);
  }

  private joined() {
    const { canEdit, person } = this.options;
    if (person) {
      void this.channel?.track({
        user_id: person.id,
        email: person.email || "User",
        color: `hsl(${colorFor(person.id)}, 70%, 50%)`,
      });
    }
    if (canEdit) {
      this.broadcast({ have: encode(Y.encodeStateVector(this.doc)) });
      this.cursorMoved = true;
      this.send();
    }
    void this.catchUp();
  }

  private broadcast(payload: Message) {
    void this.channel?.send({ type: "broadcast", event: "sync", payload });
  }

  /** Puts edits in a message, or saves them for others to load if too big. */
  private messageFor(update: Uint8Array): Message {
    const encoded = encode(update);
    if (encoded.length <= MAX_MESSAGE_LENGTH) return { update: encoded };
    this.announceSave = true;
    void this.save();
    return {};
  }

  private receive({ update, cursor, have, saved }: Message) {
    if (update) {
      this.apply(decode(update));
      this.closeGap();
    }
    if (cursor) applyAwarenessUpdate(this.awareness, decode(cursor), REMOTE);
    if (saved) void this.catchUp();
    if (have && this.options.canEdit) {
      const missing = Y.encodeStateAsUpdate(this.doc, decode(have));
      this.broadcast({ ...this.messageFor(missing), cursor: this.myCursor() });
    }
  }

  private myCursor() {
    const { awareness, doc } = this;
    return encode(encodeAwarenessUpdate(awareness, [doc.clientID]));
  }

  /**
   * Every message counts once for each person here, and Supabase's Free plan
   * allows 100 a second. This keeps a document where everyone types at once to
   * about half of that.
   */
  private get sendGap() {
    return Math.max(80, 20 * this.connections ** 2);
  }

  private sendSoon() {
    if (this.sendTimer || this.isDestroyed) return;
    const wait = Math.max(0, this.lastSentAt + this.sendGap - Date.now());
    this.sendTimer = setTimeout(() => this.send(), wait);
  }

  private send() {
    clearTimeout(this.sendTimer);
    this.sendTimer = undefined;
    // While disconnected, edits wait here until the channel is back
    if (!this.isConnected || !this.options.canEdit) return;

    let message: Message = {};
    if (this.unsent.length) {
      message = this.messageFor(Y.mergeUpdates(this.unsent));
      this.unsent = [];
    }
    if (this.cursorMoved) message.cursor = this.myCursor();
    this.cursorMoved = false;
    if (!Object.keys(message).length) return;
    this.lastSentAt = Date.now();
    this.broadcast(message);
  }

  // --- Database ------------------------------------------------------------

  private apply(update: Uint8Array) {
    Y.applyUpdate(this.doc, update, REMOTE);
  }

  private applyStored(rows: StoredUpdate[]) {
    this.doc.transact(() => {
      for (const row of rows) this.apply(decode(row.data));
    }, REMOTE);
    for (const row of rows) this.storedIds.add(row.id);
    this.lastStoredId = rows.at(-1)?.id ?? this.lastStoredId;
  }

  /** Loads the edits stored since last time. Resolves to false if it failed. */
  private async catchUp(): Promise<boolean> {
    const { data, error } = await this.supabase
      .from("document_updates")
      .select("id, data")
      .eq("document_id", this.id)
      .gt("id", this.lastStoredId)
      .order("id")
      .limit(PAGE_SIZE)
      .setHeader(LINK_HEADER, this.id);
    if (error) return false;
    if (this.isDestroyed) return true;
    this.applyStored(data);
    if (data.length === PAGE_SIZE) return this.catchUp();
    if (this.options.canEdit && this.storedIds.size >= MERGE_WHEN_STORED) {
      await this.merge();
    }
    return true;
  }

  /** Yjs holds back edits that build on ones we never got. Go and get those. */
  private closeGap(triesLeft = 5) {
    const isMissingEdits = () =>
      this.doc.store.pendingStructs || this.doc.store.pendingDs;
    if (this.gapTimer || !triesLeft || !isMissingEdits()) return;
    // Whoever made them saves within a few seconds
    this.gapTimer = setTimeout(async () => {
      await this.catchUp();
      this.gapTimer = undefined;
      if (!this.isDestroyed) this.closeGap(triesLeft - 1);
    }, 1500);
  }

  /** Swaps the stored updates for one, so the document stays quick to open. */
  private async merge() {
    const { error } = await this.supabase.rpc("merge_document_updates", {
      doc_id: this.id,
      update_ids: [...this.storedIds],
      merged_data: encode(Y.encodeStateAsUpdate(this.doc)),
    });
    // If someone else merged them first, those rows are gone as well
    if (!error) this.storedIds.clear();
  }

  /** Stores the converted text, unless someone else did that first. */
  private async start() {
    if (!this.firstUpdate) return true;
    const { data: isFirst, error } = await this.supabase.rpc("start_document", {
      doc_id: this.id,
      update_data: encode(this.firstUpdate),
    });
    if (error) {
      this.saveFailed(error);
      return false;
    }
    if (isFirst) this.apply(this.firstUpdate);
    else if (!(await this.catchUp())) return false;
    this.firstUpdate = null;
    return true;
  }

  /** Saves after a pause in typing, and regularly while typing (MDL-07). */
  private saveSoon() {
    const now = Date.now();
    this.unsavedSince ??= now;
    const latest = this.unsavedSince + SAVE_AT_LEAST_EVERY - now;
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(
      () => this.save(),
      Math.max(0, Math.min(SAVE_AFTER_PAUSE, latest)),
    );
  }

  /** Saves right away if needed, one save at a time. */
  save() {
    clearTimeout(this.saveTimer);
    this.unsavedSince = undefined;
    this.saving = this.saving.then(() => this.store());
    return this.saving;
  }

  private async store() {
    const count = this.unsaved.length;
    if (!count || !(await this.start())) return;

    const { error } = await this.supabase.rpc("save_document", {
      doc_id: this.id,
      update_data: encode(Y.mergeUpdates(this.unsaved.slice(0, count))),
      // A copy for reading. It can briefly miss what others are typing.
      full_text: this.text.toString(),
    });
    if (error) return this.saveFailed(error);

    this.unsaved.splice(0, count);
    if (this.announceSave && this.isConnected) {
      this.announceSave = false;
      this.broadcast({ saved: true });
    }
    // If more was typed meanwhile, another save is on its way
    if (!this.unsaved.length) this.options.onSaveStatus("Saved ✓");
  }

  private saveFailed({ code }: { code?: string }) {
    if (code === "42501") {
      this.options.onSaveStatus("Error: no edit access");
      return;
    }
    this.options.onSaveStatus("Error saving");
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.save(), RETRY_SAVE_AFTER);
  }
}
