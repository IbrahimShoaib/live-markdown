import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // `npm run measure` builds against a fake backend, so keep that build apart.
  distDir: process.env.MEASURE ? ".next-measure" : ".next",
};

export default nextConfig;
