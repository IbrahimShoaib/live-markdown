"use client";

import { useState } from "react";
import { createClient } from "@/utils/supabase/client";
import { Link as LinkIcon, UserPlus, X, Loader2 } from "lucide-react";

export type Collaborator = {
  id: string;
  user_id: string;
  role: "editor" | "viewer";
  profiles: {
    email: string;
  };
};

type ShareModalProps = {
  documentId: string;
  isOpen: boolean;
  onClose: () => void;
  isPublic: boolean;
  publicAccessLevel: "editor" | "viewer" | null;
  onPublicSettingsChange: (
    isPublic: boolean,
    level: "editor" | "viewer" | null,
  ) => void;
  collaborators: Collaborator[];
  onCollaboratorAdded: () => void;
  /** Resolves to false if the person still has access. */
  onCollaboratorRemoved: (id: string) => Promise<boolean>;
  currentUserEmail: string;
};

export default function ShareModal({
  documentId,
  isOpen,
  onClose,
  isPublic,
  publicAccessLevel,
  onPublicSettingsChange,
  collaborators,
  onCollaboratorAdded,
  onCollaboratorRemoved,
  currentUserEmail,
}: ShareModalProps) {
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<"editor" | "viewer">("editor");
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState("");
  const [removeError, setRemoveError] = useState("");
  const [copySuccess, setCopySuccess] = useState(false);
  const [copyError, setCopyError] = useState("");

  const supabase = createClient();

  if (!isOpen) return null;

  async function handleInvite(e: React.FormEvent) {
    e.preventDefault();
    // Supabase stores emails in lowercase
    const inviteEmail = email.trim().toLowerCase();
    if (!inviteEmail) return;
    if (inviteEmail === currentUserEmail.toLowerCase()) {
      setError("You cannot invite yourself.");
      return;
    }

    setIsLoading(true);
    setError("");

    // Other people's profiles aren't readable, so ask the database for just
    // the ID that belongs to this email.
    const { data: userId, error: lookupError } = await supabase.rpc(
      "find_user_by_email",
      { lookup_email: inviteEmail },
    );

    if (lookupError || !userId) {
      setError(
        lookupError
          ? "Could not look up this email. Please try again."
          : "User not found with this email.",
      );
      setIsLoading(false);
      return;
    }

    const { error: inviteError } = await supabase
      .from("document_collaborators")
      .insert({
        document_id: documentId,
        user_id: userId,
        role: role,
      });

    if (inviteError) {
      if (inviteError.code === "23505") {
        setError("User is already a collaborator.");
      } else {
        setError(inviteError.message);
      }
    } else {
      setEmail("");
      onCollaboratorAdded();
    }

    setIsLoading(false);
  }

  async function handleRemove(collabId: string) {
    setRemoveError("");
    if (!(await onCollaboratorRemoved(collabId))) {
      setRemoveError("Could not remove this person. They still have access.");
    }
  }

  async function handlePublicToggle(makePublic: boolean) {
    const newLevel = makePublic ? "viewer" : null;
    const { error } = await supabase
      .from("documents")
      .update({ is_public: makePublic, public_access_level: newLevel })
      .eq("id", documentId);

    if (!error) {
      onPublicSettingsChange(makePublic, newLevel);
    }
  }

  async function handlePublicRoleChange(newRole: "editor" | "viewer") {
    const { error } = await supabase
      .from("documents")
      .update({ public_access_level: newRole })
      .eq("id", documentId);

    if (!error) {
      onPublicSettingsChange(true, newRole);
    }
  }

  async function handleCopyLink() {
    setCopyError("");
    try {
      // Throws if the browser has no clipboard access, e.g. on plain http
      await navigator.clipboard.writeText(
        `${window.location.origin}/editor/${documentId}`,
      );
      setCopySuccess(true);
      setTimeout(() => setCopySuccess(false), 2000);
    } catch {
      setCopyError("Could not copy. Copy this page's address instead.");
    }
  }

  return (
    <div className="fixed inset-0 bg-black/50 z-50 h-[var(--visible-height,100dvh)] flex items-center justify-center p-4">
      <div className="bg-white dark:bg-gray-900 rounded-xl max-w-md w-full max-h-full shadow-lg border border-gray-200 dark:border-gray-800 overflow-hidden flex flex-col">
        {/* Header */}
        <div className="px-6 max-md:px-4 py-4 border-b border-gray-100 dark:border-gray-800 flex items-center justify-between">
          <h2 className="text-lg font-semibold text-gray-900 dark:text-white">
            Share Document
          </h2>
          <button
            onClick={onClose}
            title="Close"
            className="p-1 pointer-coarse:p-2.5 pointer-coarse:-mr-2.5 text-gray-400 hover:text-gray-900 dark:hover:text-white rounded-md transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-6 max-md:p-4 space-y-6 overflow-y-auto">
          {/* Invite Section */}
          <section>
            <h3 className="text-sm font-medium text-gray-900 dark:text-gray-100 mb-3">
              Invite Collaborators
            </h3>
            <form
              onSubmit={handleInvite}
              className="flex max-md:flex-wrap gap-2"
            >
              <input
                type="email"
                placeholder="Email address..."
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="flex-1 max-md:basis-full min-w-0 px-3 py-2 pointer-coarse:text-base border border-gray-200 dark:border-gray-700 rounded-lg text-sm bg-transparent focus:outline-none focus:ring-2 focus:ring-black dark:focus:ring-white dark:text-white"
              />
              <select
                value={role}
                onChange={(e) => setRole(e.target.value as "editor" | "viewer")}
                className="max-md:flex-1 px-3 py-2 pointer-coarse:text-base border border-gray-200 dark:border-gray-700 rounded-lg text-sm bg-transparent dark:text-white outline-none"
              >
                <option value="editor">Editor</option>
                <option value="viewer">Viewer</option>
              </select>
              <button
                type="submit"
                disabled={isLoading || !email}
                className="flex items-center justify-center gap-2 px-4 py-2 pointer-coarse:min-h-10 bg-black text-white dark:bg-white dark:text-black rounded-lg text-sm font-medium hover:opacity-90 disabled:opacity-50 transition-opacity min-w-[80px]"
              >
                {isLoading ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  "Invite"
                )}
              </button>
            </form>
            {error && <p className="text-red-500 text-xs mt-2">{error}</p>}
          </section>

          {/* Collaborators List */}
          {collaborators.length > 0 && (
            <section className="space-y-3">
              <h3 className="text-sm font-medium text-gray-900 dark:text-gray-100">
                People with access
              </h3>
              <div className="space-y-2 max-h-[160px] overflow-y-auto">
                {/* Current User */}
                <div className="flex items-center justify-between text-sm py-1">
                  <div className="flex items-center gap-3">
                    <div className="w-8 h-8 rounded-full bg-blue-100 text-blue-600 flex items-center justify-center font-medium">
                      {currentUserEmail[0].toUpperCase()}
                    </div>
                    <span className="text-gray-900 dark:text-gray-100 font-medium">
                      {currentUserEmail} (You)
                    </span>
                  </div>
                  <span className="text-gray-500 dark:text-gray-400">
                    Owner
                  </span>
                </div>

                {/* Others */}
                {collaborators.map((c) => (
                  <div
                    key={c.id}
                    className="flex items-center justify-between text-sm py-1"
                  >
                    <div className="flex items-center gap-3 truncate pr-2">
                      <div className="w-8 h-8 rounded-full bg-gray-100 dark:bg-gray-800 text-gray-600 dark:text-gray-300 flex items-center justify-center font-medium shrink-0">
                        {c.profiles.email[0].toUpperCase()}
                      </div>
                      <span className="text-gray-700 dark:text-gray-300 truncate">
                        {c.profiles.email}
                      </span>
                    </div>
                    <div className="flex items-center gap-3 shrink-0">
                      <span className="text-gray-500 dark:text-gray-400 capitalize">
                        {c.role}
                      </span>
                      <button
                        onClick={() => handleRemove(c.id)}
                        title={`Remove ${c.profiles.email}`}
                        className="text-gray-400 hover:text-red-500 transition-colors p-1 pointer-coarse:p-3"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
              {removeError && (
                <p className="text-red-500 text-xs">{removeError}</p>
              )}
            </section>
          )}

          <div className="h-px bg-gray-100 dark:bg-gray-800 w-full" />

          {/* Public Link Section */}
          <section>
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-sm font-medium text-gray-900 dark:text-gray-100">
                General access
              </h3>
              <button
                onClick={() => handlePublicToggle(!isPublic)}
                className="pointer-coarse:min-h-10 text-sm font-medium text-blue-600 hover:text-blue-700 dark:text-blue-500 dark:hover:text-blue-400"
              >
                {isPublic ? "Disable link" : "Enable link"}
              </button>
            </div>

            {isPublic ? (
              <div className="flex flex-col gap-3">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-full bg-green-50 dark:bg-green-900/20 flex items-center justify-center shrink-0">
                    <LinkIcon className="w-5 h-5 text-green-600 dark:text-green-500" />
                  </div>
                  <div className="flex flex-col flex-1">
                    <span className="text-sm font-medium text-gray-900 dark:text-gray-100">
                      Anyone with the link
                    </span>
                    <select
                      value={publicAccessLevel || "viewer"}
                      onChange={(e) =>
                        handlePublicRoleChange(
                          e.target.value as "editor" | "viewer",
                        )
                      }
                      className="text-xs pointer-coarse:text-base text-gray-500 bg-transparent outline-none w-fit cursor-pointer hover:text-gray-700 dark:hover:text-gray-300 -ml-1 mt-0.5"
                    >
                      <option value="viewer">can view</option>
                      <option value="editor">can edit</option>
                    </select>
                  </div>
                </div>

                <button
                  onClick={handleCopyLink}
                  className="w-full flex items-center justify-center gap-2 py-2 pointer-coarse:min-h-11 mt-2 px-4 rounded-lg bg-gray-100 text-gray-900 dark:bg-gray-800 dark:text-white font-medium hover:bg-gray-200 dark:hover:bg-gray-700 transition-colors text-sm"
                >
                  <LinkIcon className="w-4 h-4" />
                  {copySuccess ? "Link copied!" : "Copy link"}
                </button>
                {copyError && (
                  <p className="text-red-500 text-xs">{copyError}</p>
                )}
              </div>
            ) : (
              <div className="flex items-center gap-3 p-3 bg-gray-50 dark:bg-gray-800/50 rounded-lg">
                <div className="w-8 h-8 rounded-full bg-gray-200 dark:bg-gray-700 flex items-center justify-center text-gray-500 dark:text-gray-400">
                  <Lock className="w-4 h-4" />
                </div>
                <div className="flex flex-col">
                  <span className="text-sm font-medium text-gray-900 dark:text-gray-100">
                    Restricted
                  </span>
                  <span className="text-xs text-gray-500 dark:text-gray-400">
                    Only people with access can open this link
                  </span>
                </div>
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}

function Lock(props: React.SVGProps<SVGSVGElement>) {
  return (
    <svg
      {...props}
      xmlns="http://www.w3.org/2000/svg"
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect>
      <path d="M7 11V7a5 5 0 0 1 10 0v4"></path>
    </svg>
  );
}
