# MD Live - Real-Time Collaborative Markdown Editor

**MD Live** is a sleek, modern, real-time collaborative Markdown editor designed for developers, writers, and students. Built on the Next.js 16 App Router and powered by Supabase.

## Features

- **Secure Authentication**: Email/Password authentication with Supabase Auth.
- **Document Management**: Create, rename, delete, and list unlimited documents on a personalized dashboard.
- **Split-Pane Editor**: Live Markdown rendering to HTML highlighting directly inside your workspace powered by `react-markdown` and `remark-gfm`.
- **Real-Time Collaboration**: Several people can type at once without losing text, and see each other's cursors.
- **Live Presence Mapping**: View colorful avatars representing currently active collaborators actively editing the document workspace.
- **Advanced Sharing Controls**: Add direct authorized Editor/Viewer collaborators or generate public access URLs globally.

## Tech Stack

- **Frontend Core**: Next.js 16 (App Router), React, TypeScript.
- **Styling**: Tailwind CSS v4, Lucide React (Icons).
- **Backend & Database**: Supabase Integration (Auth, Postgres, Realtime WebSockets).
- **Editor & Sync**: CodeMirror 6 and Yjs, over private Supabase Realtime channels.
- **Markdown Preview**: `react-markdown`, `remark-gfm`, `rehype-highlight`.

## Setup Instructions

1. **Clone & Install Dependencies**

   ```bash
   npm install
   ```

2. **Supabase Environment Variables**
   Create a `.env.local` file at the root combining your generated project keys:

   ```env
   NEXT_PUBLIC_SUPABASE_URL=your_project_url
   NEXT_PUBLIC_SUPABASE_ANON_KEY=your_anon_key
   ```

3. **Database Schema**
   In a new Supabase project, run every file in `supabase/migrations` in the SQL Editor, in order of file name. Then turn off "Allow public access" in the project's Realtime settings.
4. **Launch**
   ```bash
   npm run dev
   ```
   Navigate safely to `http://localhost:3000`. You will be directly redirected to the authentication dashboard.

## Checks

- `npm test` runs the app tests, and checks the access rules by running `supabase/migrations` on an in-memory Postgres.
- `npm run measure` builds the app and checks it in Chrome: loading, typing, live edits, two people typing at once, and problems on phone screens. It uses a fake backend, so it never touches real data. It needs Google Chrome and takes about a minute. Add `-- typing` (or `load`, `live`, `together`, `phone`) to run one part.

## Future features

- Folder organization
- Full-text search (find documents by title or content)
- Image uploads
- Version History
- Offline viewing and editing
