import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The pricing and pm-AMM helpers are shared with the bot as a CommonJS workspace package.
  transpilePackages: ["@closeline/shared"],
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    // Anchor's browser build mentions fs inside a Node-only wallet helper we never call.
    resolveAlias: {
      fs: { browser: "./lib/empty.js" },
    },
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
