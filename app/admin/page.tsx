"use client";
import { FailHost } from "@/components/FailDialog";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Session } from "@supabase/supabase-js";
import { supabase } from "@/lib/supabase";
import { fetchAllRooms, type RoomRow } from "@/lib/admin";
import { Button, Field, Notice, inputCls } from "@/components/ui";
import DayTab from "@/components/admin/DayTab";
import ListTab from "@/components/admin/ListTab";
import SearchTab, { type SearchPick } from "@/components/admin/SearchTab";
import SettingsTab from "@/components/admin/SettingsTab";
import LessonsTab, { type SkippedHold } from "@/components/admin/LessonsTab";
import { useLessonAttention } from "@/lib/useLessonAttention";
import { PW_CHANGED_KEY } from "@/components/admin/AccountTab";
import SalesTab from "@/components/admin/SalesTab";
import DashboardTab from "@/components/admin/DashboardTab";
import ReportTab from "@/components/admin/ReportTab";
import { useMailAlert } from "@/lib/notify";

const TABS = [
  { key: "day", label: "予約表" },
  { key: "lessons", label: "定期レッスン" },
  { key: "search", label: "空き教室検索" },
  { key: "sales", label: "売上" },
  { key: "dashboard", label: "ダッシュボード" },
  { key: "report", label: "レポート" },
  { key: "list", label: "一覧・CSV" },
  { key: "settings", label: "設定" },
] as const;
type Tab = (typeof TABS)[number]["key"];

export default function AdminPage() {
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  const [isAdmin, setIsAdmin] = useState<boolean | null>(null);
  // 通信できなかったとき（「管理者ではない」とは別に扱う）。retry を増やすともう一度読む
  const [netError, setNetError] = useState(false);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    setNetError(false);
    supabase.auth.getSession().then(({ data }) => setSession(data.session), () => setNetError(true));
    const { data } = supabase.auth.onAuthStateChange((_e, s) => setSession(s));
    return () => data.subscription.unsubscribe();
  }, [retry]);

  // 管理者かどうかは DB の is_admin() で確認（画面の表示を切り替えるだけ。実際の権限は RLS が判定）
  useEffect(() => {
    if (!session) { setIsAdmin(null); return; }
    setNetError(false);
    supabase.rpc("is_admin").then(
      ({ data, error }) => { if (error) setNetError(true); else setIsAdmin(data === true); },
      () => setNetError(true),
    );
  }, [session, retry]);

  if (netError) {
    return (
      <Centered>
        <h1 className="text-lg font-bold">通信できませんでした</h1>
        <p className="mt-2 text-sm text-neutral-600">電波の良い場所で、もう一度お試しください。</p>
        <Button variant="primary" className="mt-6 w-full" onClick={() => { setSession(undefined); setIsAdmin(null); setRetry((n) => n + 1); }}>再試行</Button>
      </Centered>
    );
  }
  if (session === undefined || (session && isAdmin === null)) {
    return <div role="status" className="flex min-h-dvh items-center justify-center bg-white text-sm text-neutral-500">読み込み中…</div>;
  }
  if (!session) return <Login />;
  if (!isAdmin) {
    return (
      <Centered>
        <h1 className="text-lg font-bold">管理者ではありません</h1>
        <p className="mt-2 text-sm text-neutral-600">{session.user.email} には管理者の権限がありません。</p>
        <Button className="mt-6 w-full" onClick={() => supabase.auth.signOut()}>ログアウト</Button>
      </Centered>
    );
  }
  return <AdminShell email={session.user.email ?? ""} />;
}

