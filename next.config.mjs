/** @type {import('next').NextConfig} */
const nextConfig = {
  experimental: {
    // The AI reels are cut with ffmpeg; nothing imports the program, so it has to be named here to be deployed along.
    outputFileTracingIncludes: {
      "/api/cron/ai-reels": ["./node_modules/@ffmpeg-installer/linux-x64/ffmpeg"],
      "/api/auto-cut": ["./node_modules/@ffmpeg-installer/linux-x64/ffmpeg"],
      // An inspo reel is checked for its sound, and given it, wherever one is fetched.
      ...Object.fromEntries(
        ["/api/telegram/webhook", "/api/links/video", "/api/links/request-video", "/api/cron/content-check", "/api/trials/inspo", "/shoot/[token]"].map((r) => [r, ["./node_modules/@ffmpeg-installer/linux-x64/ffmpeg"]])
      ),
    },
  },
};

export default nextConfig;
