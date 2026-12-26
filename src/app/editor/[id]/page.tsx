"use client";

import { useEffect, useState, use, useRef } from "react";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { createClient } from "@/utils/supabase/client";
import { ArrowLeft, Loader2, Share2 } from "lucide-react";
import type { ActiveUser, LiveDocument } from "./liveDocument";
import type MarkdownEditor from "./MarkdownEditor";
import ShareModal, { type Collaborator } from "./ShareModal";
import { LINK_HEADER, PAGE_SIZE } from "./storedDocument";
import { useVisibleHeight } from "./useVisibleHeight";

// Most of this page's code isn't needed to show the text, so it loads while the
// document is being requested.
const loadPreview = () => import("./Preview");
const loadSync = () =>
  Promise.all([import("./liveDocument"), import("./MarkdownEditor")]);
const Preview = dynamic(loadPreview, { ssr: false });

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
  /** The text as it was when the page opened. */
  const [initialText, setInitialText] = useState<string | null>(null);
  const [saveStatus, setSaveStatus] = useState<string>("");
  const [activeUsers, setActiveUsers] = useState<ActiveUser[]>([]);
  /** Small screens show one pane at a time. */
  const [pane, setPane] = useState<"write" | "preview">("write");
  const [isShareModalOpen, setIsShareModalOpen] = useState(false);
  const [isPublic, setIsPublic] = useState(false);
  const [publicAccessLevel, setPublicAccessLevel] = useState<
    "editor" | "viewer" | null
  >(null);
  const [collaborators, setCollaborators] = useState<Collaborator[]>([]);
  const [isOwner, setIsOwner] = useState(false);
  const [isEditable, setIsEditable] = useState(false);
  const [currentUserEmail, setCurrentUserEmail] = useState("");
  /** Set once the document can be edited, or followed live. */
  const [editor, setEditor] = useState<{
    live: LiveDocument;
    Editor: typeof MarkdownEditor;
  } | null>(null);
  const live = editor?.live ?? null;

  const savedTitleRef = useRef("");
  useVisibleHeight();

  useEffect(() => {
    let isMounted = true;
    let opened: LiveDocument | null = null;

    async function initEditor() {
      const sync = loadSync();
      void loadPreview();
      // Reported below, where it's needed
      sync.catch(() => {});

      const { data: sessionData } = await supabase.auth.getSession();
      // Fallback to getUser if session is missing. Nobody signed in is fine:
      // public documents can be viewed without an account.
      const activeUser =
        sessionData?.session?.user ??
        (await supabase.auth.getUser()).data.user;

      // The live channel is private, so it needs to know who is joining
      await supabase.realtime.setAuth();

      // Everything needed to open the document, in one request
      const { data, error } = await supabase
        .from("documents")
        .select(
          "*, document_updates(id, data), document_collaborators(user_id, role)",
        )
        .eq("id", id)
        .order("id", { referencedTable: "document_updates" })
        .limit(PAGE_SIZE, { referencedTable: "document_updates" })
        .setHeader(LINK_HEADER, id)
        .maybeSingle();

      // The user already left, so don't open a live connection
      if (!isMounted) return;

      if (error || !data) {
        router.push(activeUser ? "/dashboard" : "/login");
        return;
      }

      const collaborators: { user_id: string; role: string }[] =
        data.document_collaborators;
      const isMine = !!activeUser && data.owner_id === activeUser.id;
      const canEdit =
        isMine ||
        (!!activeUser &&
          ((data.is_public && data.public_access_level === "editor") ||
            collaborators.some(
              (c) => c.user_id === activeUser.id && c.role === "editor",
            )));

      setInitialText(data.content);
      setTitle(data.title);
      savedTitleRef.current = data.title;
      setIsPublic(data.is_public);
      setPublicAccessLevel(data.public_access_level);
      setIsEditable(canEdit);
      if (!canEdit) setPane("preview");
      setIsOwner(isMine);
      setCurrentUserEmail(activeUser?.email ?? "");
      if (isMine) fetchCollaborators();

      const loaded = await sync.catch(() => null);
      if (!isMounted) return;
      if (!loaded) {
        setSaveStatus("Error: reload to edit");
        return;
      }
      const [{ LiveDocument }, { default: Editor }] = loaded;
      opened = new LiveDocument(supabase, id, {
        canEdit,
        person: activeUser && {
          id: activeUser.id,
          email: activeUser.email ?? "",
        },
        onSaveStatus: setSaveStatus,
        onPeople: setActiveUsers,
      });
      const isOpen = await opened.open(data.document_updates, data.content);
      if (!isMounted) return;
      if (!isOpen) {
        router.push("/dashboard");
        return;
      }
      setEditor({ live: opened, Editor });
    }

    initEditor();

    return () => {
      isMounted = false;
      opened?.destroy();
    };
  }, [id, router, supabase]);

  async function fetchCollaborators() {
    const { data: collabs } = await supabase
      .from("document_collaborators")
      .select("id, user_id, role")
      .eq("document_id", id);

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

  // LiveDocument saves while typing. This saves when the user leaves.
  useEffect(() => {
    if (!live) return;

    function handleVisibilityChange() {
      if (document.visibilityState === "hidden") live?.save();
    }
    // Browsers freeze the page while asking "Leave site?", so this save only
    // goes out if the user stays. Leaving drops what the browser warned about.
    function handleBeforeUnload(e: BeforeUnloadEvent) {
      if (!live?.hasUnsavedEdits) return;
      live.save();
      e.preventDefault();
    }

    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("beforeunload", handleBeforeUnload);
    };
  }, [live]);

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

  if (initialText === null) {
    return (
      <div className="h-screen flex items-center justify-center bg-gray-50 dark:bg-gray-950">
        <Loader2 className="w-8 h-8 animate-spin text-gray-400" />
      </div>
    );
  }

  return (
    <div className="h-[var(--visible-height,100dvh)] flex flex-col bg-white dark:bg-gray-950 text-gray-900 dark:text-gray-100 overflow-hidden">
      {/* Header */}
      <header className="md:h-14 border-b border-gray-200 dark:border-gray-800 px-4 max-md:px-2 flex max-md:flex-wrap items-center gap-x-4 max-md:gap-x-2 shrink-0 bg-white dark:bg-gray-900">
        <div className="flex items-center gap-4 max-md:gap-1 max-md:h-14 flex-1 min-w-0">
          <button
            onClick={() => router.push("/dashboard")}
            className="p-1.5 max-md:p-3 text-gray-500 hover:text-gray-900 dark:hover:text-white hover:bg-gray-100 dark:hover:bg-gray-800 rounded-md transition-colors"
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

        {/* On small screens, a second row holds the pane buttons and this */}
        <span
          className={`text-sm font-medium min-w-[70px] text-right transition-colors max-md:order-1 max-md:ml-auto max-md:pr-2 ${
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
        <div className="flex items-center gap-4 max-md:gap-2">
          {/* Real-time Collaboration Avatar/Presence (MDL-14) */}
          <div className="flex items-center -space-x-2">
            {activeUsers.map((u) => (
              <div
                key={u.user_id}
                title={u.email}
                className="w-8 h-8 rounded-full border-2 border-white dark:border-gray-900 max-md:nth-[n+4]:hidden flex items-center justify-center text-xs font-semibold text-white shadow-sm"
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
              className="md:ml-2 flex items-center gap-2 bg-blue-600 hover:bg-blue-700 text-white px-3 py-1.5 max-md:p-3 rounded-lg text-sm font-medium transition-colors"
              title="Share Document"
            >
              <Share2 className="w-4 h-4" />
              <span className="max-md:sr-only">Share</span>
            </button>
          )}
        </div>
        <div className="md:hidden basis-full" />
        <div className="md:hidden flex gap-1 pb-1">
          {(["write", "preview"] as const).map((name) => (
            <button
              key={name}
              onClick={() => setPane(name)}
              aria-pressed={pane === name}
              className="h-10 px-4 rounded-lg text-sm font-medium text-gray-500 dark:text-gray-400 aria-pressed:bg-gray-100 aria-pressed:text-gray-900 dark:aria-pressed:bg-gray-800 dark:aria-pressed:text-white transition-colors"
            >
              {name === "write" ? "Write" : "Preview"}
            </button>
          ))}
        </div>
      </header>

      {/* Two panes side by side, or on top of each other on small screens. The
          covered one keeps its size, so it also keeps its place. */}
      <div className="flex-1 flex overflow-hidden relative">
        {/* Editor Pane (Left) */}
        <div
          className={`md:w-1/2 h-full md:border-r border-gray-200 dark:border-gray-800 bg-gray-50 dark:bg-gray-950 relative max-md:absolute max-md:inset-0 ${pane === "write" ? "" : "max-md:invisible"}`}
        >
          {!isEditable && (
            <div className="absolute top-4 right-4 z-10 bg-black/80 text-white text-xs px-2 py-1 rounded">
              View Only
            </div>
          )}
          {editor ? (
            <editor.Editor live={editor.live} isEditable={isEditable} />
          ) : (
            <pre
              aria-label="Markdown"
              className="markdown-font h-full overflow-y-auto p-(--pane-padding) whitespace-break-spaces wrap-anywhere [word-break:break-word]"
            >
              {initialText}
            </pre>
          )}
        </div>

        {/* Live Preview Pane (Right) */}
        <div
          className={`md:w-1/2 h-full overflow-y-auto p-(--pane-padding) bg-white dark:bg-gray-900 md:border-l border-gray-200 dark:border-gray-800 max-md:absolute max-md:inset-0 ${pane === "preview" ? "" : "max-md:invisible"}`}
        >
          <div className="wrap-anywhere prose prose-slate dark:prose-invert max-w-3xl mx-auto prose-pre:bg-gray-900 dark:prose-pre:bg-black w-full">
            <Preview text={live?.text ?? null} initialText={initialText} />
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
