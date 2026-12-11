import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Bank statement imports send their parsed rows as one server action request (up to 10,000 rows).
  experimental: {
    serverActions: {
      bodySizeLimit: "4mb",
    },
  },
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