function AdminShell({ email }: { email: string }) {
  const [tab, setTab] = useState<Tab>("day");
  const [rooms, setRooms] = useState<RoomRow[]>([]);
  const [pick, setPick] = useState<SearchPick | null>(null);
  // 仮押さえを1年先まで延ばす（足りない分だけ。延ばせなかった日は定期レッスンの画面で知らせる）
  const [skipped, setSkipped] = useState<SkippedHold[]>([]);
  const [extended, setExtended] = useState(false);
  useEffect(() => {
    supabase.rpc("extend_lesson_holds").then(({ data, error }) => {
      if (!error) setSkipped(((data as SkippedHold[]) ?? []).filter((x) => x.reason));
      setExtended(true);
    });
  }, []);
  // 「チェックの外し忘れ」（延長のあとで読む）
  const { items: attention, reload: reloadAttention } = useLessonAttention(extended);
  // メールを上限で止めた・送信に失敗した（直近24時間）
  const mail = useMailAlert();
  // 売上 → 会場費（定期レッスン）を、指定の月で開く（予約の編集・定期レッスンの編集から）
  const [venueGo, setVenueGo] = useState<{ month: string; n: number } | null>(null);
  const openVenueFees = (month: string) => { setVenueGo((v) => ({ month, n: (v?.n ?? 0) + 1 })); setTab("sales"); };
  const [settingsSub, setSettingsSub] = useState<"rooms" | "notify">("rooms");
  const reloadRooms = useCallback(async () => {
    const { data } = await fetchAllRooms();
    setRooms(data ?? []);
  }, []);
  useEffect(() => { reloadRooms(); }, [reloadRooms]);

  // ヘッダーの高さを CSS 変数に（予約グリッドの見出しをその下に固定するため）
  const headerRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const el = headerRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => document.documentElement.style.setProperty("--header-h", `${el.offsetHeight}px`));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  return (
    <div className="min-h-dvh bg-white">
      <FailHost />
      <header ref={headerRef} className="sticky top-0 z-30 border-b border-neutral-200 bg-white print:hidden">
        <div className="mx-auto flex max-w-6xl items-center gap-3 px-4 pt-3 md:px-8">
          <div className="mr-auto min-w-0">
            <p className="text-xs text-neutral-500">十字堂楽器店 練習室予約</p>
            <h1 className="text-lg font-bold">管理</h1>
          </div>
          <span className="hidden truncate text-xs text-neutral-500 sm:block">{email}</span>
          <Button variant="ghost" className="h-9 px-2" onClick={() => supabase.auth.signOut()}>ログアウト</Button>
        </div>
        <nav className="mx-auto flex max-w-6xl overflow-x-auto px-2 [scrollbar-width:none] md:px-6">
          {TABS.map((t) => (
            <button key={t.key} onClick={() => setTab(t.key)} aria-current={tab === t.key ? "page" : undefined}
              className={`-mb-px h-11 shrink-0 border-b-2 px-3 text-sm ${
                tab === t.key ? "border-accent font-semibold text-neutral-900" : "border-transparent text-neutral-600"}`}>
              {t.label}
              {t.key === "lessons" && attention.length > 0 && <i aria-hidden className="ml-1.5 inline-block size-2 rounded-xs bg-red-600 align-middle" />}
            </button>
          ))}
        </nav>
      </header>
      <main className="mx-auto max-w-6xl pb-24 md:px-8">
        {(mail.throttled > 0 || mail.failed > 0) && (
          <div className="px-4 pt-3 md:px-0" data-testid="mail-alert">
            <Notice>
              {mail.throttled > 0 && <>メール通知を上限で止めました（直近24時間に {mail.throttled}件）。予約は通っています。</>}
              {mail.failed > 0 && <>メールの送信に失敗したものが {mail.failed}件 あります。</>}
              <button type="button" className="ml-2 font-semibold underline underline-offset-4" onClick={() => { setSettingsSub("notify"); setTab("settings"); }}>設定の「通知・予約の制限」で確認する</button>
            </Notice>
          </div>
        )}
        {tab === "day" && <DayTab rooms={rooms} staff={email.split("@")[0]} pick={pick} onPickUsed={() => setPick(null)} onVenueFees={openVenueFees} />}
        {tab === "lessons" && <LessonsTab rooms={rooms} skipped={skipped} attention={attention} onChanged={reloadAttention} onVenueFees={openVenueFees} />}
        {tab === "sales" && <SalesTab key={venueGo?.n ?? 0} rooms={rooms} initialVenueMonth={venueGo?.month} />}
        {tab === "dashboard" && <DashboardTab rooms={rooms} />}
        {tab === "report" && <ReportTab rooms={rooms} />}
        {tab === "search" && <SearchTab rooms={rooms} onBook={(p) => { setPick(p); setTab("day"); }} />}
        {tab === "list" && <ListTab rooms={rooms} />}
        {tab === "settings" && <SettingsTab key={settingsSub} rooms={rooms} reloadRooms={reloadRooms} email={email} onMailChanged={mail.reload} initialSub={settingsSub} />}
      </main>
    </div>
  );
}

function Login() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  // パスワードを変えてログアウトした直後なら、お知らせを出す（1回だけ）
  const [changed, setChanged] = useState(false);
  useEffect(() => {
    try {
      if (sessionStorage.getItem(PW_CHANGED_KEY)) { setChanged(true); sessionStorage.removeItem(PW_CHANGED_KEY); }
    } catch {}
  }, []);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setSending(true);
    setError("");
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    setSending(false);
    if (error) setError("メールアドレスかパスワードが違います。");
  }
  return (
    <Centered>
      <p className="text-xs text-neutral-500">十字堂楽器店 練習室予約</p>
      <h1 className="text-lg font-bold">管理者ログイン</h1>
      {changed && <div className="mt-4"><Notice tone="info">パスワードを変更しました。新しいパスワードでログインしてください。</Notice></div>}
      <form onSubmit={submit} className="mt-6 space-y-4">
        <Field label="メールアドレス">
          <input type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} className={inputCls} />
        </Field>
        <Field label="パスワード">
          <input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} className={inputCls} />
        </Field>
        {error && <Notice>{error}</Notice>}
        <Button type="submit" variant="primary" className="w-full" disabled={sending}>{sending ? "ログイン中…" : "ログイン"}</Button>
      </form>
    </Centered>
  );
}

function Centered({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-dvh items-start justify-center bg-white px-4 pt-[18vh]">
      <div className="w-full max-w-sm border border-neutral-200 p-6">{children}</div>
    </div>
  );
}
