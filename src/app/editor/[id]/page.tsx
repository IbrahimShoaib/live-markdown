"use client";

import { useEffect, useLayoutEffect, useState, use, useRef } from "react";
import { useRouter } from "next/navigation";
import type { RealtimeChannel } from "@supabase/supabase-js";
import { createClient } from "@/utils/supabase/client";
import { ArrowLeft, Loader2, Users, Share2 } from "lucide-react";
import debounce from "lodash.debounce";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeHighlight from "rehype-highlight";
import Editor from "react-simple-code-editor";
import Prism from "prismjs";
// Import syntax rules and editor styling theme
import "prismjs/components/prism-markdown";
import "prismjs/themes/prism-tomorrow.css";
import ShareModal, { type Collaborator } from "./ShareModal";
import { shiftCursor } from "./shiftCursor";

type ActiveUser = {
  user_id: string;
  email: string;
  cursor?: number;
  color?: string;
};

// Other people's public documents stay hidden unless a request names the one it
// wants, so that nobody can list them all. See supabase/migrations.
const LINK_HEADER = "x-document-id";

// A write blocked by access rules isn't an error. It just changes no rows.
function saveMessage(rows: unknown[] | null, error: unknown) {
  if (error) return "Error saving";
  return rows?.length ? "Saved ✓" : "Error: no edit access";
}

