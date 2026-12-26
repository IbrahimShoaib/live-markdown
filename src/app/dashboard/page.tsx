"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/utils/supabase/client";
import {
  Plus,
  FileText,
  Trash2,
  Edit2,
  LogOut,
  Loader2,
  MoreVertical,
} from "lucide-react";

// Define the document type based on our database schema
type Document = {
  id: string;
  title: string;
  updated_at: string;
};

export default function DashboardPage() {
  const [documents, setDocuments] = useState<Document[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isCreating, setIsCreating] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const [errorMessage, setErrorMessage] = useState("");

  const router = useRouter();
  const supabase = createClient();

  useEffect(() => {
    async function fetchDocuments() {
      // Read from this browser, so it doesn't cost a request. The database
      // checks who is asking.
      const { data: sessionData } = await supabase.auth.getSession();
      const user = sessionData.session?.user;

      if (!user) {
        router.push("/login");
        return;
      }

      const { data, error } = await supabase
        .from("documents")
        .select(
          "id, title, updated_at, owner_id, document_collaborators(user_id)",
        )
        .order("updated_at", { ascending: false });

      if (error) {
        setErrorMessage("Could not load all your documents. Please try again.");
      } else {
        // The database only returns documents that are mine or shared with me.
        // Check again, so a mistake there can't fill the list with public ones.
        setDocuments(
          data.filter(
            (doc) =>
              doc.owner_id === user.id ||
              doc.document_collaborators.some((c) => c.user_id === user.id),
          ),
        );
      }
      setIsLoading(false);
    }

    fetchDocuments();
  }, [router, supabase]);

  async function handleLogout() {
    await supabase.auth.signOut();
    router.push("/login");
  }

  async function createDocument() {
    setIsCreating(true);
    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (!user) {
      setIsCreating(false);
      router.push("/login");
      return;
    }

    const { data, error } = await supabase
      .from("documents")
      .insert({ owner_id: user.id, title: "Untitled Document" })
      .select()
      .single();

    if (!error && data) {
      router.push(`/editor/${data.id}`);
    }
    setIsCreating(false);
  }

  async function deleteDocument(id: string) {
    if (!window.confirm("Are you sure you want to delete this document?"))
      return;

    setErrorMessage("");
    const { data, error } = await supabase
      .from("documents")
      .delete()
      .eq("id", id)
      .select("id");

    if (error) {
      setErrorMessage("Could not delete this document. Please try again.");
    } else if (data.length === 0) {
      // Blocked by access rules, which isn't reported as an error
      setErrorMessage("Only the owner can delete this document.");
    } else {
      setDocuments((docs) => docs.filter((d) => d.id !== id));
    }
  }

  async function renameDocument(id: string) {
    const currentTitle = documents.find((d) => d.id === id)?.title;
    if (!editTitle.trim() || editTitle === currentTitle) {
      setEditingId(null);
      return;
    }

    setErrorMessage("");
    const { data, error } = await supabase
      .from("documents")
      .update({ title: editTitle, updated_at: new Date().toISOString() })
      .eq("id", id)
      .select("id");

    if (error) {
      setErrorMessage("Could not rename this document. Please try again.");
    } else if (data.length === 0) {
      setErrorMessage("You don't have permission to rename this document.");
    } else {
      setDocuments((docs) =>
        docs.map((d) => (d.id === id ? { ...d, title: editTitle } : d)),
      );
    }
    setEditingId(null);
  }

  function startEditing(doc: Document) {
    setEditingId(doc.id);
    setEditTitle(doc.title);
  }

  if (isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50 dark:bg-gray-950">
        <Loader2 className="w-8 h-8 animate-spin text-gray-400" />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gray-50 dark:bg-gray-950 text-gray-900 dark:text-gray-100 flex flex-col">
      {/* Header */}
      <header className="bg-white dark:bg-gray-900 border-b border-gray-200 dark:border-gray-800 px-6 py-4 flex items-center justify-between sticky top-0 z-10 w-full">
        <div className="flex items-center gap-2">
          <div className="w-8 h-8 bg-black dark:bg-white rounded-md flex items-center justify-center">
            <FileText className="w-5 h-5 text-white dark:text-black" />
          </div>
          <h1 className="text-xl font-bold tracking-tight">MD Live</h1>
        </div>
        <button
          onClick={handleLogout}
          className="flex items-center gap-2 pointer-coarse:min-h-10 text-sm font-medium text-gray-600 hover:text-black dark:text-gray-400 dark:hover:text-white transition-colors"
        >
          <LogOut className="w-4 h-4" />
          Logout
        </button>
      </header>

      {/* Main Content */}
      <main className="max-w-6xl w-full mx-auto px-6 py-8 flex-grow">
        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between mb-8 gap-4">
          <h2 className="text-2xl font-semibold tracking-tight">
            Your Documents
          </h2>
          <button
            onClick={createDocument}
            disabled={isCreating}
            className="flex items-center justify-center gap-2 bg-black text-white dark:bg-white dark:text-black px-4 py-2 pointer-coarse:min-h-11 rounded-lg font-medium text-sm hover:opacity-90 transition-opacity disabled:opacity-50 shadow-sm whitespace-nowrap"
          >
            {isCreating ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Plus className="w-4 h-4 text-white dark:text-black" />
            )}
            New Document
          </button>
        </div>

        {errorMessage && (
          <p
            role="alert"
            className="mb-6 p-3 rounded-lg text-sm bg-red-50 text-red-600 dark:bg-red-900/30 dark:text-red-400"
          >
            {errorMessage}
          </p>
        )}

        {documents.length === 0 && !errorMessage ? (
          <div className="text-center py-20 bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-800 rounded-xl border-dashed">
            <div className="mx-auto w-16 h-16 bg-gray-100 dark:bg-gray-800 rounded-full flex items-center justify-center mb-4">
              <FileText className="w-8 h-8 text-gray-400 dark:text-gray-500" />
            </div>
            <h3 className="text-lg font-medium text-gray-900 dark:text-white mb-2">
              No documents yet
            </h3>
            <p className="text-gray-500 dark:text-gray-400 mb-6 text-sm">
              Create your first document to start writing.
            </p>
            <button
              onClick={createDocument}
              className="inline-flex items-center gap-2 bg-black text-white dark:bg-white dark:text-black px-4 py-2 pointer-coarse:min-h-11 rounded-lg font-medium text-sm hover:opacity-90 transition-opacity"
            >
              <Plus className="w-4 h-4" />
              Create Document
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
            {documents.map((doc) => (
              <div
                key={doc.id}
                className="group relative bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-800 rounded-xl hover:border-gray-300 dark:hover:border-gray-700 shadow-sm hover:shadow-md transition-all flex flex-col cursor-pointer overflow-hidden"
                onClick={() =>
                  editingId !== doc.id && router.push(`/editor/${doc.id}`)
                }
              >
                <div className="p-5 flex flex-col flex-grow">
                  <div className="flex justify-between items-start mb-4">
                    <div className="bg-gray-50 dark:bg-gray-800/50 p-2.5 rounded-lg text-gray-500 dark:text-gray-400">
                      <FileText className="w-5 h-5" />
                    </div>

                    {/* Shown when pointing at the card. Touch screens can't
                        point, so they always show it. */}
                    <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100 pointer-coarse:-m-2 transition-opacity">
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          startEditing(doc);
                        }}
                        className="p-1.5 pointer-coarse:p-3 text-gray-400 hover:text-gray-900 dark:hover:text-white hover:bg-gray-100 dark:hover:bg-gray-800 rounded-md transition-colors"
                        title="Rename"
                      >
                        <Edit2 className="w-4 h-4" />
                      </button>
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          deleteDocument(doc.id);
                        }}
                        className="p-1.5 pointer-coarse:p-3 text-gray-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-900/30 rounded-md transition-colors"
                        title="Delete"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>

                  <div className="flex-grow">
                    {editingId === doc.id ? (
                      <input
                        type="text"
                        value={editTitle}
                        onChange={(e) => setEditTitle(e.target.value)}
                        onBlur={() => renameDocument(doc.id)}
                        onKeyDown={(e) =>
                          e.key === "Enter" && renameDocument(doc.id)
                        }
                        onClick={(e) => e.stopPropagation()}
                        className="w-full text-base font-medium bg-transparent border-b border-black dark:border-white focus:outline-none mb-1 text-gray-900 dark:text-white py-1"
                        autoFocus
                      />
                    ) : (
                      <h3 className="text-base font-medium text-gray-900 dark:text-white mb-1 truncate group-hover:text-black dark:group-hover:text-white transition-colors">
                        {doc.title}
                      </h3>
                    )}
                  </div>
                </div>
                {/* Footer Section of card */}
                <div className="bg-gray-50 dark:bg-gray-800/20 px-5 py-3 border-t border-gray-100 dark:border-gray-800 flex items-center justify-between mt-auto">
                  <p className="text-xs text-gray-500 dark:text-gray-400 font-medium">
                    Edited{" "}
                    {new Date(doc.updated_at).toLocaleDateString(undefined, {
                      month: "short",
                      day: "numeric",
                      year: "numeric",
                    })}
                  </p>
                </div>
              </div>
            ))}
          </div>
        )}
      </main>
    </div>
  );
}
