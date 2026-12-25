# MD Live - Real-Time Collaborative Markdown Editor

**MD Live** is a sleek, modern, real-time collaborative Markdown editor designed for developers, writers, and students. Built on the Next.js 16 App Router and powered by Supabase.

## Features

- **Secure Authentication**: Email/Password authentication with Supabase Auth.
- **Document Management**: Create, rename, delete, and list unlimited documents on a personalized dashboard.
- **Split-Pane Editor**: Live Markdown rendering to HTML highlighting directly inside your workspace powered by `react-markdown` and `remark-gfm`.
- **Real-Time Collaboration**: Low latency synchronization over WebSocket channels parsing changes in real-time.
- **Live Presence Mapping**: View colorful avatars representing currently active collaborators actively editing the document workspace.
- **Advanced Sharing Controls**: Add direct authorized Editor/Viewer collaborators or generate public access URLs globally.

## Tech Stack

- **Frontend Core**: Next.js 16 (App Router), React, TypeScript.
- **Styling**: Tailwind CSS v4, Lucide React (Icons).
- **Backend & Database**: Supabase Integration (Auth, Postgres, Realtime WebSockets).
- **Markdown Tools**: `react-simple-code-editor`, `prismjs`, `react-markdown`, `remark-gfm`, `rehype-highlight`.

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
   Initialize the Supabase tables, RLS Policies, and Triggers by running the provided SQL schema definitions from the development process within the project's SQL dashboard console.
   Then run the files in `supabase/migrations` in order. Each one says whether to run it before or after deploying.
4. **Launch**
   ```bash
   npm run dev
   ```
   Navigate safely to `http://localhost:3000`. You will be directly redirected to the authentication dashboard.

## Future features

- Folder organization
- Full-text search (find documents by title or content)
- Image uploads
- Version History
- Offline viewing and editing