export default function EditorPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  // Resolve asynchronous route parameter (Next.js 15+)
  const { id } = use(params);

  const router = useRouter();
  const supabase = createClient();

  const [title, setTitle] = useState("Untitled Document");
  const [content, setContent] = useState("");
  const [isLoading, setIsLoading] = useState(true);
  const [saveStatus, setSaveStatus] = useState<string>("");
  const [activeUsers, setActiveUsers] = useState<ActiveUser[]>([]);
  const [isShareModalOpen, setIsShareModalOpen] = useState(false);
  const [isPublic, setIsPublic] = useState(false);
  const [publicAccessLevel, setPublicAccessLevel] = useState<
    "editor" | "viewer" | null
  >(null);
  const [collaborators, setCollaborators] = useState<Collaborator[]>([]);
  const [isOwner, setIsOwner] = useState(false);
  const [isEditable, setIsEditable] = useState(false);
  const [currentUserEmail, setCurrentUserEmail] = useState("");
  const [currentUserId, setCurrentUserId] = useState("");

  const savedTitleRef = useRef("");
  const contentRef = useRef(content);
  const editorPaneRef = useRef<HTMLDivElement>(null);
  const nextSelectionRef = useRef<{ start: number; end: number } | null>(null);
  const channelRef = useRef<RealtimeChannel | null>(null);
  // The newest edit seen so far. Ties are broken by clientId so that everyone
  // settles on the same text.
  const lastUpdateRef = useRef({ ts: 0, clientId: "" });
  const loadedVersionRef = useRef(0);
  const clientIdRef = useRef<string>(Math.random().toString(36).substring(7));

  const editCountRef = useRef(0);
  const savedEditRef = useRef(0);
  const saveSoonRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    let isMounted = true;

    async function initEditor() {
      const { data: sessionData } = await supabase.auth.getSession();
      // Fallback to getUser if session is missing. Nobody signed in is fine:
      // public documents can be viewed without an account.
      const activeUser =
        sessionData?.session?.user ??
        (await supabase.auth.getUser()).data.user;

      // The live channel is private, so it needs to know who is joining
      await supabase.realtime.setAuth();

      // Fetch initial document
      const { data, error } = await supabase
        .from("documents")
        .select("*")
        .eq("id", id)
        .setHeader(LINK_HEADER, id)
        .maybeSingle();

      // The user already left, so don't open a live connection
      if (!isMounted) return;

      if (error || !data) {
        router.push(activeUser ? "/dashboard" : "/login");
        return;
      }

      setTitle(data.title);
      savedTitleRef.current = data.title;
      setContent(data.content || "");
      contentRef.current = data.content || "";
      loadedVersionRef.current = Date.parse(data.updated_at) || 0;
      setIsPublic(data.is_public);
      setPublicAccessLevel(data.public_access_level);
      setIsLoading(false);

      if (activeUser) {
        setIsOwner(data.owner_id === activeUser.id);
        setCurrentUserEmail(activeUser.email || "");
        setCurrentUserId(activeUser.id);

        const canEdit =
          data.owner_id === activeUser.id ||
          (data.is_public && data.public_access_level === "editor");
        setIsEditable(canEdit);
        fetchCollaborators(activeUser.id, canEdit);
      }

      // Generate a stable color via hash
      const generateColor = (str: string) => {
        let hash = 0;
        for (let i = 0; i < str.length; i++)
          hash = str.charCodeAt(i) + ((hash << 5) - hash);
        return `hsl(${hash % 360}, 70%, 50%)`;
      };

      const userProfile: ActiveUser | null = activeUser && {
        user_id: activeUser.id,
        email: activeUser.email || "User",
        color: generateColor(activeUser.id),
      };

      // Clean up any stale channels in cache before creating a new one
      const channelName = `document-${id}`;
      supabase.getChannels().forEach((c) => {
        if (c.topic === `realtime:${channelName}`) {
          supabase.removeChannel(c);
        }
      });

      // Set up Realtime subscriptions (Epic 4)
      const channel = supabase.channel(channelName, {
        config: { private: true },
      });
      channelRef.current = channel;

      channel
        // Handle presence (who's active)
        .on("presence", { event: "sync" }, () => {
          if (!isMounted) return;
          const presenceState = channel.presenceState();
          const users = Object.values(presenceState)
            .flat()
            .map((p) => p as unknown as ActiveUser)
            // Deduplicate same user in multiple tabs
            .reduce((acc, current) => {
              if (!acc.find((u) => u.user_id === current.user_id)) {
                acc.push(current);
              }
              return acc;
            }, [] as ActiveUser[]);
          setActiveUsers(users);
        })
        // Handle fast broadcast of text changes + cursors
        .on("broadcast", { event: "editor-update" }, ({ payload }) => {
          if (!isMounted) return;
          const { clientId, content: newContent, ts } = payload;
          const last = lastUpdateRef.current;
          const isNewer =
            ts > last.ts || (ts === last.ts && clientId > last.clientId);
          if (
            clientId !== clientIdRef.current &&
            newContent !== undefined &&
            isNewer
          ) {
            lastUpdateRef.current = { ts, clientId };

            // Changing the text moves the cursor to the end, so work out where
            // it belongs and put it back after the update.
            const textarea = editorPaneRef.current?.querySelector("textarea");
            if (textarea && textarea === document.activeElement) {
              const { start, end } = nextSelectionRef.current ?? {
                start: textarea.selectionStart,
                end: textarea.selectionEnd,
              };
              const shift = (position: number) =>
                shiftCursor(contentRef.current, newContent, position);
              nextSelectionRef.current = {
                start: shift(start),
                end: shift(end),
              };
            }

            contentRef.current = newContent;
            setContent(newContent);
          }
        })
        // Subscribe and track user presence
        .subscribe((status) => {
          if (status === "SUBSCRIBED" && userProfile) {
            channel.track(userProfile);
          }
        });
    }

    initEditor();

    return () => {
      isMounted = false;
      if (channelRef.current) {
        supabase.removeChannel(channelRef.current);
      }
    };
  }, [id, router, supabase]);

  useLayoutEffect(() => {
    if (!nextSelectionRef.current) return;
    const { start, end } = nextSelectionRef.current;
    nextSelectionRef.current = null;
    editorPaneRef.current
      ?.querySelector("textarea")
      ?.setSelectionRange(start, end);
  }, [content]);

  async function fetchCollaborators(userId?: string, currentCanEdit?: boolean) {
    const { data: collabs } = await supabase
      .from("document_collaborators")
      .select("id, user_id, role")
      .eq("document_id", id);

    if (userId && typeof currentCanEdit === "boolean") {
      const myCollab = collabs?.find((c) => c.user_id === userId);
      if (myCollab && myCollab.role === "editor") {
        setIsEditable(true);
      }
    }

    if (collabs && collabs.length > 0) {
      const userIds = collabs.map((c) => c.user_id);
      const { data: profiles } = await supabase
        .from("profiles")
        .select("id, email")
        .in("id", userIds);

      if (profiles) {
        const enriched = collabs.map((c) => ({
          ...c,
          profiles: profiles.find((p) => p.id === c.user_id) || {
            email: "Unknown",
          },
        }));
        setCollaborators(enriched);
      } else {
        setCollaborators(
          collabs.map((c) => ({ ...c, profiles: { email: "Unknown" } })),
        );
      }
    } else {
      setCollaborators([]);
    }
  }

  async function handleRemoveCollaborator(collabId: string) {
    const { data, error } = await supabase
      .from("document_collaborators")
      .delete()
      .eq("id", collabId)
      .select("id");
    const removed = !error && data.length > 0;
    if (removed) setCollaborators((c) => c.filter((x) => x.id !== collabId));
    return removed;
  }

  // Auto-save 3 seconds after the last keystroke, and at least every 5 seconds
  // while typing (MDL-07). Also save when the user leaves.
  useEffect(() => {
    let queue = Promise.resolve();

    const saveSoon = debounce(
      () => {
        const newContent = contentRef.current;
        const edit = editCountRef.current;
        // One save at a time, so a slow one can't land after a newer one.
        queue = queue
          .then(async () => {
            const { data, error } = await supabase
              .from("documents")
              .update({
                content: newContent,
                updated_at: new Date().toISOString(),
              })
              .eq("id", id)
              .setHeader(LINK_HEADER, id)
              .select("id");

            const saved = !error && data.length > 0;
            if (saved) savedEditRef.current = edit;
            // If more was typed meanwhile, another save is on its way.
            if (!saved || edit === editCountRef.current) {
              setSaveStatus(saveMessage(data, error));
            }
          })
          .catch(() => setSaveStatus("Error saving"));
      },
      3000,
      { maxWait: 5000 },
    );
    saveSoonRef.current = saveSoon;

    /** Saves right away if needed. Returns whether anything was unsaved. */
    function saveNow() {
      if (editCountRef.current === savedEditRef.current) return false;
      saveSoon();
      saveSoon.flush();
      return true;
    }
    function handleVisibilityChange() {
      if (document.visibilityState === "hidden") saveNow();
    }
    // Browsers freeze the page while asking "Leave site?", so this save only
    // goes out if the user stays. Leaving drops what the browser warned about.
    function handleBeforeUnload(e: BeforeUnloadEvent) {
      if (saveNow()) e.preventDefault();
    }

    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("beforeunload", handleBeforeUnload);
      saveNow();
    };
  }, [id, supabase]);

  // Handle live content changes
  function handleContentChange(newContent: string) {
    if (!isEditable) return;
    setContent(newContent);
    contentRef.current = newContent;
    editCountRef.current += 1;
    setSaveStatus("Saving...");
    saveSoonRef.current?.();

    // Broadcast fast text edits directly to connected clients (MDL-13)
    if (channelRef.current && currentUserId) {
      // Always stamp an edit newer than the text it was made on. Relying on the
      // clock alone means edits from a slow clock get ignored.
      const ts = Math.max(
        Date.now(),
        lastUpdateRef.current.ts + 1,
        loadedVersionRef.current + 1,
      );
      lastUpdateRef.current = { ts, clientId: clientIdRef.current };
      channelRef.current.send({
        type: "broadcast",
        event: "editor-update",
        payload: {
          userId: currentUserId,
          clientId: clientIdRef.current,
          content: newContent,
          ts,
        },
      });
    }
  }

  // Handle manual title changes (auto-save on blur or Enter)
  async function handleTitleSave() {
    if (!isEditable) return;
    if (!title.trim() || title === savedTitleRef.current) {
      setTitle(savedTitleRef.current);
      return;
    }
    setSaveStatus("Saving...");
    const { data, error } = await supabase
      .from("documents")
      .update({ title, updated_at: new Date().toISOString() })
      .eq("id", id)
      .setHeader(LINK_HEADER, id)
      .select("id");
    if (data?.length) savedTitleRef.current = title;
    setSaveStatus(saveMessage(data, error));
  }

  if (isLoading) {
    return (
      <div className="h-screen flex items-center justify-center bg-gray-50 dark:bg-gray-950">
        <Loader2 className="w-8 h-8 animate-spin text-gray-400" />
      </div>
    );
  }

  return (
    <div className="h-screen flex flex-col bg-white dark:bg-gray-950 text-gray-900 dark:text-gray-100 overflow-hidden">
      {/* Header */}
      <header className="h-14 border-b border-gray-200 dark:border-gray-800 px-4 flex items-center justify-between shrink-0 bg-white dark:bg-gray-900">
        <div className="flex items-center gap-4 flex-1">
          <button
            onClick={() => router.push("/dashboard")}
            className="p-1.5 text-gray-500 hover:text-gray-900 dark:hover:text-white hover:bg-gray-100 dark:hover:bg-gray-800 rounded-md transition-colors"
            title="Back to Dashboard"
          >
            <ArrowLeft className="w-5 h-5" />
          </button>

          <input
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onBlur={handleTitleSave}
            disabled={!isEditable}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.currentTarget.blur();
              }
            }}
            className="text-lg font-semibold bg-transparent focus:outline-none focus:ring-2 focus:ring-gray-200 dark:focus:ring-gray-700 rounded px-2 py-0.5 truncate w-full max-w-sm disabled:opacity-50"
            placeholder="Document Title"
          />
        </div>

        <div className="flex items-center gap-4">
          <span
            className={`text-sm font-medium min-w-[70px] text-right transition-colors ${
              saveStatus === "Saving..."
                ? "text-gray-400 dark:text-gray-500"
                : saveStatus === "Saved ✓"
                  ? "text-green-600 dark:text-green-500"
                  : saveStatus.includes("Error")
                    ? "text-red-500"
                    : "text-transparent"
            }`}
          >
            {saveStatus}
          </span>
          {/* Real-time Collaboration Avatar/Presence (MDL-14) */}
          <div className="flex items-center -space-x-2">
            {activeUsers.map((u) => (
              <div
                key={u.user_id}
                title={u.email}
                className="w-8 h-8 rounded-full border-2 border-white dark:border-gray-900 flex items-center justify-center text-xs font-semibold text-white shadow-sm"
                style={{ backgroundColor: u.color || "#000" }}
              >
                {u.email.charAt(0).toUpperCase()}
              </div>
            ))}
          </div>
          {/* Share Button (Epic 5) */}
          {isOwner && (
            <button
              onClick={() => setIsShareModalOpen(true)}
              className="ml-2 flex items-center gap-2 bg-blue-600 hover:bg-blue-700 text-white px-3 py-1.5 rounded-lg text-sm font-medium transition-colors"
              title="Share Document"
            >
              <Share2 className="w-4 h-4" />
              Share
            </button>
          )}
        </div>
      </header>

      {/* Split Pane Interface */}
      <div className="flex-1 flex overflow-hidden">
        {/* Editor Pane (Left) */}
        <div
          ref={editorPaneRef}
          className="w-1/2 h-full border-r border-gray-200 dark:border-gray-800 overflow-y-auto bg-gray-50 dark:bg-gray-950 relative"
        >
          {!isEditable && (
            <div className="absolute top-4 right-4 z-10 bg-black/80 text-white text-xs px-2 py-1 rounded">
              View Only
            </div>
          )}
          <Editor
            value={content}
            onValueChange={handleContentChange}
            highlight={(code) =>
              Prism.highlight(code, Prism.languages.markdown, "markdown")
            }
            padding={32}
            disabled={!isEditable}
            className={`min-h-full font-mono text-[15px] leading-relaxed outline-none ${!isEditable ? "opacity-70 cursor-not-allowed" : ""}`}
            style={{
              fontFamily:
                '"Fira Code", "JetBrains Mono", "SFMono-Regular", monospace',
            }}
            textareaClassName="focus:outline-none"
          />
        </div>

        {/* Live Preview Pane (Right) */}
        <div className="w-1/2 h-full overflow-y-auto px-8 py-8 bg-white dark:bg-gray-900 border-l border-gray-200 dark:border-gray-800">
          <div className="prose prose-slate dark:prose-invert max-w-3xl mx-auto prose-pre:bg-gray-900 dark:prose-pre:bg-black w-full">
            <ReactMarkdown
              remarkPlugins={[remarkGfm]}
              rehypePlugins={[rehypeHighlight]}
            >
              {content || "*Start typing to see the auto-updating preview...*"}
            </ReactMarkdown>
          </div>
        </div>
      </div>

      {/* Share Modal */}
      {isOwner && (
        <ShareModal
          documentId={id}
          isOpen={isShareModalOpen}
          onClose={() => setIsShareModalOpen(false)}
          isPublic={isPublic}
          publicAccessLevel={publicAccessLevel}
          onPublicSettingsChange={(pub, lvl) => {
            setIsPublic(pub);
            setPublicAccessLevel(lvl);
          }}
          collaborators={collaborators}
          onCollaboratorAdded={fetchCollaborators}
          onCollaboratorRemoved={handleRemoveCollaborator}
          currentUserEmail={currentUserEmail}
        />
      )}
    </div>
  );
}
