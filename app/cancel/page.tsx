import type { Metadata } from "next";
import CancelClient from "@/components/CancelClient";

// 取り消しのページ：検索に出さない（noindex）。リンク先に、このページのアドレス（コードを含む）を伝えない（no-referrer）
export const metadata: Metadata = {
  title: "予約の確認・取り消しページ",
  robots: { index: false, follow: false, nocache: true },
  referrer: "no-referrer",
};

export default function CancelPage() {
  return <CancelClient />;
}
