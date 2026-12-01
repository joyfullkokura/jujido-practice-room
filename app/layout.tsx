import type { Metadata, Viewport } from "next";
import { Noto_Sans_JP } from "next/font/google";
import "./globals.css";

const noto = Noto_Sans_JP({ variable: "--font-noto", preload: false, display: "swap" });

const DESC = "十字堂楽器店（下関）の練習室・教室の予約。空いている時間をタップして予約できます。";
export const metadata: Metadata = {
  metadataBase: new URL("https://jujido-practice-room.vercel.app"),
  title: "十字堂楽器店 練習室予約",
  description: DESC,
  // 共有したときの画像は app/opengraph-image.png、タブのアイコンは app/icon.png・apple-icon.png が自動で使われる
  openGraph: { title: "十字堂楽器店 練習室予約", description: DESC, siteName: "十字堂楽器店", locale: "ja_JP", type: "website" },
};
export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#ffffff" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ja" className={noto.variable}>
      <body className="font-sans antialiased">{children}</body>
    </html>
  );
}
