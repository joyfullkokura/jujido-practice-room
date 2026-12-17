// 権限テスト（一般利用者 = anon の立場で実行）: node --env-file=.env.local scripts/test-security.mjs
// テスト予約は 2099年のランダムな日付に、名前 "__TEST__" で入ります
//   テストで作ったデータは最後に自動で削除（migration 011 の delete_test_data。途中で失敗しても実行）
import { createClient } from "@supabase/supabase-js";

const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.NEXT_PUBLIC_SUPABASE_KEY,
  { auth: { persistSession: false } });
let ok = 0, ng = 0;
const check = (label, pass, detail = "") => {
  pass ? ok++ : ng++;
  console.log(`${pass ? "✅" : "❌"} ${label}${detail ? `  (${detail})` : ""}`);
};
const denied = (r) => !!r.error || (Array.isArray(r.data) && r.data.length === 0);
const desc = (r) => (r.error ? `${r.error.code} ${r.error.message}` : `data=${JSON.stringify(r.data)?.slice(0, 80)}`);

const rooms = (await sb.from("rooms").select("id, name, is_public").order("sort_order").order("id")).data ?? [];
const ROOM = rooms[0]?.id, OTHER = rooms[1]?.id;
// テスト日：2099年のうち、使う2部屋に（これまでのテストの）予約がない日を選ぶ（定期のテストで4週間先まで使う）
let date;
for (let i = 0; i < 40; i++) {
  const d = new Date(Date.UTC(2099, 0, 1 + Math.floor(Math.random() * 330))).toISOString().slice(0, 10);
  const until = new Date(Date.parse(d + "T00:00:00Z") + 30 * 864e5).toISOString().slice(0, 10);
  const busy = (await sb.from("booked_slots").select("room_id").in("room_id", [ROOM, OTHER].filter(Boolean))
    .gte("start_at", `${d}T00:00:00+09:00`).lt("start_at", `${until}T00:00:00+09:00`).limit(1)).data ?? [];
  date = d;
  if (!busy.length) break;
}
const at = (hm, d = date) => `${d}T${hm}:00+09:00`;
const book = (s, e, extra = {}) => sb.rpc("create_reservation", {
  p_room_id: ROOM, p_start_at: at(s), p_end_at: at(e),
  p_name: "__TEST__", p_school: "テスト校", p_source: "test", ...extra });
const ranges = async (room = ROOM) =>
  ((await sb.from("booked_slots").select("start_at, end_at").eq("room_id", room)
    .gte("start_at", at("00:00")).lt("start_at", at("23:59"))).data ?? [])
    .map((r) => {
      const f = (iso) => new Date(Date.parse(iso) + 9 * 3600e3).toISOString().slice(11, 16);
      return `${f(r.start_at)}-${f(r.end_at)}`;
    }).sort().join(",");

// 一般の予約の制限（先に取れる日数・接続元の件数）は、2099年の予約を大量に入れるテストのために、テストの間だけ緩める。最後に必ず元に戻す（cleanup）
let savedLimits = null;
let savedBuffer = null;   // 前後の余白（本番は5分）。これまでのテストは、15分単位の時刻で余白を確かめるので、テストの間だけ30分にして、最後に必ず元に戻す
async function loosenLimits() {
  const e = process.env;
  if (!e.TEST_ADMIN_EMAIL) return;
  const c = createClient(e.NEXT_PUBLIC_SUPABASE_URL, e.NEXT_PUBLIC_SUPABASE_KEY, { auth: { persistSession: false } });
  const { error: le } = await c.auth.signInWithPassword({ email: e.TEST_ADMIN_EMAIL, password: e.TEST_ADMIN_PASSWORD });
  if (le) return;
  let cur = await c.from("shop_settings").select("max_days_ahead, ip_limit_hour, ip_limit_day, cancel_deadline_min, cancel_try_hour").eq("id", 1).maybeSingle();
  if (cur.error) cur = await c.from("shop_settings").select("max_days_ahead, ip_limit_hour, ip_limit_day").eq("id", 1).maybeSingle();   // migration 025 の前
  if (cur.error || !cur.data) { console.log("⚠ migration 022 が未実行のため、予約の制限はなし"); await c.auth.signOut(); return; }
  savedLimits = cur.data;
  const bf = await c.from("shop_settings").select("lesson_buffer_min").eq("id", 1).maybeSingle();
  if (!bf.error && bf.data) {
    // 前のテストが途中で止まって30分のまま残っていた場合に備えて、本番の値は 5 とみなす（店が別の値にしているときは、そのまま戻す）
    savedBuffer = bf.data.lesson_buffer_min;
    await c.from("shop_settings").update({ lesson_buffer_min: 30 }).eq("id", 1);
  }
  const up = await c.from("shop_settings").update({ max_days_ahead: 36500, ip_limit_hour: 100000, ip_limit_day: 100000, ...("cancel_try_hour" in savedLimits ? { cancel_try_hour: 100000 } : {}) }).eq("id", 1);
  console.log(up.error ? `⚠ 予約の制限を緩められませんでした（${up.error.message}）` : "（テストの間だけ、一般の予約の制限を緩めています。最後に元に戻します）");
  await c.auth.signOut();
}

// テストで作ったデータ（名前・理由が __TEST__・2099年）は、最後に必ず消す（途中で失敗しても finally で実行）
async function cleanup() {
  const e = process.env;
  if (!e.TEST_ADMIN_EMAIL) return console.log("\n⚠ 管理者のログイン情報がないため、テストデータを消せませんでした");
  const c = createClient(e.NEXT_PUBLIC_SUPABASE_URL, e.NEXT_PUBLIC_SUPABASE_KEY, { auth: { persistSession: false } });
  const { error: le } = await c.auth.signInWithPassword({ email: e.TEST_ADMIN_EMAIL, password: e.TEST_ADMIN_PASSWORD });
  if (le) return console.log(`\n⚠ テストデータを消せませんでした（管理者でログインできない：${le.message}）`);
  // 予約の制限を元に戻す（緩めたまま残らないように、いちばん先に）
  if (savedLimits) {
    const loosened = savedLimits.max_days_ahead >= 3650 || savedLimits.ip_limit_hour >= 1000 || savedLimits.ip_limit_day >= 1000 || savedLimits.cancel_try_hour >= 1000;   // 前回のテストが途中で止まって、緩めたまま残っていた場合は、既定に戻す
    const want = loosened ? { ...savedLimits, max_days_ahead: 60, ip_limit_hour: 10, ip_limit_day: 20, ...("cancel_try_hour" in savedLimits ? { cancel_try_hour: 10 } : {}), ...(savedLimits.cancel_deadline_min < 0 || savedLimits.cancel_deadline_min > 43200 ? { cancel_deadline_min: 120 } : {}) } : savedLimits;
    const rb = await c.from("shop_settings").update(want).eq("id", 1);
    const chk = (await c.from("shop_settings").select(Object.keys(want).join(", ")).eq("id", 1).single()).data;
    check("一般の予約の制限（先に取れる日数・接続元の件数）を、元の設定に戻した", !rb.error && JSON.stringify(chk) === JSON.stringify(want), JSON.stringify(chk));
  }
  if (savedBuffer != null) {
    const rb2 = await c.from("shop_settings").update({ lesson_buffer_min: savedBuffer }).eq("id", 1);
    const now2 = (await c.from("shop_settings").select("lesson_buffer_min").eq("id", 1).single()).data;
    check("前後の余白の設定は、テストの前の値に戻した", !rb2.error && now2?.lesson_buffer_min === savedBuffer, JSON.stringify(now2));
  }
  // Storage の __TEST__/ のファイルは API で消す（SQL で行だけ消すと実体が残るため）
  const lst = await c.storage.from("room-photos").list("__TEST__", { limit: 1000 });
  if (!lst.error && (lst.data ?? []).length) await c.storage.from("room-photos").remove(lst.data.map((x) => `__TEST__/${x.name}`));
  const lst2 = await c.storage.from("room-photos").list("__TEST__", { limit: 1000 });
  if (!lst.error) check("テストで置いた写真ファイルは Storage に残っていない", (lst2.data ?? []).length === 0, `${(lst2.data ?? []).length}件`);
  // お知らせ（migration 028）：テストの文（__TEST__ で始まるもの）は、管理者の権限で消す
  const delN = await c.from("notices").delete().like("body", "\\_\\_TEST\\_\\_%").select("id");
  const { data, error } = await c.rpc("delete_test_data");
  if (!delN.error) { const leftN = await c.from("notices").select("id").like("body", "\\_\\_TEST\\_\\_%"); check("テストで作ったお知らせは残っていない", !leftN.error && (leftN.data ?? []).length === 0, `${(leftN.data ?? []).length}件`); }
  if (error?.code === "PGRST202") console.log("\n⚠ migration 011 が未実行のため、テストデータは残っています（delete_test_data がない）");
  else if (error) { ng++; console.log(`❌ テストデータの削除に失敗  (${error.code} ${error.message})`); }
  else {
    const d = data?.[0] ?? {};
    console.log(`\n--- 後片付け：予約 ${d.n_reservations}件・予約不可 ${d.n_closures}件・部屋 ${d.n_rooms}件・楽器 ${d.n_hall_extras}件・会場費の請求 ${d.n_bills ?? 0}件・来店予定 ${d.n_visits ?? 0}件・不在 ${d.n_absences ?? 0}件・写真の行 ${d.n_photos ?? 0}件・メールの記録 ${d.n_mail ?? 0}件 を削除`);
    const left = (await c.from("reservations").select("id").eq("name", "__TEST__").gte("start_at", "2099-01-01T00:00:00+09:00").limit(1)).data ?? [];
    check("テストで作った予約は残っていない", left.length === 0, `${left.length}件`);
    const leftC = (await c.from("closures").select("id").eq("reason", "__TEST__").limit(1)).data ?? [];
    check("テストで作った予約不可枠は残っていない", leftC.length === 0, `${leftC.length}件`);
    const leftV = await c.from("visits").select("id").eq("name", "__TEST__").limit(1);
    if (!leftV.error) check("テストで作った来店予定は残っていない", (leftV.data ?? []).length === 0, `${(leftV.data ?? []).length}件`);
    const leftA = await c.from("absences").select("id").eq("staff_name", "__TEST__").limit(1);
    if (!leftA.error) check("テストで作った不在は残っていない", (leftA.data ?? []).length === 0, `${(leftA.data ?? []).length}件`);
    const leftM = await c.from("mail_outbox").select("id").eq("payload->>name", "__TEST__").limit(1);
    if (!leftM.error) check("テストで作ったメールの記録は残っていない", (leftM.data ?? []).length === 0, `${(leftM.data ?? []).length}件`);
    const leftB = await c.from("lesson_bills").select("id").eq("student_name", "__TEST__").limit(1);
    if (!leftB.error) check("テストで作った会場費の請求は残っていない", (leftB.data ?? []).length === 0, `${(leftB.data ?? []).length}件`);
  }
  await c.auth.signOut();
}

try {
await loosenLimits();
console.log(`--- 予約の流れ（テスト日 ${date}、部屋 ${rooms[0]?.name}）`);
let r = await book("15:15", "16:45");
check("15:15〜16:45 を予約できる", !r.error, desc(r));
check("予約済として 15:15-16:45 が見える", (await ranges()) === "15:15-16:45", await ranges());

console.log("--- 15分単位の重複チェック");
r = await book("15:15", "16:45");
check("まったく同じ時間は拒否 (23P01)", r.error?.code === "23P01", desc(r));
r = await book("16:30", "17:00");
check("終わりの15分だけ重なる 16:30〜17:00 は拒否", r.error?.code === "23P01", desc(r));
r = await book("14:30", "15:30");
check("始めの15分だけ重なる 14:30〜15:30 は拒否", r.error?.code === "23P01", desc(r));
r = await book("15:30", "16:00");
check("内側に入る 15:30〜16:00 は拒否", r.error?.code === "23P01", desc(r));
r = await book("15:00", "17:30");
check("外側から包む 15:00〜17:30 は拒否", r.error?.code === "23P01", desc(r));
r = await book("16:45", "17:15");
check("ちょうど続く 16:45〜17:15 は予約できる", !r.error, desc(r));
r = await book("14:45", "15:15");
check("ちょうど前に続く 14:45〜15:15 は予約できる", !r.error, desc(r));
check("予約済が 3件 正しく見える", (await ranges()) === "14:45-15:15,15:15-16:45,16:45-17:15", await ranges());
if (OTHER) {
  r = await sb.rpc("create_reservation", { p_room_id: OTHER, p_start_at: at("15:15"), p_end_at: at("16:45"), p_name: "__TEST__" });
  check("別の部屋なら同じ時間でも予約できる（重複判定は部屋ごと）", !r.error, desc(r));
}

console.log("--- 入力チェック");
r = await book("10:00", "10:15");
check("15分だけ（30分未満）は拒否", r.error?.code === "P0001", desc(r));
r = await book("17:30", "20:45");
check("3時間15分（3時間超）は拒否", r.error?.code === "P0001", desc(r));
r = await book("18:10", "19:10");
check("15分単位でない時刻 18:10 は拒否", r.error?.code === "P0001", desc(r));
// 営業時間は店が変えるので、テスト日の曜日の営業時間を読んで境界を作る（10:00〜21:00 と決め打ちしない）
const toM = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const hmm = (m) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
const hrs = (await sb.from("business_hours").select("open_time, close_time").eq("weekday", new Date(date + "T00:00:00Z").getUTCDay())).data?.[0];
const openM = hrs ? toM(hrs.open_time) : 600, closeM = hrs ? toM(hrs.close_time) : 1260;
r = await book(hmm(openM - 15), hmm(openM + 30));
check(`開店前（開店 ${hmm(openM)} の15分前）開始は拒否`, r.error?.code === "P0001", desc(r));
r = await book(hmm(closeM - 30), hmm(closeM + 15));
check(`閉店後（閉店 ${hmm(closeM)} の15分後）終了は拒否`, r.error?.code === "P0001", desc(r));
r = await book("17:00", "16:30");
check("終了が開始より前は拒否", r.error?.code === "P0001", desc(r));
r = await sb.rpc("create_reservation", { p_room_id: ROOM, p_start_at: at("11:00", "2020-01-01"), p_end_at: at("12:00", "2020-01-01"), p_name: "__TEST__" });
check("過去の予約は拒否", r.error?.code === "P0001", desc(r));
r = await book("19:00", "20:00", { p_name: "   " });
check("名前が空なら拒否", r.error?.code === "P0001", desc(r));
r = await sb.rpc("create_reservation", { p_room_id: 999999, p_start_at: at("19:00"), p_end_at: at("20:00"), p_name: "__TEST__" });
check("存在しない部屋は拒否", r.error?.code === "P0001", desc(r));
r = await sb.rpc("create_reservation", { p_room_id: ROOM, p_date: date, p_start_hour: 19, p_end_hour: 20, p_name: "__TEST__" });
check("古い形式（時単位）の関数はもう使えない", !!r.error, desc(r));

console.log("--- 部屋");
check("部屋が2つ以上取得できる", rooms.length >= 2, rooms.map((x) => x.name).join(" / "));
check("anon に見える部屋はすべて公開中", rooms.every((x) => x.is_public === true));

console.log("--- 個人情報が読めないこと");
r = await sb.from("reservations").select("name, school, source");
check("reservations の名前・学校名は読めない", denied(r), desc(r));
r = await sb.from("reservations").select("id");
check("reservations はどの列も読めない", denied(r), desc(r));
const has005 = !(await sb.from("booked_slots").select("is_maint").limit(1)).error;
r = await sb.from("booked_slots").select("*").limit(1);
const cols = Object.keys(r.data?.[0] ?? {}).sort().join(",");
check(has005 ? "booked_slots の列は room_id/start_at/end_at/is_maint だけ（名前・講師・区分などは出ない）" : "booked_slots の列は room_id/start_at/end_at だけ",
  cols === (has005 ? "end_at,is_maint,room_id,start_at" : "end_at,room_id,start_at"), cols);
if (has005) {
  r = await sb.from("reservations").select("category, teacher, contact, note");
  check("reservations の区分・講師・連絡先・備考は読めない", denied(r), desc(r));
  r = await sb.from("rooms").select("id, sales_target, target_rate");
  check("一般の人は部屋の売上目標・目標稼働率を読めない", !!r.error, desc(r));
  r = await sb.from("rooms").select("id, name, instruments, is_hall");
  check("一般の人も公開中の部屋の常設楽器は読める", !r.error && r.data?.length >= 1, desc(r));
  r = await sb.rpc("create_reservation", { p_room_id: ROOM, p_start_at: at("19:00"), p_end_at: at("20:00"), p_name: "__TEST__", p_category: "lesson" });
  check("一般の予約で区分は指定できない（そういう引数はない）", !!r.error, desc(r));
}
r = await sb.schema("backup").from("reservations_003").select("name").limit(1);
check("バックアップ（backup スキーマ）は読めない", denied(r), desc(r));

console.log("--- 予約を書き換え・削除できないこと");
r = await sb.from("reservations").insert({ room_id: ROOM, start_at: at("19:00"), end_at: at("20:00"), name: "__TEST__" });
check("reservations へ直接 insert できない", !!r.error, desc(r));
r = await sb.from("reservations").update({ status: "cancelled" }).gte("start_at", at("00:00")).select();
check("reservations を update（キャンセル）できない", denied(r), desc(r));
r = await sb.from("reservations").delete().gte("start_at", at("00:00")).select();
check("reservations を delete できない", denied(r), desc(r));
r = await sb.from("booked_slots").delete().gte("start_at", at("00:00"));
check("booked_slots 経由で delete できない", !!r.error, desc(r));
r = await sb.from("booked_slots").update({ end_at: at("21:00") }).gte("start_at", at("00:00"));
check("booked_slots 経由で update できない", !!r.error, desc(r));
check("テスト予約が消えずに残っている", (await ranges()) === "14:45-15:15,15:15-16:45,16:45-17:15");
r = await sb.from("rooms").insert({ name: "__TEST__" });
check("rooms に追加できない", !!r.error, desc(r));
r = await sb.from("rooms").update({ name: "x" }).eq("id", ROOM).select();
check("rooms を書き換えられない", denied(r), desc(r));

// ───────── ここから管理者まわり（migration 004 以降） ─────────
const has004 = !(await sb.from("business_hours").select("weekday").limit(1)).error;
if (!has004) {
  console.log("\n⚠ business_hours が無いため、管理者まわりのテストはスキップ（migration 004 の実行後に有効）");
} else {
  console.log("--- 一般の利用者（anon）と営業時間・予約不可枠");
  r = await sb.from("business_hours").select("weekday, open_time, close_time, is_closed");
  check("営業時間は誰でも読める（7曜日）", r.data?.length === 7, desc(r));
  r = await sb.from("business_hours").update({ is_closed: true }).eq("weekday", 0).select();
  check("anon は営業時間を変えられない", denied(r), desc(r));
  r = await sb.from("closures").insert({ room_id: null, start_at: at("10:00"), end_at: at("11:00"), reason: "__TEST__" });
  check("anon は予約不可枠を追加できない", !!r.error, desc(r));
  r = await sb.from("admins").select("user_id");
  check("anon は admins を読めない", denied(r), desc(r));
  r = await sb.rpc("is_admin");
  check("anon の is_admin() は false", r.data === false, desc(r));

  const env = process.env;
  if (!env.TEST_ADMIN_EMAIL || !env.TEST_USER_EMAIL) {
    console.log("\n⚠ .env.test.local（TEST_ADMIN_EMAIL など）が無いため、ログインが必要なテストはスキップ");
    ng++;
  } else {
    const login = async (email, password) => {
      const c = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_KEY, { auth: { persistSession: false } });
      const { error } = await c.auth.signInWithPassword({ email, password });
      return { c, error };
    };

    console.log("--- ログインしているが管理者ではないユーザー");
    const { c: u, error: ue } = await login(env.TEST_USER_EMAIL, env.TEST_USER_PASSWORD);
    check("テスト用ユーザーでログインできる", !ue, ue?.message);
    r = await u.rpc("is_admin");
    check("is_admin() は false", r.data === false, desc(r));
    // 管理者として登録されていた場合、下の「できないこと」の確認が本当に書き込んでしまうので中止する
    if (r.data !== false) {
      console.log("⚠ TEST_USER が管理者として扱われています。本番データを書き換えないよう、このユーザーの確認を中止します");
      ng++;
    } else {
    r = await u.from("reservations").select("name, school").gte("start_at", at("00:00"));
    check("予約の名前・学校名は読めない", denied(r), desc(r));
    if (has005) {
      r = await u.from("reservations").select("contact, teacher, note");
      check("連絡先・講師・備考は読めない", denied(r), desc(r));
      r = await u.from("reservations").update({ category: "maint" }).gte("start_at", at("00:00")).select();
      check("区分を書き換えられない", denied(r), desc(r));
    }
    r = await u.from("reservations").update({ status: "cancelled" }).gte("start_at", at("00:00")).select();
    check("予約をキャンセルできない", denied(r), desc(r));
    r = await u.from("reservations").insert({ room_id: ROOM, start_at: at("19:00"), end_at: at("20:00"), name: "__TEST__" });
    check("予約を直接入れられない（代理予約できない）", !!r.error, desc(r));
    r = await u.from("rooms").insert({ name: "__TEST__" });
    check("部屋を追加できない", !!r.error, desc(r));
    r = await u.from("rooms").update({ name: "x" }).eq("id", ROOM).select();
    check("部屋を編集できない", denied(r), desc(r));
    r = await u.from("rooms").delete().eq("id", ROOM).select();
    check("部屋を削除できない", denied(r), desc(r));
    r = await u.from("closures").insert({ room_id: null, start_at: at("10:00"), end_at: at("11:00"), reason: "__TEST__" });
    check("予約不可枠を追加できない", !!r.error, desc(r));
    r = await u.from("business_hours").update({ is_closed: true }).eq("weekday", 0).select();
    check("営業時間を変えられない", denied(r), desc(r));
    r = await u.from("admins").insert({ user_id: (await u.auth.getUser()).data.user?.id });
    check("自分を管理者に登録できない", !!r.error, desc(r));
    }
    await u.auth.signOut();

    console.log("--- 管理者");
    const { c: a, error: ae } = await login(env.TEST_ADMIN_EMAIL, env.TEST_ADMIN_PASSWORD);
    check("管理者でログインできる", !ae, ae?.message);
    r = await a.rpc("is_admin");
    check("is_admin() は true", r.data === true, desc(r));
    r = await a.from("reservations").select("id, name, school, source, status, start_at").eq("room_id", ROOM)
      .gte("start_at", at("00:00")).lt("start_at", at("23:59")).neq("status", "cancelled").is("deleted_at", null).order("start_at");
    check("管理者は名前・学校名・流入元を読める", r.data?.length === 3 && r.data.every((x) => x.name === "__TEST__"), desc(r));
    const main = r.data?.find((x) => x.start_at.includes("06:15")); // 15:15 JST
    r = await a.from("reservations").update({ status: "cancelled" }).eq("id", main?.id).select("status, cancelled_at");
    check("キャンセルできる（キャンセル日時は自動で記録）", r.data?.[0]?.status === "cancelled" && !!r.data?.[0]?.cancelled_at, desc(r));
    check("キャンセルした枠は空き状況から消える", (await ranges()) === "14:45-15:15,16:45-17:15", await ranges());
    r = await book("15:30", "16:00");
    check("空いた枠に一般の予約が入る", !r.error, desc(r));
    r = await a.from("reservations").update({ status: "confirmed" }).eq("id", main?.id).select("id");
    check("重なる予約があるとキャンセルの取り消しは拒否 (23P01)", r.error?.code === "23P01", desc(r));
    const blocker = (await a.from("reservations").select("id").eq("room_id", ROOM).eq("status", "confirmed").eq("start_at", at("15:30"))).data?.[0]?.id;
    await a.from("reservations").update({ status: "cancelled" }).eq("id", blocker);
    r = await a.from("reservations").update({ status: "confirmed" }).eq("id", main?.id).select("status, cancelled_at");
    check("重なりがなくなれば取り消せる（キャンセル日時は消える）", r.data?.[0]?.status === "confirmed" && r.data?.[0]?.cancelled_at === null, desc(r));
    r = await a.from("reservations").insert({ room_id: ROOM, start_at: at("19:00"), end_at: at("20:00"), name: "__TEST__", source: "admin" });
    check("代理予約できる", !r.error, desc(r));
    r = await a.from("reservations").insert({ room_id: ROOM, start_at: at("19:30"), end_at: at("20:30"), name: "__TEST__", source: "admin" });
    check("代理予約でも重なりは拒否 (23P01)", r.error?.code === "23P01", desc(r));

    r = await a.from("closures").insert({ room_id: ROOM, start_at: at("18:00"), end_at: at("19:00"), reason: "__TEST__" }).select("id");
    const closureId = r.data?.[0]?.id;
    check("予約不可枠を追加できる", !!closureId, desc(r));
    r = await sb.from("closures").select("room_id, reason").eq("id", closureId);
    check("予約不可枠は一般の利用者にも見える", r.data?.[0]?.reason === "__TEST__", desc(r));
    r = await book("18:00", "18:30");
    check("予約不可枠の時間は一般の予約を拒否", r.error?.code === "P0001", desc(r));
    r = await a.from("closures").delete().eq("id", closureId).select();
    check("予約不可枠を削除できる", r.data?.length === 1, desc(r));
    r = await book("18:00", "18:30");
    check("削除後はその時間を予約できる", !r.error, desc(r));

    r = await a.from("rooms").insert({ name: "__TEST__", color: "#6b6b6b", is_public: false, sort_order: 999 }).select("id");
    const testRoom = r.data?.[0]?.id;
    check("部屋を追加できる（非公開）", !!testRoom, desc(r));
    r = await sb.from("rooms").select("id").eq("id", testRoom);
    check("非公開の部屋は一般の利用者に見えない", denied(r), desc(r));
    r = await sb.rpc("create_reservation", { p_room_id: testRoom, p_start_at: at("12:00"), p_end_at: at("13:00"), p_name: "__TEST__" });
    check("非公開の部屋は一般の予約を拒否", r.error?.code === "P0001", desc(r));
    r = await a.from("rooms").update({ description: "テスト" }).eq("id", testRoom).select();
    check("部屋を編集できる", r.data?.length === 1, desc(r));
    r = await a.from("rooms").delete().eq("id", testRoom).select();
    check("予約のない部屋は削除できる", r.data?.length === 1, desc(r));
    r = await a.from("rooms").delete().eq("id", ROOM).select();
    check("予約が残っている部屋は削除できない (23503)", r.error?.code === "23503", desc(r));

    const wd = new Date(date + "T00:00:00Z").getUTCDay();
    const cur = (await a.from("business_hours").select("open_time, close_time, is_closed").eq("weekday", wd)).data?.[0];
    r = await a.from("business_hours").update(cur).eq("weekday", wd).select();
    check("営業時間を更新できる（同じ値で上書きして確認）", r.data?.length === 1, desc(r));
    if (has005) {
      console.log("--- 管理者：予約の区分・項目（migration 005）");
      const pub = (await a.from("reservations").select("category, people, payment, status").eq("id", main?.id)).data?.[0];
      check("一般の予約は「一般貸出・1人・未払い」で入る", pub?.category === "rental" && pub?.people === 1 && pub?.payment === "unpaid", JSON.stringify(pub));
      const ins = (row) => a.from("reservations").insert({ room_id: ROOM, name: "__TEST__", ...row }).select("id, deleted_at");
      r = await ins({ start_at: at("10:00"), end_at: at("11:00"), category: "lesson", teacher: "テスト講師", course: "ピアノ初級",
        people: 2, contact: "000-0000-0000", staff: "test", note: "テスト", payment: "free" });
      const lesson = r.data?.[0]?.id;
      check("レッスン（講師・コース・人数・連絡先・受付担当・備考つき）を登録できる", !!lesson, desc(r));
      check("レッスンも一般の画面では「予約済」の時間帯として見える", (await ranges()).includes("10:00-11:00"), await ranges());
      r = await sb.from("booked_slots").select("is_maint").eq("room_id", ROOM).eq("start_at", at("10:00"));
      check("レッスンは is_maint=false（中身は見えない）", r.data?.[0]?.is_maint === false, desc(r));
      r = await book("10:30", "11:30");
      check("区分が違っても重なる一般予約は拒否 (23P01)", r.error?.code === "23P01", desc(r));
      r = await ins({ start_at: at("11:00"), end_at: at("12:00"), category: "rental", status: "tentative" });
      check("仮予約を登録できる", !!r.data?.[0]?.id, desc(r));
      r = await book("11:30", "12:00");
      check("仮予約の時間も一般の予約を拒否 (23P01)", r.error?.code === "23P01", desc(r));
      r = await ins({ start_at: at("11:45"), end_at: at("12:15"), category: "event" });
      check("仮予約と重なる管理者の登録も拒否 (23P01)", r.error?.code === "23P01", desc(r));
      r = await ins({ start_at: at("12:00"), end_at: at("13:00"), category: "maint" });
      const maint = r.data?.[0]?.id;
      check("メンテナンス・停止を登録できる", !!maint, desc(r));
      r = await sb.from("booked_slots").select("is_maint").eq("room_id", ROOM).eq("start_at", at("12:00"));
      check("メンテナンスは一般の画面で is_maint=true", r.data?.[0]?.is_maint === true, desc(r));
      r = await ins({ start_at: at("13:00"), end_at: at("13:30"), category: "xxx" });
      check("存在しない区分は拒否 (23514)", r.error?.code === "23514", desc(r));
      r = await ins({ start_at: at("13:00"), end_at: at("13:30"), status: "foo" });
      check("存在しない予約状況は拒否 (23514)", r.error?.code === "23514", desc(r));
      r = await ins({ start_at: at("13:00"), end_at: at("13:30"), payment: "maybe" });
      check("存在しない支払状況は拒否 (23514)", r.error?.code === "23514", desc(r));
      r = await a.from("reservations").update({ status: "used" }).eq("id", lesson).select("status");
      check("利用済みにできる", r.data?.[0]?.status === "used", desc(r));
      check("利用済みも時間を占める", (await ranges()).includes("10:00-11:00"), await ranges());
      r = await a.from("reservations").update({ start_at: at("11:30"), end_at: at("12:30") }).eq("id", lesson).select("id");
      check("ほかの予約に重なる時間への変更は拒否 (23P01)", r.error?.code === "23P01", desc(r));
      r = await a.from("reservations").update({ source: "x" }).eq("id", lesson).select();
      check("管理者でも流入元は書き換えられない", !!r.error, desc(r));
      r = await a.from("reservations").update({ deleted_at: "2000-01-01T00:00:00Z" }).eq("id", maint).select("deleted_at");
      const delAt = r.data?.[0]?.deleted_at;
      check("削除できる（削除日時は DB が今の時刻で記録）", !!delAt && !delAt.startsWith("2000"), desc(r));
      check("削除した枠は一般の画面から消える", !(await ranges()).includes("12:00-13:00"), await ranges());
      r = await book("12:00", "12:30");
      check("削除した枠の時間は予約できる", !r.error, desc(r));
      r = await a.from("reservations").select("id").eq("id", maint).not("deleted_at", "is", null);
      check("削除した予約も行は残っている（管理者は確認できる）", r.data?.length === 1, desc(r));

      r = await a.from("rooms").select("name, is_hall, capacity, instruments, target_rate, sales_target")
        .in("name", ["L-1", "M-3", "L-2", "S-5", "M-2", "M-1", "S-6", "ホール"]);
      check("8教室が入っている", r.data?.length === 8, desc(r));
      check("ホールは is_hall=true・定員30", r.data?.some((x) => x.name === "ホール" && x.is_hall && x.capacity === 30), desc(r));
      check("管理者は目標稼働率・売上目標を読める", r.data?.every((x) => typeof x.target_rate === "number" && typeof x.sales_target === "number"), desc(r));
    } else {
      console.log("\n⚠ migration 005 が未実行のため、予約の区分・項目のテストはスキップ");
    }
    const has006 = !(await a.from("price_settings").select("id").limit(1)).error;
    if (has006) {
      console.log("--- 料金・定期レッスン・空き教室検索（migration 006）");
      const plus = (n) => new Date(Date.parse(date + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10);
      const seriesArgs = (o = {}) => ({ p_room_id: ROOM, p_first: date, p_start_min: 600, p_end_min: 660, p_every_days: 7, p_until: plus(28),
        p_fields: { name: "__TEST__", course: "__SERIES__", category: "lesson" }, p_dry_run: true, ...o });
      const searchArgs = (o = {}) => ({ p_date: date, p_start_min: 15 * 60 + 30, p_minutes: 60, p_people: 1, p_keyword: "", ...o });

      // 一般の人
      r = await sb.from("price_settings").select("*");
      check("一般の人は料金設定を読めない", denied(r), desc(r));
      r = await sb.from("price_settings").update({ tax_rate: 0 }).eq("id", 1).select();
      check("一般の人は料金設定を変えられない", denied(r), desc(r));
      r = await sb.from("hall_extras").insert({ name: "__TEST__" });
      check("一般の人はホールの楽器を追加できない", !!r.error, desc(r));
      r = await sb.rpc("quote_price", { p_category: "rental", p_room_id: ROOM, p_start_at: at("10:00"), p_end_at: at("11:00") });
      check("一般の人は料金計算の関数を呼べない", !!r.error, desc(r));
      r = await sb.rpc("create_series", seriesArgs({ p_dry_run: false }));
      check("一般の人は定期登録を使えない", !!r.error, desc(r));
      r = await sb.rpc("search_free_rooms", searchArgs());
      check("一般の人は空き教室検索（管理者用）を使えない", !!r.error, desc(r));
      // ログインしているだけのユーザー
      const { c: u2 } = await login(env.TEST_USER_EMAIL, env.TEST_USER_PASSWORD);
      if ((await u2.rpc("is_admin")).data === false) {
        r = await u2.from("price_settings").update({ tax_rate: 0 }).eq("id", 1).select();
        check("管理者でないユーザーは料金設定を変えられない", denied(r), desc(r));
        r = await u2.rpc("create_series", seriesArgs({ p_dry_run: false }));
        check("管理者でないユーザーは定期登録を使えない", !!r.error, desc(r));
        r = await u2.rpc("search_free_rooms", searchArgs());
        check("管理者でないユーザーは空き教室検索を使えない", !!r.error, desc(r));
      }
      await u2.auth.signOut();

      // 料金計算（DB の quote_price）。期待値は今の料金設定から同じ式で計算
      const S = (await a.from("price_settings").select("*").eq("id", 1).single()).data;
      const tax = (net) => Math.round((net * S.tax_rate) / 100);
      const qp = async (o = {}) => (await a.rpc("quote_price", { p_category: "rental", p_room_id: ROOM, p_start_at: at("10:00"), p_end_at: at("11:30"),
        p_people: 2, p_extras: [], p_discount: 0, p_override: null, ...o })).data?.[0];
      const base15 = Math.round((S.base_per_hour + S.add_per_person) * 1.5);
      let q = await qp();
      check(`一般教室 2人 1時間30分 = (基本+追加)×1.5 = 税抜 ${base15}`, q?.net === base15 && q?.tax === tax(base15) && q?.total === base15 + tax(base15), JSON.stringify(q));
      q = await qp({ p_discount: 100 });
      check("割引は税抜から引く", q?.net === Math.max(0, base15 - 100), JSON.stringify(q));
      q = await qp({ p_discount: 9999999 });
      check("割引が大きすぎても 0円未満にならない", q?.net === 0 && q?.total === 0, JSON.stringify(q));
      q = await qp({ p_override: 1234, p_discount: 100 });
      check("手動修正があればその額（割引より優先）", q?.net === 1234 && q?.total === 1234 + tax(1234), JSON.stringify(q));
      q = await qp({ p_category: "lesson" });
      check("一般貸出以外は 0円", q?.total === 0, JSON.stringify(q));
      const hall = (await a.from("rooms").select("id").eq("is_hall", true).limit(1)).data?.[0]?.id;
      const tmp = (await a.from("hall_extras").insert([{ name: "__TEST__時間", price: 500, unit: "hour" }, { name: "__TEST__回", price: 300, unit: "once" }]).select("id")).data ?? [];
      try {
        q = await qp({ p_room_id: hall, p_people: 5, p_extras: ["__TEST__時間", "__TEST__回"] });
        const hb = Math.round(S.hall_per_hour * 1.5), hx = Math.round(500 * 1.5 + 300);
        check(`ホール 1時間30分＋楽器(500/時・300/回) = ${hb}+${hx}（人数は関係なし）`, q?.base === hb && q?.extras === hx && q?.net === hb + hx, JSON.stringify(q));
      } finally {
        await a.from("hall_extras").delete().in("id", tmp.map((x) => x.id));
      }

      // 予約に保存される料金
      r = await a.from("reservations").insert({ room_id: ROOM, name: "__TEST__", start_at: at("13:00"), end_at: at("14:00"), category: "rental", people: 3 })
        .select("id, price_net, price_total");
      const rent = r.data?.[0];
      const n3 = S.base_per_hour + 2 * S.add_per_person;
      check(`保存時に料金が記録される（3人1時間 = 税抜 ${n3}）`, rent?.price_net === n3 && rent?.price_total === n3 + tax(n3), desc(r));
      r = await a.from("reservations").update({ people: 1 }).eq("id", rent?.id).select("price_net");
      check("人数を変えると料金も計算し直される", r.data?.[0]?.price_net === S.base_per_hour, desc(r));
      r = await a.from("reservations").update({ note: "x" }).eq("id", rent?.id).select("price_net");
      check("料金に関係ない項目の変更では料金は変わらない", r.data?.[0]?.price_net === S.base_per_hour, desc(r));
      r = await a.from("reservations").update({ price_total: 1 }).eq("id", rent?.id).select();
      check("料金の列は画面から直接書き換えられない", !!r.error, desc(r));
      const pubRow = (await a.from("reservations").select("price_net, payment").eq("room_id", ROOM).eq("start_at", at("12:00")).eq("status", "confirmed").is("deleted_at", null)).data?.[0];
      const half = Math.round(S.base_per_hour * 0.5);
      check(`一般の予約（30分）にも料金が記録される（有料設定なら税抜 ${half}）`, S.public_charge ? pubRow?.price_net === half : pubRow?.price_net === 0, JSON.stringify(pubRow));
      // 一般予約を無料にする設定（テスト後に元へ戻す）
      try {
        await a.from("price_settings").update({ public_charge: false }).eq("id", 1);
        r = await book("20:00", "20:30");
        const free = (await a.from("reservations").select("payment, price_total").eq("id", r.data).single()).data;
        check("「一般予約を有料にする」をオフにすると、一般の予約は無料・0円で入る", free?.payment === "free" && free?.price_total === 0, JSON.stringify(free));
      } finally {
        await a.from("price_settings").update({ public_charge: S.public_charge }).eq("id", 1);
      }
      check("料金設定を元に戻した", (await a.from("price_settings").select("public_charge").eq("id", 1).single()).data?.public_charge === S.public_charge);

      // 定期レッスン
      const cl = (await a.from("closures").insert({ room_id: null, start_at: at("10:00", plus(14)), end_at: at("11:00", plus(14)), reason: "__TEST__" }).select("id")).data?.[0]?.id;
      try {
        const seriesBefore = (await a.from("reservations").select("id").eq("course", "__SERIES__")).data?.length;
        r = await a.rpc("create_series", seriesArgs());
        const pl = r.data ?? [];
        const reasonOf = (n) => pl.find((x) => x.day === plus(n))?.reason ?? "";
        check("定期の確認：5回のうち登録できるのは3回", pl.length === 5 && pl.filter((x) => x.ok).length === 3, desc(r));
        check("ほかの予約と重なる日は「重複」として外す", !pl.find((x) => x.day === date)?.ok && reasonOf(0).startsWith("重複"), reasonOf(0));
        check("予約不可枠の日は外し、理由を返す", reasonOf(14) === "予約不可（__TEST__）", reasonOf(14));
        r = await a.from("reservations").select("id").eq("course", "__SERIES__");
        check("確認だけ（dry run）では登録されない（呼ぶ前と件数が同じ）", r.data?.length === seriesBefore, `${seriesBefore}→${r.data?.length}`);
        r = await a.rpc("create_series", seriesArgs({ p_dry_run: false }));
        const made = (r.data ?? []).filter((x) => x.ok && x.id);
        check("定期を登録すると3件入る", made.length === 3, desc(r));
        r = await a.from("reservations").select("series_id, source").in("id", made.map((x) => x.id));
        const sid = r.data?.[0]?.series_id;
        check("3件とも同じ series_id・流入元は admin", !!sid && r.data.every((x) => x.series_id === sid && x.source === "admin"), desc(r));
        r = await a.from("reservations").update({ deleted_at: new Date().toISOString() }).eq("series_id", sid).is("deleted_at", null)
          .gte("start_at", at("00:00", plus(21))).select("id");
        check("指定日以降の定期をまとめて削除できる（2件）", r.data?.length === 2, desc(r));
        r = await a.from("reservations").select("id").eq("series_id", sid).is("deleted_at", null);
        check("それより前の1件は残る", r.data?.length === 1, desc(r));
      } finally {
        await a.from("closures").delete().eq("id", cl);
      }

      // 空き教室検索
      r = await a.rpc("search_free_rooms", searchArgs());
      const ids = (r.data ?? []).map((x) => x.room_id);
      check("予約が入っている部屋は検索結果に出ない", !r.error && !ids.includes(ROOM) && (!OTHER || !ids.includes(OTHER)), desc(r));
      const any = r.data?.find((x) => !x.is_hall);
      const exp = any && (await qp({ p_room_id: any.room_id, p_people: 1, p_start_at: at("15:30"), p_end_at: at("16:30") }));
      check("検索結果の料金は quote_price と同じ", !!any && any.total === exp?.total, `${any?.name} ${any?.total} / ${exp?.total}`);
      r = await a.rpc("search_free_rooms", searchArgs({ p_keyword: "ホール" }));
      check("設備「ホール」で絞るとホールだけ", r.data?.length >= 1 && r.data.every((x) => x.is_hall), desc(r));
      r = await a.rpc("search_free_rooms", searchArgs({ p_keyword: "グランドピアノ" }));
      check("楽器で絞ると、その楽器がある部屋だけ", r.data?.length >= 1 && r.data.every((x) => (x.instruments ?? "").includes("グランドピアノ")), desc(r));
      r = await a.rpc("search_free_rooms", searchArgs({ p_people: 31 }));
      check("定員より多い人数では出ない", !r.error && r.data.every((x) => x.capacity == null || x.capacity >= 31), desc(r));
    } else {
      console.log("\n⚠ migration 006 が未実行のため、料金・定期・空き教室検索のテストはスキップ");
    }
    const has008 = !(await a.from("shop_settings").select("id").limit(1)).error;
    if (has008) {
      console.log("--- 変更履歴・お店の設定（migration 008）");
      r = await sb.from("audit_log").select("id").limit(1);
      check("一般の人は変更履歴を読めない", denied(r), desc(r));
      r = await sb.from("shop_settings").select("*");
      check("一般の人はお店の設定を読めない", denied(r), desc(r));
      r = await sb.from("shop_settings").update({ analysis_open: "05:00" }).eq("id", 1).select();
      check("一般の人はお店の設定を変えられない", denied(r), desc(r));
      const { c: u3 } = await login(env.TEST_USER_EMAIL, env.TEST_USER_PASSWORD);
      if ((await u3.rpc("is_admin")).data === false) {
        r = await u3.from("audit_log").select("id").limit(1);
        check("管理者でないユーザーは変更履歴を読めない", denied(r), desc(r));
        r = await u3.from("shop_settings").update({ analysis_open: "05:00" }).eq("id", 1).select();
        check("管理者でないユーザーはお店の設定を変えられない", denied(r), desc(r));
      }
      await u3.auth.signOut();

      const logsOf = async (table, id) => (await a.from("audit_log").select("actor_kind, actor_email, action, before, after")
        .eq("table_name", table).eq("row_id", String(id)).order("id")).data ?? [];
      r = await a.from("reservations").insert({ room_id: ROOM, name: "__TEST__", start_at: at("14:00"), end_at: at("14:30"), category: "rental", people: 2 }).select("id");
      const rid = r.data?.[0]?.id;
      let logs = await logsOf("reservations", rid);
      check("管理者の予約登録が履歴に残る（管理者のメールつき）", logs[0]?.action === "insert" && logs[0]?.actor_kind === "admin"
        && logs[0]?.actor_email?.toLowerCase() === env.TEST_ADMIN_EMAIL.toLowerCase() && logs[0]?.after?.name === "__TEST__", JSON.stringify(logs[0])?.slice(0, 120));
      await a.from("reservations").update({ people: 1 }).eq("id", rid);
      logs = await logsOf("reservations", rid);
      const upd = logs.find((x) => x.action === "update");
      check("変更は「変わった列」の前→後だけ記録（人数 2→1 と料金）", upd?.before?.people === 2 && upd?.after?.people === 1 && !("name" in (upd?.after ?? {})), JSON.stringify(upd)?.slice(0, 160));
      await a.from("reservations").update({ note: null }).eq("id", rid);
      check("何も変わらない更新は記録しない", (await logsOf("reservations", rid)).length === 2);
      await a.from("reservations").update({ deleted_at: new Date().toISOString() }).eq("id", rid);
      logs = await logsOf("reservations", rid);
      check("削除（論理削除）も記録される", !!logs.at(-1)?.after?.deleted_at, JSON.stringify(logs.at(-1))?.slice(0, 120));

      r = await book("20:30", "21:00");
      logs = await logsOf("reservations", r.data);
      check("一般の予約画面からの予約は「public」として記録（メールなし）", logs[0]?.actor_kind === "public" && logs[0]?.actor_email == null, JSON.stringify(logs[0])?.slice(0, 100));

      r = await a.from("closures").insert({ room_id: null, start_at: at("09:00"), end_at: at("09:30"), reason: "__TEST__" }).select("id");
      const cid = r.data?.[0]?.id;
      await a.from("closures").delete().eq("id", cid);
      logs = await logsOf("closures", cid);
      check("予約不可枠の追加・削除が記録される（削除は消す前の内容つき）", logs.length === 2 && logs[1]?.action === "delete" && logs[1]?.before?.reason === "__TEST__", JSON.stringify(logs)?.slice(0, 120));

      const anyLog = (await a.from("audit_log").select("id").order("id", { ascending: false }).limit(1)).data?.[0]?.id;
      r = await a.from("audit_log").insert({ actor_kind: "admin", table_name: "x", action: "insert" });
      check("管理者でも履歴を追加できない", !!r.error, desc(r));
      r = await a.from("audit_log").update({ actor_email: "x" }).eq("id", anyLog).select();
      check("管理者でも履歴を書き換えられない", denied(r), desc(r));
      r = await a.from("audit_log").delete().eq("id", anyLog).select();
      check("管理者でも履歴を削除できない", denied(r), desc(r));
      check("履歴は残っている", (await a.from("audit_log").select("id").eq("id", anyLog)).data?.length === 1);

      const cur = (await a.from("shop_settings").select("analysis_open, analysis_close").eq("id", 1).single()).data;
      r = await a.from("shop_settings").update(cur).eq("id", 1).select();
      check("管理者はお店の設定を更新できる（同じ値で確認）", r.data?.length === 1, desc(r));
      r = await a.from("shop_settings").update({ analysis_open: "21:00", analysis_close: "09:00" }).eq("id", 1).select();
      check("終了が開始より前の時間帯は拒否 (23514)", r.error?.code === "23514", desc(r));
    } else {
      console.log("\n⚠ migration 008 が未実行のため、変更履歴のテストはスキップ");
    }
    const pq = (room, s, e) => sb.rpc("public_quote", { p_room_id: room, p_start_at: at(s), p_end_at: at(e) });
    const has009 = !(await pq(ROOM, "10:00", "11:00")).error;
    if (has009) {
      console.log("--- 一般の予約画面の料金・試作の部屋の削除（migration 009）");
      const S9 = (await a.from("price_settings").select("*").eq("id", 1).single()).data;
      const taxed = (net) => net + Math.round((net * S9.tax_rate) / 100);
      r = await pq(ROOM, "10:00", "11:30");
      check(`一般の人も料金（税込）だけは取得できる：1時間30分 = ${S9.public_charge ? taxed(Math.round(S9.base_per_hour * 1.5)) : "（無料設定なので null）"}`,
        !r.error && r.data === (S9.public_charge ? taxed(Math.round(S9.base_per_hour * 1.5)) : null), desc(r));
      const hallPub = (await sb.from("rooms").select("id").eq("is_hall", true).limit(1)).data?.[0]?.id;
      if (hallPub && S9.public_charge) {
        r = await pq(hallPub, "10:00", "11:00");
        check("公開中のホールはホール料金（1人・追加楽器なし）", r.data === taxed(S9.hall_per_hour), desc(r));
      }
      r = await pq(999999, "10:00", "11:00");
      check("存在しない・非公開の部屋は料金を返さない (null)", !r.error && r.data === null, desc(r));
      r = await pq(ROOM, "10:00", "13:30");
      check("3時間を超える時間は料金を返さない (null)", !r.error && r.data === null, desc(r));
      try {
        await a.from("price_settings").update({ public_charge: false }).eq("id", 1);
        r = await pq(ROOM, "10:00", "11:00");
        check("「一般予約を有料にする」がオフなら料金を返さない (null)", !r.error && r.data === null, desc(r));
      } finally {
        await a.from("price_settings").update({ public_charge: S9.public_charge }).eq("id", 1);
      }
      r = await a.from("rooms").select("id").in("name", ["2階 練習室A", "2階 練習室B"]);
      check("試作用の「2階 練習室A／B」は削除されている", r.data?.length === 0, desc(r));
      r = await sb.from("rooms").select("name, is_public");
      check("一般の人に見える部屋はすべて公開中（1部屋以上）", r.data?.length >= 1 && r.data.every((x) => x.is_public), (r.data ?? []).map((x) => x.name).join(" / "));
      // 人数（migration 010）
      const has010 = !(await sb.rpc("public_quote", { p_room_id: ROOM, p_start_at: at("10:00"), p_end_at: at("11:00"), p_people: 2 })).error;
      if (has010) {
        console.log("--- 一般の予約画面の人数（migration 010）");
        const cap = (await a.from("rooms").select("capacity").eq("id", ROOM).single()).data?.capacity;
        r = await sb.rpc("public_quote", { p_room_id: ROOM, p_start_at: at("10:00"), p_end_at: at("11:00"), p_people: 2 });
        check("料金は人数で変わる（2人 = 基本＋2人目の追加）", r.data === (S9.public_charge ? taxed(S9.base_per_hour + S9.add_per_person) : null), desc(r));
        if (cap) {
          r = await sb.rpc("public_quote", { p_room_id: ROOM, p_start_at: at("10:00"), p_end_at: at("11:00"), p_people: cap + 1 });
          check("定員を超える人数の料金は返さない (null)", !r.error && r.data === null, desc(r));
          r = await book("19:00", "19:30", { p_people: cap + 1 });
          check(`定員（${cap}人）を超える人数の予約は拒否`, r.error?.code === "P0001", desc(r));
        }
        r = await book("19:00", "19:30", { p_people: 0 });
        check("0人の予約は拒否", r.error?.code === "P0001", desc(r));
        if (OTHER) {
          r = await book("10:00", "10:30", { p_room_id: OTHER, p_people: 2 });
          const ppl = r.error ? null : (await a.from("reservations").select("people, price_net").eq("id", r.data).single()).data;
          check("人数つきで予約でき、人数と料金が記録される", !r.error && ppl?.people === 2
            && ppl?.price_net === (S9.public_charge ? Math.round((S9.base_per_hour + S9.add_per_person) * 0.5) : 0), r.error ? desc(r) : JSON.stringify(ppl));
          r = await sb.rpc("create_reservation", { p_room_id: OTHER, p_start_at: at("11:00"), p_end_at: at("12:00"), p_name: "__TEST__" });
          check("人数を省いた予約（今までの画面）もそのまま使える（1人）", !r.error, desc(r));
        }
      } else {
        console.log("\n⚠ migration 010 が未実行のため、人数のテストはスキップ");
      }
    } else {
      console.log("\n⚠ migration 009 が未実行のため、一般の料金表示のテストはスキップ");
    }
    // ───────── テストデータ削除の関数（migration 011）・アカウント（パスワード変更） ─────────
    r = await sb.rpc("delete_test_data");
    if (r.error?.code === "PGRST202") {
      console.log("\n⚠ migration 011 が未実行のため、テストデータ削除の関数のテストはスキップ");
    } else {
      console.log("--- テストデータ削除の関数（migration 011）");
      check("一般の人はテストデータ削除の関数を呼べない", !!r.error, desc(r));
    }
    console.log("--- アカウント（パスワードの変更・権限の書き換え）");
    {
      const { c: u5, error: e5 } = await login(env.TEST_USER_EMAIL, env.TEST_USER_PASSWORD);
      if (!e5 && (await u5.rpc("is_admin")).data === false) {
        r = await u5.rpc("delete_test_data");
        if (r.error?.code !== "PGRST202") check("管理者でないユーザーはテストデータ削除の関数を呼べない", !!r.error, desc(r));
        // 自分のプロフィール情報（user_metadata）に role を書いても管理者にはならない（管理者の判定は admins 表だけ）
        await u5.auth.updateUser({ data: { role: "admin", is_admin: true } });
        check("updateUser で role: admin と書いても管理者にはなれない", (await u5.rpc("is_admin")).data === false);
        await u5.auth.updateUser({ data: { role: null, is_admin: null } });
        // 実際のパスワード変更（確認用の一般ユーザーで行い、最後に必ず元に戻す）
        const tmp = `${env.TEST_USER_PASSWORD}-Tmp9`;
        let changed = false;
        try {
          r = await u5.auth.updateUser({ password: tmp });
          changed = !r.error;
          check("ログイン中のユーザーは auth.updateUser で自分のパスワードを変えられる", changed, r.error ? `${r.error.code} ${r.error.message}` : "");
          if (changed) {
            const n = await login(env.TEST_USER_EMAIL, tmp);
            check("新しいパスワードでログインできる", !n.error, n.error?.message);
            await n.c.auth.signOut();
            const o = await login(env.TEST_USER_EMAIL, env.TEST_USER_PASSWORD);
            check("古いパスワードではログインできない", !!o.error);
          }
        } finally {
          if (changed) {
            const back = await login(env.TEST_USER_EMAIL, tmp);
            const rb = back.error ? back : await back.c.auth.updateUser({ password: env.TEST_USER_PASSWORD });
            check("テスト用ユーザーのパスワードを元に戻した", !rb.error, rb.error?.message);
            if (rb.error) console.log(`⚠ TEST_USER のパスワードが「元のパスワード-Tmp9」のままです。Supabase の Authentication から元に戻してください`);
            if (!back.error) await back.c.auth.signOut();
          }
        }
      }
      await u5.auth.signOut();
    }
    // ───────── 定期レッスン・講師・駐車場（migration 012）。テストデータは __TEST__・2099年だけ ─────────
    const has012 = !(await a.from("lessons").select("id").limit(1)).error;
    if (!has012) {
      console.log("\n⚠ migration 012 が未実行のため、定期レッスン・講師・駐車場のテストはスキップ");
    } else {
      console.log("--- 定期レッスン・講師・駐車場（migration 012）");
      const plusD = (n) => new Date(Date.parse(date + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10);
      const hm2 = (m) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
      const d1 = plusD(7);   // 定期の開始日（テスト日と同じ曜日。営業日であることはここまでのテストで確認済み）
      const wd = new Date(d1 + "T00:00:00Z").getUTCDay();
      const lf = (o = {}) => ({ student_name: "__TEST__", course: "__T_A__", teacher: "", room_id: ROOM, weekday: wd, start_time: "16:00", end_time: "17:00",
        plan_count: 4, monthly_fee: 12000, venue_rate: 25, parking: 5, starts_on: d1, ...o });
      const mk = (o, dry = false, horizon = 28) => a.rpc("create_lesson", { p_fields: lf(o), p_dry_run: dry, p_horizon_days: horizon });
      const S0 = (await a.from("shop_settings").select("lesson_buffer_min, parking_limit, parking_notice_threshold").eq("id", 1).single()).data;
      const lim = S0.parking_limit, buf = S0.lesson_buffer_min, pA = Math.max(1, lim - 4);
      const allOk = (x) => !x.error && (x.data ?? []).length > 0 && x.data.every((y) => y.ok);
      // 027 から、駐車場の上限は拒否ではなく警告：ok のまま、reason に「駐車場が◯台を超えています（最大◯台）」が入る
      const allParking = (x) => !x.error && (x.data ?? []).length > 0 && x.data.every((y) => y.ok && /^駐車場が\d+台を超えています（最大\d+台）$/.test(y.reason ?? "") && (y.reason ?? "").startsWith(`駐車場が${lim}台`));

      // 権限：一般の人・管理者でないユーザー・内部用の関数
      r = await sb.from("lessons").select("id");
      check("一般の人は定期レッスンを読めない", denied(r), desc(r));
      r = await sb.from("teachers").select("id");
      check("一般の人は講師マスタを読めない", denied(r), desc(r));
      r = await sb.from("teachers").insert({ name: "__TEST__講師" });
      check("一般の人は講師を追加できない", !!r.error, desc(r));
      for (const [label, fn, args] of [
        ["定期の登録（create_lesson）", "create_lesson", { p_fields: lf(), p_dry_run: true }],
        ["定期の編集（update_lesson）", "update_lesson", { p_id: 1, p_fields: lf() }],
        ["定期の終了（end_lesson）", "end_lesson", { p_id: 1, p_from: d1 }],
        ["仮押さえの延長（extend_lesson_holds）", "extend_lesson_holds", {}],
      ]) {
        r = await sb.rpc(fn, args);
        check(`一般の人は${label}を使えない`, !!r.error, desc(r));
      }
      const { c: u6 } = await login(env.TEST_USER_EMAIL, env.TEST_USER_PASSWORD);
      if ((await u6.rpc("is_admin")).data === false) {
        r = await u6.from("lessons").select("id");
        check("管理者でないユーザーは定期レッスンを読めない", denied(r), desc(r));
        r = await u6.from("teachers").insert({ name: "__TEST__講師" });
        check("管理者でないユーザーは講師を追加できない", !!r.error, desc(r));
        for (const [fn, args] of [["create_lesson", { p_fields: lf(), p_dry_run: true }], ["update_lesson", { p_id: 1, p_fields: lf() }],
                                  ["end_lesson", { p_id: 1, p_from: d1 }], ["extend_lesson_holds", {}]]) {
          r = await u6.rpc(fn, args);
          check(`管理者でないユーザーは ${fn} を使えない（管理者だけが使えます）`, !!r.error && /管理者だけ/.test(r.error.message), desc(r));
        }
      }
      await u6.auth.signOut();
      r = await a.rpc("_parking_total", { p_start: at("10:00", d1), p_end: at("11:00", d1), p_add: 1, p_exclude: null });
      check("内部用の関数（駐車場の計算）は管理者でも直接呼べない", !!r.error, desc(r));
      r = await a.rpc("_place_lesson_holds", { p_lesson_id: null, p_room_id: ROOM, p_weekday: wd, p_start: "10:00", p_end: "11:00", p_parking: 0, p_from: d1, p_to: d1, p_fields: {}, p_dry: true });
      check("内部用の関数（仮押さえの作成）は管理者でも直接呼べない", !!r.error, desc(r));

      // 講師マスタ
      r = await a.from("teachers").insert({ name: "__TEST__講師" }).select("id");
      check("管理者は講師を追加できる", !!r.data?.[0]?.id, desc(r));
      r = await a.from("teachers").insert({ name: "__TEST__講師" });
      check("同じ名前の講師は追加できない (23505)", r.error?.code === "23505", desc(r));

      // 登録：確認と登録
      r = await mk({ parking: pA }, true);
      check("定期の確認：1年分（テストでは4週先まで）の5回が仮押さえできる", !r.error && r.data?.length === 5 && r.data.every((x) => x.ok), desc(r));
      r = await a.from("lessons").select("id").eq("course", "__T_A__");
      check("確認だけ（dry run）では定期レッスンも作られない", r.data?.length === 0, desc(r));
      r = await mk({ parking: pA });
      check("登録すると5回分の仮押さえができる", !r.error && (r.data ?? []).filter((x) => x.ok && x.id).length === 5, desc(r));
      const lessonA = (await a.from("lessons").select("id, hold_until, plan_count, monthly_fee, venue_fee, venue_rate").eq("course", "__T_A__")).data?.[0];
      check("会場費は%から金額が自動計算される（12,000円の25% = 3,000円）", lessonA?.venue_fee === 3000 && Number(lessonA?.venue_rate) === 25, JSON.stringify(lessonA));
      const holds = (await a.from("reservations").select("id, status, category, parking, lesson_id, name").eq("lesson_id", lessonA?.id).order("start_at")).data ?? [];
      check("できた予約は「仮予約・通常レッスン・駐車場つき」で定期レッスンにつながる",
        holds.length === 5 && holds.every((x) => x.status === "tentative" && x.category === "lesson" && x.parking === pA && x.name === "__TEST__"), JSON.stringify(holds[0]));
      const au = (await a.from("audit_log").select("at").eq("table_name", "reservations").eq("action", "insert").in("row_id", holds.map((x) => String(x.id)))).data ?? [];
      check("1回の操作で作った仮押さえの履歴は同じ時刻で記録される（画面で1行にまとまる）", au.length === 5 && new Set(au.map((x) => x.at)).size === 1, `${au.length}件 / 時刻${new Set(au.map((x) => x.at)).size}種類`);

      // 一般の人から見える内容
      r = await sb.rpc("create_reservation", { p_room_id: ROOM, p_start_at: at("16:30", d1), p_end_at: at("17:30", d1), p_name: "__TEST__" });
      check("仮押さえの時間は一般の予約を拒否 (23P01)", r.error?.code === "23P01", desc(r));
      r = await sb.from("booked_slots").select("*").eq("room_id", ROOM).eq("start_at", at("16:00", d1));
      check("一般の人には仮押さえも時間帯だけが見える（名前・区分・駐車場は出ない）", r.data?.length === 1 && Object.keys(r.data[0]).sort().join(",") === "end_at,is_maint,room_id,start_at", desc(r));
      r = await a.from("reservations").insert({ room_id: ROOM, name: "__TEST__", start_at: at("20:00", d1), end_at: at("20:30", d1), parking: lim, lesson_id: lessonA?.id });
      check("予約の行から定期レッスンとのつながり（lesson_id）を直接書き込むことはできない（専用の関数だけ）", !!r.error, desc(r));

      // 入力の検証
      r = await mk({ course: "__T_V__", monthly_fee: 1000, venue_rate: null, venue_fee: 2000 }, true);
      check("会場費が月謝を超える定期は拒否 (23514)", r.error?.code === "23514", desc(r));
      r = await mk({ course: "__T_V__", plan_count: 5 }, true);
      check("プランは月2・3・4回だけ (23514)", r.error?.code === "23514", desc(r));
      r = await mk({ course: "__T_V__", start_time: "16:07", end_time: "17:00" }, true);
      check("時刻は5分単位（16:07は拒否） (23514)", r.error?.code === "23514", desc(r));

      // 駐車場の上限
      if (OTHER) {
        const overlapOpts = { course: "__T_B__", room_id: OTHER, start_time: "16:30", end_time: "17:30" };
        r = await mk({ ...overlapOpts, parking: 5 }, true);
        check(`駐車場：時間が重なるレッスンの合計（${pA}+5=${pA + 5}台）が上限（${lim}台）を超える日は、警告つき（ok のまま）で知らせる`, allParking(r), desc(r));
        r = await mk({ ...overlapOpts, parking: 5 }, false);
        check("上限を超えても、登録できる（拒否しない。警告の文つきで、仮押さえができる）", allParking(r) && (r.data ?? []).every((x) => x.id), desc(r));
        const lessonB0 = (await a.from("lessons").select("id").eq("course", "__T_B__")).data ?? [];
        check("上限を超えて登録した定期レッスンは作られている", lessonB0.length === 1, desc(r));
        if (lessonB0[0]) await a.rpc("end_lesson", { p_id: lessonB0[0].id, p_from: d1 });   // 以降のテストの台数に数えないよう、仮押さえを外す

        const touch = 17 * 60 + 2 * buf;
        r = await mk({ course: "__T_B__", room_id: OTHER, start_time: hm2(touch), end_time: hm2(touch + 60), parking: 5 }, true);
        check(`前後の余白（${buf}分）を挟んで離れていれば、同じ台数でも登録できる（余白どうしが接するだけなら重ならない）`, allOk(r), desc(r));
        if (buf > 0) {
          const near = 17 * 60 + buf;
          const nearArgs = { course: "__T_B__", room_id: OTHER, start_time: hm2(near), end_time: hm2(near + 60), parking: 5 };
          r = await mk(nearArgs, true);
          check(`余白も駐車場の利用時間に数える：A の終了(17:00)の${buf}分後に始まる別の部屋の定期も、余白が重なるので拒否`, allParking(r), desc(r));
          try {
            await a.from("shop_settings").update({ lesson_buffer_min: 0 }).eq("id", 1);
            r = await mk(nearArgs, true);
            check("設定で余白を0分にすると、同じ条件で登録できる", allOk(r), desc(r));
          } finally {
            await a.from("shop_settings").update({ lesson_buffer_min: buf }).eq("id", 1);
          }
        }
        r = await mk({ ...overlapOpts, parking: lim - pA }, false);
        check(`ちょうど上限（${pA}+${lim - pA}=${lim}台）までは登録できる`, allOk(r) || (r.data ?? []).filter((x) => x.ok).length === 5, desc(r));
        const third = rooms[2]?.id;
        if (third) {
          r = await mk({ course: "__T_C__", room_id: third, start_time: "16:30", end_time: "17:30", parking: 1 }, true);
          check(`あと1台でも上限（${lim}台）を超えれば拒否（3つ目の部屋・合計${lim + 1}台）`, allParking(r), desc(r));
        }
        r = await mk({ course: "__T_C__", room_id: OTHER, start_time: "20:00", end_time: "21:00", parking: lim }, true);
        check("時間が重ならなければ、上限いっぱいの台数でも登録できる", allOk(r), desc(r));
      }
      r = await a.rpc("update_lesson", { p_id: lessonA?.id, p_fields: lf({ parking: lim + 1 }) });
      check("上限を超える台数への変更も、拒否しない（警告だけ）", !r.error, desc(r));
      check("台数が変わっている", (await a.from("lessons").select("parking").eq("id", lessonA?.id).single()).data?.parking === lim + 1);
      r = await a.rpc("update_lesson", { p_id: lessonA?.id, p_fields: lf({ parking: pA }) });
      check("台数を元に戻せる", !r.error && (await a.from("lessons").select("parking").eq("id", lessonA?.id).single()).data?.parking === pA, desc(r));

      // 編集・終了・延長
      r = await a.rpc("update_lesson", { p_id: lessonA?.id, p_fields: lf({ teacher: "__T_TEACH__", plan_count: 3, monthly_fee: 15000, venue_rate: null, venue_fee: 3000 }) });
      check("定期レッスンの内容を変更できる", !r.error, desc(r));
      const la2 = (await a.from("lessons").select("venue_rate, plan_count").eq("id", lessonA?.id).single()).data;
      check("会場費の金額だけ入れると%が自動計算される（3,000 ÷ 15,000 = 20%）", Number(la2?.venue_rate) === 20 && la2?.plan_count === 3, JSON.stringify(la2));
      const h2 = (await a.from("reservations").select("teacher").eq("lesson_id", lessonA?.id).is("deleted_at", null)).data ?? [];
      check("変更はこれからの仮押さえにも反映される", h2.length === 5 && h2.every((x) => x.teacher === "__T_TEACH__"));

      r = await a.rpc("end_lesson", { p_id: lessonA?.id, p_from: plusD(7 + 14) });
      check("定期の終了：指定日以降の仮押さえを削除（3件）", r.data === 3, desc(r));
      r = await sb.rpc("create_reservation", { p_room_id: ROOM, p_start_at: at("16:30", plusD(21)), p_end_at: at("17:30", plusD(21)), p_name: "__TEST__" });
      check("終了した日の枠は一般貸出に開放される", !r.error, desc(r));
      const la3 = (await a.from("lessons").select("ends_on, auto_extend").eq("id", lessonA?.id).single()).data;
      check("終了日が入り、自動延長は止まる", la3?.ends_on === plusD(7 + 13) && la3?.auto_extend === false, JSON.stringify(la3));

      r = await mk({ course: "__T_X__", start_time: "12:00", end_time: "13:00", parking: 0 }, false, 14);
      const lessonX = (await a.from("lessons").select("id").eq("course", "__T_X__")).data?.[0]?.id;
      const countX = async () => (await a.from("reservations").select("id", { count: "exact", head: true }).eq("lesson_id", lessonX).is("deleted_at", null)).count;
      check("短い期間（2週先まで）で登録すると仮押さえは3件", !r.error && (await countX()) === 3, desc(r));
      r = await a.rpc("extend_lesson_holds", { p_lesson: lessonX });
      check("仮押さえの延長：作れなかった日はない", !r.error && (r.data ?? []).length === 0, desc(r));
      check("1年先まで延びる（開始日から365日後まで毎週 = 53件）", (await countX()) === 53, String(await countX()));
      await a.rpc("extend_lesson_holds", { p_lesson: lessonX });
      check("もう一度呼んでも増えない（足りない分だけ作る）", (await countX()) === 53);

      // 設定
      r = await a.from("shop_settings").update({ lesson_buffer_min: 7 }).eq("id", 1).select();
      check("前後の余白は5分単位だけ (23514)（7分は拒否）", r.error?.code === "23514", desc(r));
      r = await a.from("shop_settings").update({ parking_limit: 51 }).eq("id", 1).select();
      check("駐車場の上限は50台まで (23514)", r.error?.code === "23514", desc(r));
      r = await sb.from("shop_settings").select("parking_limit");
      check("一般の人は駐車場の設定を読めない", denied(r), desc(r));

      // ───────── 月末の確定・開放・臨時変更（migration 013） ─────────
      const probe = await a.rpc("confirm_lesson_months", { p_month: "2099-01-01", p_items: [] });
      if (probe.error?.code === "PGRST202") {
        console.log("\n⚠ migration 013 が未実行のため、月末の確定・臨時変更のテストはスキップ");
      } else {
        console.log("--- 月末の確定・開放・臨時変更（migration 013）");
        const jd = (iso) => new Date(Date.parse(iso) + 9 * 3600e3).toISOString().slice(0, 10);
        const hmOf = (iso) => new Date(Date.parse(iso) + 9 * 3600e3).toISOString().slice(11, 16);
        const confirmM = (month, items) => a.rpc("confirm_lesson_months", { p_month: `${month}-01`, p_items: items });
        const rowsOf = async (lessonId) => ((await a.from("reservations").select("id, status, start_at, end_at, room_id, moved_from, moved_from_room")
          .eq("lesson_id", lessonId).is("deleted_at", null).order("start_at")).data ?? []).map((x) => ({ ...x, day: jd(x.start_at) }));

        // 権限
        for (const [fn, args] of [["confirm_lesson_months", { p_month: "2099-01-01", p_items: [] }],
                                  ["move_lesson_session", { p_reservation: 1, p_start: at("09:00"), p_end: at("10:00"), p_room: ROOM }],
                                  ["unmove_lesson_session", { p_reservation: 1 }]]) {
          r = await sb.rpc(fn, args);
          check(`一般の人は ${fn} を使えない`, !!r.error, desc(r));
        }
        const { c: u7 } = await login(env.TEST_USER_EMAIL, env.TEST_USER_PASSWORD);
        if ((await u7.rpc("is_admin")).data === false) {
          for (const [fn, args] of [["confirm_lesson_months", { p_month: "2099-01-01", p_items: [] }],
                                    ["move_lesson_session", { p_reservation: 1, p_start: at("09:00"), p_end: at("10:00"), p_room: ROOM }],
                                    ["unmove_lesson_session", { p_reservation: 1 }]]) {
            r = await u7.rpc(fn, args);
            check(`管理者でないユーザーは ${fn} を使えない（管理者だけが使えます）`, !!r.error && /管理者だけ/.test(r.error.message), desc(r));
          }
        }
        await u7.auth.signOut();
        r = await a.rpc("confirm_lesson_months", { p_month: "2099-05-15", p_items: [] });
        check("月の1日以外を指定した確定は拒否", r.error?.code === "P0001", desc(r));

        // 定期レッスン Y（部屋 ROOM・14:00〜15:00・約5週）を作り、いちばん回の多い月で確定する
        r = await mk({ course: "__T_Y__", start_time: "14:00", end_time: "15:00", parking: 0 }, false, 42);   // 7回分：どれかの月に必ず4回以上ある
        const lessonY = (await a.from("lessons").select("id").eq("course", "__T_Y__")).data?.[0]?.id;
        let ys = await rowsOf(lessonY);
        const byMonth = ys.reduce((m, x) => ((m[x.day.slice(0, 7)] = [...(m[x.day.slice(0, 7)] ?? []), x]), m), {});
        const M = Object.keys(byMonth).sort((p, q) => byMonth[q].length - byMonth[p].length)[0];
        const inM = byMonth[M] ?? [];
        check("定期の仮押さえは最初「仮予約」", ys.length >= 5 && ys.every((x) => x.status === "tentative"), `${ys.length}件`);
        check("確定の対象にできる月に4回以上ある", inM.length >= 4, `${M}: ${inM.length}回`);
        const [d0, d1d, d2, d3] = inM.map((x) => x.day);

        r = await confirmM(M, [{ lesson: lessonY, days: [d0, d1d] }]);
        const res0 = r.data?.[0];
        check(`✓の2日を確定・残り${inM.length - 2}日を開放（確定2・開放${inM.length - 2}）`, !r.error && res0?.confirmed === 2 && res0?.released === inM.length - 2 && res0?.failures?.length === 0, desc(r));
        ys = await rowsOf(lessonY);
        const st = (d) => ys.find((x) => x.day === d)?.status;
        check("✓の日は「確定」、外した日は「開放」、ほかの月は仮予約のまま", st(d0) === "confirmed" && st(d1d) === "confirmed" && st(d2) === "released"
          && ys.filter((x) => !x.day.startsWith(M)).every((x) => x.status === "tentative"), ys.map((x) => `${x.day.slice(5)}:${x.status[0]}`).join(" "));
        const au2 = (await a.from("audit_log").select("at").eq("table_name", "reservations").eq("action", "update")
          .in("row_id", ys.filter((x) => x.status !== "tentative").map((x) => String(x.id)))).data ?? [];
        check("1回の確定の履歴は同じ時刻で記録される（画面で1行にまとまる）", au2.length >= inM.length && new Set(au2.map((x) => x.at)).size === 1, `${au2.length}件 / 時刻${new Set(au2.map((x) => x.at)).size}種類`);

        // 一般の人から見た開放
        r = await sb.from("booked_slots").select("start_at").eq("room_id", ROOM).eq("start_at", at("14:00", d0));
        check("確定した日は一般の空き状況に「予約済」として出る", r.data?.length === 1, desc(r));
        r = await sb.from("booked_slots").select("start_at").eq("room_id", ROOM).eq("start_at", at("14:00", d2));
        check("開放した日は一般の空き状況から消える（一般貸出に開放）", r.data?.length === 0, desc(r));
        r = await sb.rpc("create_reservation", { p_room_id: ROOM, p_start_at: at("14:00", d0), p_end_at: at("15:00", d0), p_name: "__TEST__" });
        check("確定した日の時間は一般の予約を拒否 (23P01)", r.error?.code === "23P01", desc(r));
        r = await sb.rpc("create_reservation", { p_room_id: ROOM, p_start_at: at("14:00", d2), p_end_at: at("15:00", d2), p_name: "__TEST__" });
        check("開放した日の時間は一般の予約が入る", !r.error, desc(r));
        r = await a.rpc("search_free_rooms", { p_date: d3, p_start_min: 14 * 60, p_minutes: 60, p_people: 1, p_keyword: "" });
        check("空き教室検索：開放した日は空きとして出る", d3 && !r.error && (r.data ?? []).some((x) => x.room_id === ROOM), desc(r));
        r = await a.rpc("search_free_rooms", { p_date: d0, p_start_min: 14 * 60, p_minutes: 60, p_people: 1, p_keyword: "" });
        check("空き教室検索：確定した日は空きに出ない", !r.error && !(r.data ?? []).some((x) => x.room_id === ROOM), desc(r));

        // ✓に戻すとき：埋まっている日だけ失敗、ほかは進む
        r = await confirmM(M, [{ lesson: lessonY, days: [d0, d1d, d2, ...(d3 ? [d3] : [])] }]);
        const res1 = r.data?.[0];
        check("開放した日を✓に戻すとき、一般の予約で埋まった日はその日だけ失敗として返る", !r.error && res1?.failures?.length === 1 && res1.failures[0].day === d2 && /埋まって/.test(res1.failures[0].reason), JSON.stringify(res1?.failures));
        ys = await rowsOf(lessonY);
        check("失敗した日は開放のまま、埋まっていない日は確定に戻る", ys.find((x) => x.day === d2)?.status === "released" && (!d3 || ys.find((x) => x.day === d3)?.status === "confirmed"));

        // 駐車場：開放した日は台数に数えない
        const third = rooms[2]?.id;
        if (OTHER && third) {
          const pOpts = { course: "__T_P__", room_id: OTHER, start_time: "14:00", end_time: "15:00", parking: pA };
          r = await mk(pOpts, false, 42);
          const lessonP = (await a.from("lessons").select("id").eq("course", "__T_P__")).data?.[0]?.id;
          const psM = (await rowsOf(lessonP)).filter((x) => x.day.startsWith(M));
          const qOpts = { course: "__T_Q__", room_id: third, start_time: "14:00", end_time: "15:00", parking: 5 };
          r = await mk(qOpts, true, 42);
          check(`駐車場：仮押さえのままの定期（${pA}台）と重なると、${pA + 5}台で上限（${lim}台）を超える（警告）`, allParking(r), desc(r));
          await confirmM(M, [{ lesson: lessonP, days: psM.slice(1).map((x) => x.day) }]);
          r = await mk(qOpts, true, 42);
          const dayOk = (day) => (r.data ?? []).find((x) => x.day === day)?.ok;
          const warnOf = (day) => (r.data ?? []).find((x) => x.day === day)?.reason ?? "";
          check("開放した日は駐車場の台数に数えない：その日だけ警告が出ず、ほかの日は上限を超える警告が出る（どの日も登録できる）",
            !r.error && dayOk(psM[0].day) === true && warnOf(psM[0].day) === "" && psM.slice(1).every((x) => dayOk(x.day) === true && warnOf(x.day).startsWith("駐車場が")), (r.data ?? []).map((x) => `${x.day.slice(5)}:${x.ok ? "○" : "×"}${x.reason ? "!" : ""}`).join(" "));
          r = await confirmM(M, [{ lesson: lessonP, days: psM.map((x) => x.day) }]);
          check("開放した日を✓に戻せる（ほかに台数を使う定期がなければ）", !r.error && r.data?.[0]?.failures?.length === 0, desc(r));
        }

        // 臨時変更
        ys = await rowsOf(lessonY);
        const row0 = ys.find((x) => x.day === d0), row1 = ys.find((x) => x.day === d1d);
        const nextDay = (d) => new Date(Date.parse(d + "T00:00:00Z") + 864e5).toISOString().slice(0, 10);
        const mvArgs = (row, day, s, e, room = ROOM) => ({ p_reservation: row.id, p_start: at(s, day), p_end: at(e, day), p_room: room });
        r = await a.rpc("move_lesson_session", mvArgs(row0, nextDay(d0), "09:00", "10:00"));
        check("臨時変更：その1回だけ別の日時に移せる", !r.error, desc(r));
        const mv0 = (await a.from("reservations").select("status, start_at, moved_from, moved_from_room, room_id").eq("id", row0.id).single()).data;
        check("移した回は「確定」・元の日時と部屋が記録される", mv0?.status === "confirmed" && jd(mv0.start_at) === nextDay(d0) && hmOf(mv0.start_at) === "09:00"
          && jd(mv0.moved_from) === d0 && hmOf(mv0.moved_from) === "14:00" && mv0.moved_from_room === ROOM, JSON.stringify(mv0));
        r = await sb.rpc("create_reservation", { p_room_id: ROOM, p_start_at: at("14:00", d0), p_end_at: at("15:00", d0), p_name: "__TEST__" });
        check("元の枠は空いて、一般の予約が入る（一般貸出に開放）", !r.error, desc(r));
        r = await a.rpc("move_lesson_session", mvArgs(row1, d0, "14:00", "15:00"));
        check("移した先が、ほかの予約（一般の予約）と重なる変更は拒否 (23P01)", r.error?.code === "23P01", desc(r));
        r = await a.rpc("unmove_lesson_session", { p_reservation: row0.id });
        check("元の枠が埋まっていると、元に戻せない (23P01)", r.error?.code === "23P01", desc(r));
        r = await confirmM(M, [{ lesson: lessonY, days: [] }]);
        check("月末の確定は臨時変更した回に触らない（確定のまま）", (await a.from("reservations").select("status").eq("id", row0.id).single()).data?.status === "confirmed", desc(r));

        // 別の回で、移す→元に戻す
        r = await a.rpc("move_lesson_session", mvArgs(row1, nextDay(d1d), "08:00", "09:00"));
        r = await a.rpc("unmove_lesson_session", { p_reservation: row1.id });
        const back = (await a.from("reservations").select("status, start_at, end_at, room_id, moved_from, moved_from_room").eq("id", row1.id).single()).data;
        check("元に戻す：元の日時・部屋・長さ（1時間）に戻り、臨時変更の記録は消える", !r.error && jd(back?.start_at) === d1d && hmOf(back.start_at) === "14:00" && hmOf(back.end_at) === "15:00"
          && back.room_id === ROOM && back.moved_from === null, JSON.stringify(back));
        r = await a.rpc("move_lesson_session", mvArgs(row1, d1d, "15:00", "14:00"));
        check("終了が開始より前は拒否", r.error?.code === "P0001", desc(r));
        r = await a.rpc("move_lesson_session", mvArgs(row1, d1d, "15:07", "16:07"));
        check("5分単位でない時刻は拒否", r.error?.code === "P0001", desc(r));
        r = await a.rpc("move_lesson_session", { p_reservation: main?.id, p_start: at("09:00", d1d), p_end: at("10:00", d1d), p_room: ROOM });
        check("定期レッスンの回ではない予約は臨時変更できない", r.error?.code === "P0001" && /定期レッスン/.test(r.error.message), desc(r));
        r = await a.rpc("unmove_lesson_session", { p_reservation: row1.id });
        check("臨時変更していない回は「元に戻す」できない", r.error?.code === "P0001", desc(r));
      }

      // ───────── 警告を出し始める日（migration 014） ─────────
      const probe14 = await a.from("shop_settings").select("lesson_warn_from_day").eq("id", 1).single();
      if (probe14.error) {
        console.log("\n⚠ migration 014 が未実行のため、警告を出し始める日のテストはスキップ");
      } else {
        console.log("--- 警告を出し始める日（migration 014）");
        const w0 = probe14.data.lesson_warn_from_day;
        r = await sb.from("shop_settings").select("lesson_warn_from_day");
        check("一般の人は警告を出し始める日の設定を読めない", denied(r), desc(r));
        const { c: u8 } = await login(env.TEST_USER_EMAIL, env.TEST_USER_PASSWORD);
        if ((await u8.rpc("is_admin")).data === false) {
          r = await u8.from("shop_settings").update({ lesson_warn_from_day: 5 }).eq("id", 1).select();
          check("管理者でないユーザーは変えられない", denied(r), desc(r));
        }
        await u8.auth.signOut();
        for (const bad of [0, 29]) {
          r = await a.from("shop_settings").update({ lesson_warn_from_day: bad }).eq("id", 1).select();
          check(`${bad}日は拒否（1〜28日だけ）(23514)`, r.error?.code === "23514", desc(r));
        }
        try {
          r = await a.from("shop_settings").update({ lesson_warn_from_day: 15 }).eq("id", 1).select("lesson_warn_from_day");
          check("管理者は 1〜28日の間で変えられる（15日）", r.data?.[0]?.lesson_warn_from_day === 15, desc(r));
        } finally {
          await a.from("shop_settings").update({ lesson_warn_from_day: w0 }).eq("id", 1);
        }
        check("テストのあと、設定は元の値に戻っている", (await a.from("shop_settings").select("lesson_warn_from_day").eq("id", 1).single()).data?.lesson_warn_from_day === w0);
      }

      // ───────── 定期レッスンの前後の余白・駐車場の案内（migration 015） ─────────
      const info15 = (from, to) => sb.rpc("public_lesson_info", { p_from: from, p_to: to });
      const probe15 = await info15(d1, d1);
      const third15 = rooms[2]?.id, th15 = S0.parking_notice_threshold, pW = th15 + 1;
      if (probe15.error?.code === "PGRST202") {
        console.log("\n⚠ migration 015 が未実行のため、定期レッスンの前後の余白・駐車場の案内のテストはスキップ");
      } else if (!third15 || pW > lim || S0.lesson_buffer_min <= 0 || openM > 10 * 60 || closeM < 13 * 60) {
        console.log("\n⚠ 3つ目の公開の部屋・設定・営業時間の条件が合わないため、前後の余白のテストはスキップ");
      } else {
        console.log("--- 定期レッスンの前後の余白・駐車場の案内（migration 015）");
        const buf = S0.lesson_buffer_min;
        const hmI = (iso) => new Date(Date.parse(iso) + 9 * 3600e3).toISOString().slice(11, 16);
        const jdI = (iso) => new Date(Date.parse(iso) + 9 * 3600e3).toISOString().slice(0, 10);
        const dA = d1, dB = plusD(14), dC = plusD(21);   // 定期 W の3日（d1・d1+7 は plusD(7)・plusD(14)、最後が plusD(21)）
        const bk = (s, e, d = dA, room = third15) => sb.rpc("create_reservation", { p_room_id: room, p_start_at: at(s, d), p_end_at: at(e, d), p_name: "__TEST__" });
        const winFrom = hmm(660 - buf), winTo = hmm(720 + buf);

        r = await mk({ course: "__T_W__", room_id: third15, start_time: "11:00", end_time: "12:00", parking: pW }, false, 14);
        const lessonW = (await a.from("lessons").select("id").eq("course", "__T_W__")).data?.[0]?.id;
        check(`駐車場つきの定期（3つ目の部屋・11:00〜12:00・${pW}台）が登録できる`, !r.error && !!lessonW, desc(r));

        // 一般の人が読める内容
        r = await info15(dA, dA);
        const rowsI = r.data ?? [];
        check("一般の人は時間帯だけを読める（列は kind・room_id・start_at・end_at だけ。名前・講師・台数は出ない）",
          !r.error && rowsI.length > 0 && rowsI.every((x) => Object.keys(x).sort().join(",") === "end_at,kind,room_id,start_at"), desc(r));
        const bufRows = rowsI.filter((x) => x.kind === "buffer" && x.room_id === third15);
        check(`余白の帯：レッスンの前（${winFrom}〜11:00）と後（12:00〜${winTo}）`, bufRows.length === 2
          && bufRows.some((x) => hmI(x.start_at) === winFrom && hmI(x.end_at) === "11:00") && bufRows.some((x) => hmI(x.start_at) === "12:00" && hmI(x.end_at) === winTo),
          bufRows.map((x) => `${hmI(x.start_at)}-${hmI(x.end_at)}`).join(" "));
        check(`駐車場が利用できない時間帯：前後の余白を含む（${winFrom}〜${winTo}）。台数そのものは返らない`,
          rowsI.some((x) => x.kind === "parking_busy" && x.room_id === null && hmI(x.start_at) === winFrom && hmI(x.end_at) === winTo));
        r = await a.from("rooms").insert({ name: "__TEST__", color: "#6b6b6b", is_public: false, sort_order: 999 }).select("id");
        const privRoom = r.data?.[0]?.id;
        await mk({ course: "__T_PV__", room_id: privRoom, start_time: "11:00", end_time: "12:00", parking: 0 }, false, 14);
        r = await info15(dA, dA);
        check("非公開の部屋の余白は出ない", !!privRoom && !(r.data ?? []).some((x) => x.room_id === privRoom), desc(r));
        r = await info15(dA, plusD(7 + 40));
        check("日付の範囲は31日まで", r.error?.code === "P0001", desc(r));

        // 一般の予約：余白は拒否、レッスンそのものは今までどおり重複エラー、外側は予約できる
        r = await bk("10:30", "11:00");
        check("余白（レッスンの前）にかかる一般の予約は拒否（準備のため予約できません）", r.error?.code === "P0001" && /準備/.test(r.error.message), desc(r));
        r = await bk("12:00", "12:30");
        check("余白（レッスンの後）にかかる一般の予約は拒否", r.error?.code === "P0001" && /準備/.test(r.error.message), desc(r));
        r = await bk("11:30", "12:30");
        check("レッスンそのものと重なる予約は、今までどおり重複 (23P01)", r.error?.code === "23P01", desc(r));
        const outB = 660 - buf - 30, outA = 720 + buf;
        if (outB >= openM) {
          r = await bk(hmm(outB), hmm(outB + 30));
          check(`余白の外（前：${hmm(outB)}〜${hmm(outB + 30)}）は予約できる`, !r.error, desc(r));
        }
        if (outA + 30 <= closeM) {
          r = await bk(hmm(outA), hmm(outA + 30));
          check(`余白の外（後：${hmm(outA)}〜${hmm(outA + 30)}）は予約できる`, !r.error, desc(r));
        }
        r = await bk("10:30", "11:00", plusD(28), third15);
        check("定期のない日の同じ時間は予約できる（余白は定期のある日だけ）", !r.error, desc(r));

        // 管理者は詰めて入れられる
        r = await a.from("reservations").insert({ room_id: third15, name: "__TEST__", start_at: at("10:30", dC), end_at: at("11:00", dC) });
        check("管理者の登録は余白を空けずに詰めて入れられる", !r.error, desc(r));

        // 設定：余白0分
        try {
          await a.from("shop_settings").update({ lesson_buffer_min: 0 }).eq("id", 1);
          r = await info15(dB, dB);
          check("余白を0分にすると、余白の帯は出ない", !(r.data ?? []).some((x) => x.kind === "buffer" && x.room_id === third15), desc(r));
          check("駐車場の時間帯も余白なしの 11:00〜12:00 になる", (r.data ?? []).some((x) => x.kind === "parking_busy" && hmI(x.start_at) === "11:00" && hmI(x.end_at) === "12:00"));
          r = await bk("10:30", "11:00", dB);
          check("余白を0分にすると、レッスンの直前でも一般の予約が入る", !r.error, desc(r));
        } finally {
          await a.from("shop_settings").update({ lesson_buffer_min: buf }).eq("id", 1);
        }
        // 設定：案内の切り替え台数
        try {
          await a.from("shop_settings").update({ parking_notice_threshold: pW }).eq("id", 1);
          r = await info15(dA, dA);
          check(`切り替え台数を${pW}台にすると、${pW}台ちょうどの時間帯は「利用できない」に出ない（超えたときだけ）`,
            !(r.data ?? []).some((x) => x.kind === "parking_busy" && hmI(x.end_at) > winFrom && hmI(x.start_at) < winTo), desc(r));
        } finally {
          await a.from("shop_settings").update({ parking_notice_threshold: th15 }).eq("id", 1);
        }
        check("テストのあと、余白・切り替え台数の設定は元の値に戻っている",
          JSON.stringify((await a.from("shop_settings").select("lesson_buffer_min, parking_notice_threshold").eq("id", 1).single()).data) === JSON.stringify({ lesson_buffer_min: buf, parking_notice_threshold: th15 }));

        // 開放した日は余白も駐車場の時間帯も出ない
        const wLast = ((await a.from("reservations").select("id, start_at").eq("lesson_id", lessonW)).data ?? []).find((x) => jdI(x.start_at) === dC);
        r = await a.from("reservations").update({ status: "released" }).eq("id", wLast?.id).select("status");
        const rel = await info15(dC, dC);
        check("開放した日は、余白も駐車場が利用できない時間帯も出ない", !r.error && !(rel.data ?? []).some((x) => (x.kind === "buffer" && x.room_id === third15)
          || (x.kind === "parking_busy" && hmI(x.end_at) > winFrom && hmI(x.start_at) < winTo)), desc(rel));
      }

      // ───────── 会場費の請求（migration 016）。テストデータは __TEST__・2099年だけ ─────────
      const probe16 = await a.rpc("generate_lesson_bills", { p_month: "2098-01-01" });
      if (probe16.error?.code === "PGRST202") {
        console.log("\n⚠ migration 016 が未実行のため、会場費の請求のテストはスキップ");
      } else {
        console.log("--- 会場費の請求（migration 016）");
        const mB = d1.slice(0, 7), monthB = `${mB}-01`;
        const billsOf = async () => ((await a.from("lesson_bills").select("id, lesson_id, month, student_name, course, plan_count, monthly_fee, venue_rate, venue_fee, status, paid_on, note")
          .eq("month", monthB)).data ?? []);

        // 権限
        r = await sb.from("lesson_bills").select("id");
        check("一般の人は会場費の請求を読めない", denied(r), desc(r));
        r = await sb.rpc("generate_lesson_bills", { p_month: monthB });
        check("一般の人は請求を作れない", !!r.error, desc(r));
        r = await sb.from("lesson_bills").update({ status: "paid" }).eq("id", 1).select();
        check("一般の人は入金の状況を変えられない", denied(r), desc(r));
        const { c: u9 } = await login(env.TEST_USER_EMAIL, env.TEST_USER_PASSWORD);
        if ((await u9.rpc("is_admin")).data === false) {
          r = await u9.from("lesson_bills").select("id");
          check("管理者でないユーザーは会場費の請求を読めない", denied(r), desc(r));
          r = await u9.rpc("generate_lesson_bills", { p_month: monthB });
          check("管理者でないユーザーは請求を作れない（管理者だけが使えます）", !!r.error && /管理者だけ/.test(r.error.message), desc(r));
          r = await u9.from("lesson_bills").update({ status: "paid", paid_on: "2099-01-01" }).eq("month", monthB).select();
          check("管理者でないユーザーは入金の状況を変えられない", denied(r), desc(r));
        }
        await u9.auth.signOut();
        r = await a.rpc("generate_lesson_bills", { p_month: `${mB}-15` });
        check("月の1日以外を指定した請求の作成は拒否", r.error?.code === "P0001", desc(r));

        // 請求の作成：対象の定期だけ・未設定は作らず件数を返す・二重に作らない
        await mk({ course: "__T_N__", start_time: "21:00", end_time: "22:00", parking: 0, plan_count: null, monthly_fee: null, venue_rate: null }, false, 14);
        r = await a.rpc("generate_lesson_bills", { p_month: monthB });
        const g1 = r.data?.[0];
        const billsB = await billsOf();
        check("その月に回がある定期レッスンの請求ができる（3件以上）。会場費が未設定の定期は作らず、件数を返す", !r.error && g1?.created >= 3 && g1.created === billsB.length && g1.skipped >= 1, JSON.stringify(g1));
        const billY = billsB.find((x) => x.course === "__T_Y__");
        check("請求は作った時点の内容を写す（月謝12,000円・会場費3,000円（25%）・プラン月4回・未収・入金日なし）",
          billY?.monthly_fee === 12000 && billY?.venue_fee === 3000 && Number(billY?.venue_rate) === 25 && billY?.plan_count === 4 && billY?.status === "unpaid" && billY?.paid_on === null, JSON.stringify(billY));
        r = await a.rpc("generate_lesson_bills", { p_month: monthB });
        check("もう一度作っても二重には作らない（作成0・既存はそのまま）", !r.error && r.data?.[0]?.created === 0 && r.data?.[0]?.existing === billsB.length && (await billsOf()).length === billsB.length, JSON.stringify(r.data?.[0]));
        r = await a.rpc("generate_lesson_bills", { p_month: "2098-01-01" });
        check("対象のない月は何も作らない", !r.error && r.data?.[0]?.created === 0 && r.data?.[0]?.existing === 0 && r.data?.[0]?.skipped === 0, JSON.stringify(r.data?.[0]));

        // 定期レッスンのあとからの変更は、作った請求を変えない
        const lessonY = (await a.from("lessons").select("id").eq("course", "__T_Y__")).data?.[0]?.id;
        await a.rpc("update_lesson", { p_id: lessonY, p_fields: lf({ course: "__T_Y__", plan_count: 3, monthly_fee: 20000, venue_rate: null, venue_fee: 5000, parking: 0 }) });
        r = await a.rpc("generate_lesson_bills", { p_month: monthB });
        const billY2 = (await billsOf()).find((x) => x.course === "__T_Y__");
        check("定期レッスンの月謝・会場費を変えても、作った請求は変わらない（3,000円のまま）", billY2?.venue_fee === 3000 && billY2?.monthly_fee === 12000 && billY2?.plan_count === 4, JSON.stringify(billY2));

        // 入金・金額・備考の更新と、検証
        r = await a.from("lesson_bills").update({ status: "paid", paid_on: "2099-01-15" }).eq("id", billY.id).select("status, paid_on");
        check("入金済にして入金日を付けられる", r.data?.[0]?.status === "paid" && r.data?.[0]?.paid_on === "2099-01-15", desc(r));
        r = await a.from("lesson_bills").update({ status: "unpaid" }).eq("id", billY.id).select();
        check("入金日を残したまま「未収」にはできない (23514)", r.error?.code === "23514", desc(r));
        r = await a.from("lesson_bills").update({ status: "unpaid", paid_on: null }).eq("id", billY.id).select("status");
        check("未収に戻せる（入金日は消える）", r.data?.[0]?.status === "unpaid", desc(r));
        r = await a.from("lesson_bills").update({ status: "refunded" }).eq("id", billY.id).select();
        check("決まった状況（未収・入金済）以外は拒否 (23514)", r.error?.code === "23514", desc(r));
        r = await a.from("lesson_bills").update({ venue_fee: 13000 }).eq("id", billY.id).select();
        check("会場費が月謝を超える金額は拒否 (23514)", r.error?.code === "23514", desc(r));
        r = await a.from("lesson_bills").update({ venue_fee: -1 }).eq("id", billY.id).select();
        check("マイナスの会場費は拒否 (23514)", r.error?.code === "23514", desc(r));
        r = await a.from("lesson_bills").update({ venue_fee: 2500, venue_rate: 20.83, note: "__TEST__ 月の途中から" }).eq("id", billY.id).select("venue_fee, note");
        check("金額と備考を直せる", r.data?.[0]?.venue_fee === 2500 && /途中/.test(r.data?.[0]?.note ?? ""), desc(r));
        r = await a.from("lesson_bills").update({ student_name: "x" }).eq("id", billY.id).select();
        check("生徒名・対象月・どの定期かは書き換えられない", !!r.error, desc(r));
        r = await a.from("lesson_bills").insert({ lesson_id: lessonY, month: "2099-02-01", student_name: "__TEST__", venue_fee: 1 });
        check("請求を直接追加することはできない（専用の関数だけ）", !!r.error, desc(r));
        r = await a.from("lesson_bills").delete().eq("id", billY.id).select();
        check("請求を削除することはできない", denied(r), desc(r));
        const au3 = (await a.from("audit_log").select("action, after").eq("table_name", "lesson_bills").eq("row_id", String(billY.id))).data ?? [];
        check("請求の作成と入金・金額の変更が変更履歴に残る", au3.some((x) => x.action === "insert") && au3.filter((x) => x.action === "update").length >= 3, `${au3.length}件`);
      }

      // ───────── 一般来店の行：来店予定・不在（migration 017）。テストデータは __TEST__・2099年だけ ─────────
      const probe17 = await a.from("visits").select("id").limit(1);
      if (probe17.error) {
        console.log("\n⚠ migration 017 が未実行のため、来店予定・不在のテストはスキップ");
      } else {
        console.log("--- 一般来店の行：来店予定・不在（migration 017）");
        const insV = (o = {}) => a.from("visits").insert({ visit_at: at("15:00", d1), name: "__TEST__", ...o }).select("id");
        const insA = (o = {}) => a.from("absences").insert({ staff_name: "__TEST__", start_at: at("13:00", d1), end_at: at("15:00", d1), ...o }).select("id");

        // 権限：一般の人・管理者でないユーザーは、読むことも書くこともできない（一般の画面には何も出ない）
        r = await sb.from("visits").select("id");
        check("一般の人は来店予定を読めない", denied(r), desc(r));
        r = await sb.from("absences").select("id");
        check("一般の人は不在を読めない", denied(r), desc(r));
        r = await sb.from("visits").insert({ visit_at: at("15:00", d1), name: "__TEST__" });
        check("一般の人は来店予定を追加できない", !!r.error, desc(r));
        r = await sb.from("absences").insert({ staff_name: "__TEST__", start_at: at("13:00", d1), end_at: at("15:00", d1) });
        check("一般の人は不在を追加できない", !!r.error, desc(r));
        const { c: u10 } = await login(env.TEST_USER_EMAIL, env.TEST_USER_PASSWORD);
        if ((await u10.rpc("is_admin")).data === false) {
          r = await u10.from("visits").select("id");
          check("管理者でないユーザーは来店予定を読めない", denied(r), desc(r));
          r = await u10.from("absences").select("id");
          check("管理者でないユーザーは不在を読めない", denied(r), desc(r));
          r = await u10.from("visits").insert({ visit_at: at("15:00", d1), name: "__TEST__" });
          check("管理者でないユーザーは来店予定を追加できない", !!r.error, desc(r));
          r = await u10.from("absences").insert({ staff_name: "__TEST__", start_at: at("13:00", d1), end_at: at("15:00", d1) });
          check("管理者でないユーザーは不在を追加できない", !!r.error, desc(r));
        }
        await u10.auth.signOut();

        // 管理者：登録と入力の検証
        r = await insV({ contact: "000-0000", purpose: "repair", cars: 2, stay_minutes: 30, note: "n", staff: "s" });
        const vid = r.data?.[0]?.id;
        check("来店予定を登録できる（名前・連絡先・目的・お車・在店時間・備考・受付担当）", !!vid, desc(r));
        for (const [label, o] of [
          ["存在しない来店の目的", { purpose: "x" }], ["マイナスの台数", { cars: -1 }], ["21台", { cars: 21 }],
          ["15分単位でない在店時間（20分）", { stay_minutes: 20 }], ["15分未満の在店時間（0分）", { stay_minutes: 0 }],
          ["15分単位でない来店時刻（15:10）", { visit_at: at("15:10", d1) }], ["空の名前", { name: "  " }], ["51文字の名前", { name: "あ".repeat(51) }],
        ]) {
          r = await insV(o);
          check(`来店予定：${label}は拒否 (23514)`, r.error?.code === "23514", desc(r));
        }
        r = await insA();
        const aid = r.data?.[0]?.id;
        check("不在を登録できる（担当者・13:00〜15:00）", !!aid, desc(r));
        for (const [label, o] of [
          ["終了が開始より前", { start_at: at("15:00", d1), end_at: at("13:00", d1) }], ["15分単位でない開始（13:10）", { start_at: at("13:10", d1) }],
          ["空の担当者", { staff_name: " " }], ["41文字の理由", { reason: "あ".repeat(41) }],
        ]) {
          r = await insA(o);
          check(`不在：${label}は拒否 (23514)`, r.error?.code === "23514", desc(r));
        }

        // 来店予定は部屋を使わない：部屋の予約・駐車場の上限・一般の画面の案内には影響しない
        if (third15) {
          r = await a.from("visits").insert({ visit_at: at("19:00", d1), name: "__TEST__", cars: lim, purpose: "trial" }).select("id");
          const big = r.data?.[0]?.id;
          check(`来店予定の車が上限（${lim}台）分あっても登録できる（駐車場の上限で拒否しない）`, !!big, desc(r));
          r = await mk({ course: "__T_V__", room_id: third15, start_time: "19:00", end_time: "20:00", parking: lim }, true, 14);
          check(`同じ時刻に定期レッスン（${lim}台）を登録できる：来店予定の車は上限の判定に入らない`, !r.error && (r.data ?? []).length > 0 && r.data.every((x) => x.ok), desc(r));
          r = await info15(d1, d1);
          check("一般の画面の駐車場の案内にも来店予定の車は入らない（19:00台に「利用できない」時間帯が出ない）",
            !r.error && !(r.data ?? []).some((x) => x.kind === "parking_busy" && new Date(x.start_at).getTime() < Date.parse(at("20:00", d1)) && new Date(x.end_at).getTime() > Date.parse(at("18:30", d1))), desc(r));
          r = await sb.rpc("create_reservation", { p_room_id: third15, p_start_at: at("19:00", d1), p_end_at: at("19:30", d1), p_name: "__TEST__" });
          check("来店予定と同じ時刻でも、部屋の予約は一般の人から普通に入る（部屋の重なり判定に入らない。閉店が19:30より早い店では確認を省く）", closeM < 19 * 60 + 30 || !r.error, desc(r));
        }

        // 削除・書き換え・履歴
        r = await a.from("visits").update({ deleted_at: "2000-01-01T00:00:00Z" }).eq("id", vid).select("deleted_at");
        const delAt = r.data?.[0]?.deleted_at;
        check("削除（論理削除）できる。削除日時は DB が今の時刻で記録する", !!delAt && !delAt.startsWith("2000"), desc(r));
        r = await a.from("visits").delete().eq("id", vid).select();
        check("来店予定の行そのものは削除できない（行は残る）", denied(r), desc(r));
        r = await a.from("visits").update({ created_at: "2000-01-01T00:00:00Z" }).eq("id", vid).select();
        check("作成日時は書き換えられない", !!r.error, desc(r));
        r = await a.from("absences").update({ deleted_at: new Date().toISOString() }).eq("id", aid).select("deleted_at");
        check("不在も削除（論理削除）できる", !!r.data?.[0]?.deleted_at, desc(r));
        const au4 = (await a.from("audit_log").select("action, table_name").in("table_name", ["visits", "absences"]).in("row_id", [String(vid), String(aid)])).data ?? [];
        check("来店予定・不在の追加と削除が変更履歴に残る", au4.filter((x) => x.table_name === "visits").length >= 2 && au4.filter((x) => x.table_name === "absences").length >= 2, `${au4.length}件`);
      }

      // ───────── 027：定期レッスンの2件重なり／駐車場は警告だけ ─────────
      console.log("--- 定期レッスンの2件重なり・駐車場は警告だけ（migration 027）");
      {
        const d27 = plusD(84);   // dS（70日後）より後の、同じ曜日の日。部屋 ROOM の時間は、ここでだけ使う
        const mk27 = (course, s, e, o = {}, dry = false) => a.rpc("create_lesson", { p_fields: lf({ course, start_time: s, end_time: e, starts_on: d27, parking: 0, ...o }), p_dry_run: dry, p_horizon_days: 7 });
        const day27 = (x) => (x.data ?? []).find((y) => y.day === d27);
        const ids27 = [];
        const reg27 = async (course, s, e, o = {}) => { const x = await mk27(course, s, e, o); const l = (await a.from("lessons").select("id").eq("course", course)).data?.[0]?.id; if (l) ids27.push(l); return x; };
        const rowAt = async (lid, hm) => (await a.from("reservations").select("id, start_at, status").eq("lesson_id", lid).is("deleted_at", null)).data?.find((x) => Date.parse(x.start_at) === Date.parse(at(hm, d27)));
        const lessonsAt = async (hm) => ((await a.from("reservations").select("id, lesson_id, start_at").eq("room_id", ROOM).is("deleted_at", null).not("status", "in", "(cancelled,released)").not("lesson_id", "is", null).gte("start_at", at("00:00", d27)).lt("start_at", at("23:59", d27)).limit(1000)).data ?? []).filter((x) => Date.parse(x.start_at) === Date.parse(at(hm, d27)));
        const bad = (x) => x.error?.code === "23P01";
        const pk = Math.floor(lim / 2) + 1;   // 2件重ねると、合計 pk×2 台で上限を超える

        // 1件目・2件目：同じ部屋・同じ時間に2件まで
        r = await reg27("__T_O1__", "10:00", "11:00", { parking: pk });
        check("2件重ね①：1件目は登録できる", !r.error && day27(r)?.ok === true && !!day27(r)?.id, desc(r));
        r = await mk27("__T_O2__", "10:00", "11:00", { parking: pk }, true);
        check("2件重ね②：同じ部屋・同じ時間の2件目は、確認で登録できる（重複ではない）。台数の合計が上限を超えるので、警告つき", day27(r)?.ok === true && (day27(r)?.reason ?? "").startsWith(`駐車場が${lim}台を超えています（最大`), desc(r));
        r = await reg27("__T_O2__", "10:00", "11:00", { parking: pk });
        check("2件重ね③：2件目も登録できる（警告つきで、仮押さえができる）", !r.error && day27(r)?.ok === true && !!day27(r)?.id, desc(r));
        check("同じ部屋・同じ時間に、定期レッスンが2件入っている", (await lessonsAt("10:00")).length === 2);
        // 3件目は拒否
        r = await mk27("__T_O3__", "10:00", "11:00", {}, true);
        check("3件目は拒否（確認：重複の理由つき）", day27(r)?.ok === false && (day27(r)?.reason ?? "").startsWith("重複"), desc(r));
        r = await reg27("__T_O3__", "10:00", "11:00");
        check("3件目は登録されない（その日の仮押さえはできない）", day27(r)?.ok === false && (await lessonsAt("10:00")).length === 2, desc(r));
        // ずれて重なる3件（同時に3件になる時刻がある）は拒否
        r = await mk27("__T_O4__", "10:30", "11:30", {}, true);
        check("ずれて重なる3件目（10:30〜11:30）も、同時に3件になる時刻があるので拒否", day27(r)?.ok === false && (day27(r)?.reason ?? "").startsWith("重複"), desc(r));
        r = await mk27("__T_O4__", "09:30", "10:15", {}, true);
        check("手前にずれて重なる3件目（9:30〜10:15）も拒否", day27(r)?.ok === false && (day27(r)?.reason ?? "").startsWith("重複"), desc(r));
        r = await mk27("__T_O4__", "11:00", "12:00", {}, true);
        check("終わりと始まりが接するだけ（11:00〜12:00）は重ならない", day27(r)?.ok === true, desc(r));

        // 定期レッスンと、それ以外は、重ならない
        const rent = (s, e, o = {}) => a.from("reservations").insert({ room_id: ROOM, start_at: at(s, d27), end_at: at(e, d27), name: "__TEST__", category: "rental", ...o }).select("id");
        r = await rent("10:30", "10:45");
        check("定期レッスンが入っている時間に、一般貸出は入れられない (23P01)", bad(r), desc(r));
        r = await rent("10:30", "10:45", { category: "lesson" });
        check("単発の通常レッスン（定期ではない）も、定期レッスンの時間には入れられない (23P01)", bad(r), desc(r));
        r = await rent("10:30", "10:45", { category: "maint", payment: "free" });
        check("メンテナンスも、定期レッスンの時間には入れられない (23P01)", bad(r), desc(r));
        r = await sb.rpc("create_reservation", { p_room_id: ROOM, p_start_at: at("10:30", d27), p_end_at: at("11:00", d27), p_name: "__TEST__" });
        check("一般の予約画面からも、定期レッスンが1件でも入っている時間は予約できない (23P01)", bad(r), desc(r));
        r = await sb.from("booked_slots").select("*").eq("room_id", ROOM).eq("start_at", at("10:00", d27));
        check("一般の人には、重なった2件が時間帯だけ見える（名前などは出ない）", (r.data?.length ?? 0) >= 1 && Object.keys(r.data[0]).sort().join(",") === "end_at,is_maint,room_id,start_at", desc(r));
        r = await rent("19:00", "20:00");
        const rentId = r.data?.[0]?.id;
        check("定期レッスンのない時間には、一般貸出が入る", !!rentId, desc(r));
        r = await mk27("__T_O5__", "19:00", "20:00", {}, true);
        check("一般貸出がある時間には、定期レッスンを入れられない（確認：重複）", day27(r)?.ok === false && (day27(r)?.reason ?? "").startsWith("重複"), desc(r));
        r = await mk27("__T_O5__", "19:30", "20:30", {}, true);
        check("一般貸出に一部だけ重なる時間も、入れられない", day27(r)?.ok === false && (day27(r)?.reason ?? "").startsWith("重複"), desc(r));

        // 臨時変更（移動）・元に戻す・取り消しからの復帰
        await reg27("__T_O6__", "14:00", "15:00");
        const l6 = ids27.at(-1);
        const row6 = await rowAt(l6, "14:00");
        const mv27 = (row, s, e) => a.rpc("move_lesson_session", { p_reservation: row.id, p_start: at(s, d27), p_end: at(e, d27), p_room: ROOM });
        check("移動の準備：14:00 の1件がある", !!row6);
        r = await mv27(row6, "10:00", "11:00");
        check("臨時変更：すでに2件ある時間（10:00〜11:00）へ移すと拒否 (23P01)", bad(r), desc(r));
        r = await mv27(row6, "10:30", "11:30");
        check("臨時変更：ずれて3件目になる時間（10:30〜11:30）へ移すのも拒否 (23P01)", bad(r), desc(r));
        r = await mv27(row6, "19:00", "20:00");
        check("臨時変更：一般貸出がある時間へ移すのは拒否 (23P01)", bad(r), desc(r));
        r = await mv27(row6, "15:00", "16:00");
        check("臨時変更：空いている時間（15:00〜16:00）へは移せる", !r.error, desc(r));
        await reg27("__T_O7__", "14:00", "15:00");
        r = await reg27("__T_O8__", "14:00", "15:00");
        check("元の枠（14:00〜15:00）に、別の定期レッスンが2件入った", day27(r)?.ok === true && (await lessonsAt("14:00")).length === 2, desc(r));
        r = await a.rpc("unmove_lesson_session", { p_reservation: row6.id });
        check("元に戻すとき、元の枠がすでに2件だと、3件目になるので戻せない (23P01)", bad(r), desc(r));
        await reg27("__T_O9__", "15:00", "16:00");
        const row9 = await rowAt(ids27.at(-1), "15:00");
        const row8 = await rowAt(ids27.at(-2), "14:00");
        r = await mv27(row8, "15:00", "16:00");
        check("臨時変更：移した回と別の定期で、すでに2件ある時間（15:00〜16:00）へ、3件目として移すのは拒否 (23P01)", bad(r) && !!row9, desc(r));
        // 取り消し→復帰
        const row7 = await rowAt(ids27.at(-3), "14:00");
        r = await a.from("reservations").update({ status: "cancelled" }).eq("id", row7?.id).select("id");
        check("取り消しにできる", !r.error, desc(r));
        r = await reg27("__T_OA__", "14:00", "15:00");
        r = await reg27("__T_OB__", "14:00", "15:00");
        const nowAt14 = (await lessonsAt("14:00")).length;
        r = await a.from("reservations").update({ status: "confirmed" }).eq("id", row7?.id).select("id");
        check(`取り消しを戻すとき、その時間にすでに2件あると、3件目になるので戻せない (23P01)（いま14:00は${nowAt14}件）`, nowAt14 >= 2 ? bad(r) : !r.error, desc(r));

        // 駐車場：警告だけ（拒否しない）
        r = await mk27("__T_OP__", "13:00", "14:00", { parking: lim + 1 }, true);
        check(`駐車場が上限（${lim}台）を超える ${lim + 1}台でも、確認は ok のまま、警告の文が入る`, day27(r)?.ok === true && (day27(r)?.reason ?? "").startsWith(`駐車場が${lim}台を超えています（最大`), desc(r));
        r = await reg27("__T_OP__", "13:00", "14:00", { parking: lim + 1 });
        const rowP = ids27.length ? await rowAt(ids27.at(-1), "13:00") : null;
        check("上限を超えていても、登録できる（台数もそのまま入る）", !r.error && day27(r)?.ok === true && !!rowP, desc(r));
        r = await a.from("reservations").select("parking").eq("id", rowP?.id).single();
        check("入った台数は、上限を超えた台数のまま", r.data?.parking === lim + 1, desc(r));

        // 後片づけ：この節の定期レッスンは終わらせ、一般貸出は取り消す（ほかのテストの台数・延長に影響させない）
        for (const id of ids27) await a.rpc("end_lesson", { p_id: id, p_from: d27 });
        if (rentId) await a.from("reservations").update({ status: "cancelled" }).eq("id", rentId).select("id");
      }

      // ───────── 029：前後の余白5分・台数をあとから変更・回の削除を3つから選ぶ。名前は __TEST__・2099年だけ ─────────
      {
        const probe29 = await a.rpc("set_lesson_parking", { p_reservation: -1, p_scope: "one", p_parking: 1, p_dry_run: true });
        if (probe29.error?.code === "PGRST202") {
          console.log("\n⚠ migration 029 が未実行のため、定期レッスンの余白5分・台数の変更・回の削除のテストはスキップ");
        } else {
          console.log("--- 定期レッスンの管理：余白5分・台数の変更・回の削除（migration 029）");
          const d29 = plusD(98);
          const dayOf = (iso) => new Date(Date.parse(iso) + 9 * 3600e3).toISOString().slice(0, 10);
          const mkS = (course, s, e, o = {}, dry = false, horizon = 28, room = ROOM) => a.rpc("create_lesson", { p_fields: lf({ course, start_time: s, end_time: e, starts_on: d29, room_id: room, ...o }), p_dry_run: dry, p_horizon_days: horizon });
          const sessOf = async (course) => {
            const l = (await a.from("lessons").select("id, parking, ends_on, auto_extend").eq("course", course)).data?.[0];
            const rows = l ? ((await a.from("reservations").select("id, start_at, parking, deleted_at, status").eq("lesson_id", l.id).order("start_at")).data ?? []) : [];
            return { l, rows };
          };
          const setBuf = (m) => a.from("shop_settings").update({ lesson_buffer_min: m }).eq("id", 1).select("lesson_buffer_min");
          const endedIds = [];
          try {
            // 1. 前後の余白は5分単位
            r = await setBuf(5);
            check("前後の余白を5分にできる（5分単位。0〜180分）", !r.error && r.data?.[0]?.lesson_buffer_min === 5, desc(r));
            r = await setBuf(7);
            check("7分は拒否 (23514)", r.error?.code === "23514", desc(r));
            r = await setBuf(185);
            check("185分（180分を超える）は拒否 (23514)", r.error?.code === "23514", desc(r));
            r = await setBuf(30);
            check("30分にも戻せる", !r.error, desc(r));

            // 2. 余白を変えると、いま入っている定期レッスンの計算も、すぐ新しい余白になる（再計算の処理は要らない）
            if (OTHER) {
              await mkS("__T_29A__", "10:00", "11:00", { parking: pA }, false, 7);
              endedIds.push((await sessOf("__T_29A__")).l?.id);
              const probe = async () => (await mkS("__T_29P__", "11:15", "12:15", { parking: 5 }, true, 7, OTHER)).data?.find((x) => x.day === d29);
              let pr = await probe();
              check(`余白30分：10:00〜11:00 の定期（${pA}台）と、別の部屋の 11:15〜12:15（5台）は、余白が重なるので、上限（${lim}台）を超える警告が出る`, pr?.ok === true && (pr?.reason ?? "").startsWith(`駐車場が${lim}台を超えています`), JSON.stringify(pr));
              await setBuf(5);
              pr = await probe();
              check("余白を5分にしたら、同じ予約の計算がすぐ変わる（余白が重ならないので、警告なし）。何も再計算しなくてよい", pr?.ok === true && pr?.reason == null, JSON.stringify(pr));
              r = await sb.rpc("public_lesson_info", { p_from: d29, p_to: d29 });
              check("一般画面向けの余白の帯も、5分になる（レッスンの前後に5分の帯）", !r.error && (r.data ?? []).some((x) => x.kind === "buffer" && x.room_id === ROOM && Date.parse(x.end_at) - Date.parse(x.start_at) === 5 * 60e3), desc(r));
              await setBuf(30);
              pr = await probe();
              check("余白を30分に戻すと、また警告が出る（設定がそのまま計算に使われる）", (pr?.reason ?? "").startsWith("駐車場が"), JSON.stringify(pr));
            }

            // 3. 駐車場の台数を、あとから変更（この回のみ／この回以降／すべて）
            await mkS("__T_29B__", "14:00", "15:00", { parking: 2 });
            let { l: lB, rows: sB } = await sessOf("__T_29B__");
            endedIds.push(lB?.id);
            check("準備：定期レッスン（台数2）の5回ができた", lB && sB.length === 5 && sB.every((x) => x.parking === 2), String(sB.length));
            const sp = (row, scope, n, dry = false) => a.rpc("set_lesson_parking", { p_reservation: row.id, p_scope: scope, p_parking: n, p_dry_run: dry });
            r = await sp(sB[2], "one", 4, true);
            check("確認だけ（この回のみ・4台）：対象1件・変わるのは1件。何も変わらない", !r.error && r.data?.[0]?.n_target === 1 && r.data?.[0]?.n_changed === 1 && (await sessOf("__T_29B__")).rows.every((x) => x.parking === 2), desc(r));
            r = await sp(sB[2], "one", 4);
            ({ l: lB, rows: sB } = await sessOf("__T_29B__"));
            check("この回のみ：その回だけ4台。ほかの回と、定期レッスン本体の台数は、そのまま（2台）", !r.error && sB[2].parking === 4 && [0, 1, 3, 4].every((i) => sB[i].parking === 2) && lB.parking === 2, JSON.stringify(sB.map((x) => x.parking)));
            r = await sp(sB[1], "from", 6, true);
            check("確認だけ（この回以降・6台）：対象4件（2回目〜5回目）", r.data?.[0]?.n_target === 4 && r.data?.[0]?.first_day === dayOf(sB[1].start_at) && r.data?.[0]?.last_day === dayOf(sB[4].start_at), desc(r));
            r = await sp(sB[1], "from", 6);
            ({ l: lB, rows: sB } = await sessOf("__T_29B__"));
            check("この回以降：2回目以降が6台。1回目はそのまま。定期レッスン本体の台数も6台になる（これから作る回も6台）", !r.error && sB[0].parking === 2 && [1, 2, 3, 4].every((i) => sB[i].parking === 6) && lB.parking === 6, JSON.stringify(sB.map((x) => x.parking)) + " lesson=" + lB?.parking);
            await a.from("reservations").update({ status: "cancelled" }).eq("id", sB[4].id).select("id");
            r = await sp(sB[0], "all", 3);
            ({ l: lB, rows: sB } = await sessOf("__T_29B__"));
            check("すべて：今日以降の予定・確定の回（キャンセルの回は除く）がすべて3台。キャンセルの回は6台のまま。定期レッスン本体も3台", !r.error && [0, 1, 2, 3].every((i) => sB[i].parking === 3) && sB[4].parking === 6 && lB.parking === 3, JSON.stringify(sB.map((x) => x.parking)));
            r = await sp(sB[0], "all", lim + 1, true);
            check(`上限（${lim}台）を超える ${lim + 1}台でも、確認は通り、超える回の数と最大の台数を返す（警告だけ）`, !r.error && r.data?.[0]?.n_over >= 1 && r.data?.[0]?.max_total >= lim + 1 && r.data?.[0]?.parking_limit === lim, desc(r));
            r = await sp(sB[0], "all", lim + 1);
            check("上限を超えても、変更できる（拒否しない）", !r.error && (await sessOf("__T_29B__")).rows.slice(0, 4).every((x) => x.parking === lim + 1), desc(r));
            r = await sp(sB[0], "all", 3);
            r = await sp(sB[0], "one", 21);
            check("21台は拒否 (23514)", r.error?.code === "23514", desc(r));
            r = await sp(sB[0], "some", 3);
            check("範囲が one・from・all 以外は拒否 (P0001)", r.error?.code === "P0001", desc(r));
            r = await a.from("reservations").insert({ room_id: ROOM, start_at: at("19:00", d29), end_at: at("20:00", d29), name: "__TEST__", category: "rental" }).select("id");
            const rentId = r.data?.[0]?.id;
            r = await sp({ id: rentId }, "one", 2);
            check("定期レッスンの回ではない予約には使えない (P0001)", r.error?.code === "P0001", desc(r));
            r = await sb.rpc("set_lesson_parking", { p_reservation: sB[0].id, p_scope: "one", p_parking: 2, p_dry_run: false });
            check("一般の人は台数を変更できない", !!r.error, desc(r));
            const { c: u29 } = await login(env.TEST_USER_EMAIL, env.TEST_USER_PASSWORD);
            if ((await u29.rpc("is_admin")).data === false) {
              r = await u29.rpc("set_lesson_parking", { p_reservation: sB[0].id, p_scope: "one", p_parking: 2, p_dry_run: false });
              check("管理者でないユーザーは台数を変更できない（管理者だけが使えます）", !!r.error && /管理者だけ/.test(r.error.message), desc(r));
              r = await u29.rpc("delete_lesson_sessions", { p_reservation: sB[0].id, p_scope: "one", p_include_past: false, p_dry_run: false });
              check("管理者でないユーザーは回を削除できない（管理者だけが使えます）", !!r.error && /管理者だけ/.test(r.error.message), desc(r));
              check("管理者でないユーザーが呼んでも、何も削除・変更されていない", (await sessOf("__T_29B__")).rows.every((x) => x.deleted_at === null));
            }
            await u29.auth.signOut();
            r = await sb.rpc("delete_lesson_sessions", { p_reservation: sB[0].id, p_scope: "one", p_include_past: false, p_dry_run: false });
            check("一般の人は回を削除できない", !!r.error, desc(r));
            const auP = (await a.from("audit_log").select("action, after").eq("table_name", "reservations").eq("row_id", String(sB[2].id))).data ?? [];
            check("台数の変更は変更履歴（audit_log）に残る（その回の parking が、4 → 6 → 3 と変わった記録）", auP.filter((x) => x.action === "update" && x.after?.parking != null).length >= 3, JSON.stringify(auP.map((x) => x.after?.parking)));
            const auL = (await a.from("audit_log").select("action, after").eq("table_name", "lessons").eq("row_id", String(lB.id))).data ?? [];
            check("定期レッスン本体の台数の変更も、変更履歴に残る", auL.filter((x) => x.action === "update" && x.after?.parking != null).length >= 2, JSON.stringify(auL.map((x) => x.after?.parking)));

            // 4. 回の削除を3つから選ぶ
            await mkS("__T_29C__", "08:00", "09:00", { parking: pA });
            let { l: lC, rows: sC } = await sessOf("__T_29C__");
            check("準備：削除の確認用の定期レッスン（5回）ができた", lC && sC.length === 5, String(sC.length));
            const probeC = async () => (await mkS("__T_29Q__", "08:00", "09:00", { parking: 5 }, true, 28, OTHER ?? ROOM)).data ?? [];
            const warnOn = (rows, day) => (rows.find((x) => x.day === day)?.reason ?? "").startsWith("駐車場が");
            if (OTHER) {
              const before = await probeC();
              check("削除の前：その回と同じ時間の別の部屋（5台）には、駐車場の警告が出る（押さえが効いている）", warnOn(before, dayOf(sC[2].start_at)) && warnOn(before, dayOf(sC[1].start_at)));
            }
            const dl = (row, scope, past = false, dry = false) => a.rpc("delete_lesson_sessions", { p_reservation: row.id, p_scope: scope, p_include_past: past, p_dry_run: dry });
            r = await dl(sC[2], "one", false, true);
            check("確認だけ（この回のみ）：消える1件・残る0件・日付（その回の日）。何も消えない", !r.error && r.data?.[0]?.n_delete === 1 && r.data?.[0]?.n_keep === 0 && r.data?.[0]?.first_day === dayOf(sC[2].start_at) && r.data?.[0]?.last_day === dayOf(sC[2].start_at) && (await sessOf("__T_29C__")).rows.every((x) => x.deleted_at === null), desc(r));
            r = await dl(sC[2], "one");
            ({ l: lC, rows: sC } = await sessOf("__T_29C__"));
            check("この回のみ：その回だけが削除（論理削除・deleted_at）される。ほかの回・定期レッスンは、そのまま（終了にならない）", !r.error && sC[2].deleted_at !== null && [0, 1, 3, 4].every((i) => sC[i].deleted_at === null) && lC.ends_on === null && lC.auto_extend === true, JSON.stringify(sC.map((x) => x.deleted_at !== null)));
            if (OTHER) {
              const after = await probeC();
              check("消した回の駐車場の押さえも一緒になくなる：その日は警告が消え、ほかの日は警告が出たまま", !warnOn(after, dayOf(sC[2].start_at)) && warnOn(after, dayOf(sC[1].start_at)) && warnOn(after, dayOf(sC[3].start_at)));
            }
            const auD = (await a.from("audit_log").select("action, after").eq("table_name", "reservations").eq("row_id", String(sC[2].id))).data ?? [];
            check("削除は変更履歴（audit_log）に残る（deleted_at の更新）", auD.some((x) => x.action === "update" && x.after?.deleted_at), JSON.stringify(auD.map((x) => x.action)));
            r = await dl(sC[2], "one", false, true);
            check("削除済みの回は、もう選べない (P0001)", r.error?.code === "P0001", desc(r));
            r = await dl(sC[3], "from", false, true);
            check("確認だけ（この回以降）：消える2件（4回目・5回目）と日付の範囲", !r.error && r.data?.[0]?.n_delete === 2 && r.data?.[0]?.first_day === dayOf(sC[3].start_at) && r.data?.[0]?.last_day === dayOf(sC[4].start_at), desc(r));
            r = await dl(sC[3], "from");
            ({ l: lC, rows: sC } = await sessOf("__T_29C__"));
            check("この回以降：その回とそれ以降が削除される。定期レッスンは、その前の日で終わり、自動の延長も止まる", !r.error && sC[3].deleted_at !== null && sC[4].deleted_at !== null && sC[0].deleted_at === null && sC[1].deleted_at === null
              && lC.auto_extend === false && lC.ends_on === new Date(Date.parse(dayOf(sC[3].start_at) + "T00:00:00Z") - 864e5).toISOString().slice(0, 10), `ends_on=${lC.ends_on}`);

            // 会場費の請求がある月の回：未収（unpaid）の月の回は削除できる（請求は壊れない）。入金済み（paid）の月の回だけ残す（migration 030）
            const has030 = "unpaid_months" in (r.data?.[0] ?? {});
            if (!has030) console.log("\n⚠ migration 030 が未実行のため、請求がある月の削除・5分単位・無期限のテストはスキップ");
            else {
              await mkS("__T_29D__", "13:00", "14:00", { parking: 0 }, false, 63);
              await mkS("__T_29E__", "13:00", "14:00", { parking: 0 }, false, 63, OTHER ?? ROOM);
              let { l: lD, rows: sD } = await sessOf("__T_29D__");
              let { l: lE, rows: sE } = await sessOf("__T_29E__");
              const mon = (row) => dayOf(row.start_at).slice(0, 7);
              const M = mon(sD[0]);
              check("準備：10回の定期レッスンが2つできた（月をまたぐ）", sD.length === 10 && sE.length === 10 && new Set(sD.map(mon)).size >= 2, `${sD.length}/${sE.length}件`);
              r = await a.rpc("generate_lesson_bills", { p_month: `${M}-01` });
              const billOf = async (lid) => (await a.from("lesson_bills").select("id, status, venue_fee, monthly_fee").eq("lesson_id", lid).eq("month", `${M}-01`)).data?.[0];
              const bD0 = await billOf(lD.id);
              check("その月（" + M + "）の会場費の請求（未収）が、2つの定期レッスンに作られる", !r.error && bD0?.status === "unpaid" && (await billOf(lE.id))?.status === "unpaid", desc(r));
              const billedD = sD.filter((x) => mon(x) === M), freeD = sD.filter((x) => mon(x) !== M);
              // 未収の請求がある月の回は、削除できる
              r = await dl(billedD[0], "one", false, true);
              check("未収の請求がある月の回は、「この回のみ」で削除できる（消える1件・残る0件）。請求が作成済みの月（" + M + "）を unpaid_months で知らせる", !r.error && r.data?.[0]?.n_delete === 1 && r.data?.[0]?.n_keep === 0 && r.data?.[0]?.unpaid_months === M && r.data?.[0]?.keep_months === "", desc(r));
              r = await dl(billedD[0], "one");
              const afterD = await sessOf("__T_29D__");
              check("削除すると、その回が削除される。請求（会場費・月謝・状態）は、そのまま壊れない（自動では変わらない）", !r.error && afterD.rows.find((x) => x.id === billedD[0].id)?.deleted_at !== null && JSON.stringify(await billOf(lD.id)) === JSON.stringify(bD0), desc(r));
              r = await dl(afterD.rows.find((x) => x.deleted_at === null), "all", false, true);
              check("すべて（未収の月を含む）：今日以降の残り " + (afterD.rows.filter((x) => x.deleted_at === null).length) + "件がすべて消える対象（請求がある月も）", !r.error && r.data?.[0]?.n_delete === afterD.rows.filter((x) => x.deleted_at === null).length && r.data?.[0]?.n_keep === 0, desc(r));
              // 入金済みの請求がある月の回だけは、残す
              r = await a.from("lesson_bills").update({ status: "paid", paid_on: "2099-01-01" }).eq("lesson_id", lE.id).eq("month", `${M}-01`).select("id");
              check("（準備）定期レッスンEの " + M + " の請求を入金済みにする", !r.error && r.data?.length === 1, desc(r));
              const billedE = sE.filter((x) => mon(x) === M), freeE = sE.filter((x) => mon(x) !== M);
              r = await dl(billedE[0], "one", false, true);
              check("入金済みの請求がある月の回は、「この回のみ」でも削除できない：消える0件・残る1件・残る月（" + M + "）", !r.error && r.data?.[0]?.n_delete === 0 && r.data?.[0]?.n_keep === 1 && r.data?.[0]?.keep_months === M && r.data?.[0]?.unpaid_months === "", desc(r));
              r = await dl(sE[0], "all", false, true);
              check(`すべて（確認だけ）：入金済みの月の ${billedE.length}件は残り、ほかの ${freeE.length}件が消える。過去の回はない`, !r.error && r.data?.[0]?.n_keep === billedE.length && r.data?.[0]?.n_delete === freeE.length && r.data?.[0]?.n_past_free === 0 && r.data?.[0]?.keep_months === M, desc(r));
              r = await dl(sE[0], "all", true, true);
              check("過去も含める指定でも、入金済みの月の回は残る（過去の回がなければ、件数は同じ）", r.data?.[0]?.n_keep === billedE.length && r.data?.[0]?.n_delete === freeE.length, desc(r));
              r = await dl(sE[0], "all");
              ({ l: lE, rows: sE } = await sessOf("__T_29E__"));
              check("すべて：入金済みの月の回は削除されずに残り、ほかの月の回は削除される。定期レッスンは終了（自動の延長が止まる）", !r.error && sE.filter((x) => mon(x) === M).every((x) => x.deleted_at === null) && sE.filter((x) => mon(x) !== M).every((x) => x.deleted_at !== null) && lE.auto_extend === false, JSON.stringify(sE.map((x) => [mon(x), x.deleted_at !== null])));
              r = await dl(billedE[0], "one");
              check("入金済みの月の回を「この回のみ」で削除しても、残ったまま（エラーにはならない）", !r.error && (await sessOf("__T_29E__")).rows.find((x) => x.id === billedE[0].id)?.deleted_at === null, desc(r));

              // 5分単位：定期レッスンの回だけ
              const d30 = plusD(105);
              const mk5 = (course, s, e, dry = false) => a.rpc("create_lesson", { p_fields: lf({ course, start_time: s, end_time: e, starts_on: d30, parking: 0 }), p_dry_run: dry, p_horizon_days: 7 });
              r = await mk5("__T_30A__", "07:00", "07:37", true);
              check("定期レッスンの時刻は、5分単位まで（7:37 は拒否 (23514)）", r.error?.code === "23514", desc(r));
              r = await mk5("__T_30A__", "07:05", "07:35");
              const s5 = await sessOf("__T_30A__");
              endedIds.push(s5.l?.id);
              check("7:05〜7:35 の定期レッスンが登録できる（5分単位）。回の時刻も 7:05〜7:35", !r.error && s5.rows.length === 2 && s5.rows.every((x) => new Date(Date.parse(x.start_at) + 9 * 3600e3).toISOString().slice(11, 16) === "07:05"), desc(r));
              check("定期レッスン本体の時刻も、5分単位で入る", (await a.from("lessons").select("start_time, end_time").eq("id", s5.l.id).single()).data?.start_time?.startsWith("07:05") === true);
              r = await a.from("reservations").insert({ room_id: ROOM, start_at: at("19:05", d30), end_at: at("19:35", d30), name: "__TEST__", category: "rental" }).select("id");
              check("一般貸出など、定期レッスン以外の予約は、15分単位のまま（5分単位は拒否 (23514)）", r.error?.code === "23514", desc(r));
              r = await sb.rpc("create_reservation", { p_room_id: ROOM, p_start_at: at("19:05", d30), p_end_at: at("19:35", d30), p_name: "__TEST__" });
              check("一般のお客さんの予約も、15分単位のまま（5分単位は拒否）", !!r.error && /15分単位/.test(r.error.message), desc(r));
              const mv5 = (row, s, e) => a.rpc("move_lesson_session", { p_reservation: row.id, p_start: at(s, d30), p_end: at(e, d30), p_room: ROOM });
              r = await mv5(s5.rows[0], "07:10", "07:50");
              check("臨時変更も5分単位まで（7:10〜7:50 はできる）", !r.error, desc(r));
              r = await mv5(s5.rows[0], "07:12", "07:50");
              check("臨時変更で 5分単位でない時刻は拒否 (P0001・5分単位)", r.error?.code === "P0001" && /5分単位/.test(r.error.message), desc(r));
              r = await a.rpc("unmove_lesson_session", { p_reservation: s5.rows[0].id });
              check("元に戻す（臨時変更の取り消し）もできる", !r.error, desc(r));
              if (OTHER) {
                r = await sb.rpc("public_lesson_info", { p_from: d30, p_to: d30 });
                check("一般画面向けの余白の帯は、5分単位のレッスンの前後に付く（時刻は5分単位のまま返す。画面が15分の区切りに合わせる）", !r.error && (r.data ?? []).some((x) => x.kind === "buffer" && x.room_id === ROOM && Date.parse(x.start_at) % (15 * 60e3) !== 0), desc(r));
              }

              // 編集で、無期限・終了日を変える（update_lesson の ends_on）
              await mkS("__T_30B__", "17:00", "18:00", { parking: 0 });
              let { l: lF, rows: sF } = await sessOf("__T_30B__");
              endedIds.push(lF?.id);
              const upd = (o) => a.rpc("update_lesson", { p_id: lF.id, p_fields: lf({ course: "__T_30B__", parking: 0, ...o }) });
              r = await upd({});
              ({ l: lF } = await sessOf("__T_30B__"));
              check("ends_on を渡さない保存では、終了日に触らない（無期限のまま）", !r.error && lF.ends_on === null && lF.auto_extend === true, desc(r));
              r = await upd({ ends_on: dayOf(sF[2].start_at) });
              ({ l: lF, rows: sF } = await sessOf("__T_30B__"));
              check("終了日を決める：終了日が入り、その翌日以降の回は削除される。自動の延長は止まる", !r.error && lF.ends_on === dayOf(sF[2].start_at) && sF.slice(0, 3).every((x) => x.deleted_at === null) && sF.slice(3).every((x) => x.deleted_at !== null) && lF.auto_extend === false, JSON.stringify([lF.ends_on, sF.map((x) => x.deleted_at !== null)]));
              r = await upd({ ends_on: dayOf(sF[2].start_at) });
              check("同じ終了日で保存し直しても、何も変わらない（回が消えない）", !r.error && (await sessOf("__T_30B__")).rows.slice(0, 3).every((x) => x.deleted_at === null), desc(r));
              r = await upd({ ends_on: null });
              ({ l: lF } = await sessOf("__T_30B__"));
              check("無期限にする（ends_on を空）：終了日がなくなり、自動の延長がオンになる", !r.error && lF.ends_on === null && lF.auto_extend === true, desc(r));
              r = await upd({ ends_on: "2000-01-01" });
              check("開始日より前の終了日は拒否 (23514)", r.error?.code === "23514", desc(r));
            }
            if (rentId) await a.from("reservations").update({ deleted_at: new Date().toISOString() }).eq("id", rentId).select("id");
            r = await dl({ id: rentId }, "one", false, true);
            check("定期レッスンの回ではない予約には使えない (P0001)", r.error?.code === "P0001", desc(r));
          } finally {
            await setBuf(30);
            for (const id of endedIds.filter(Boolean)) await a.rpc("end_lesson", { p_id: id, p_from: d29 });
          }
        }
      }

      // ───────── 単発の「通常レッスン」の駐車場の台数（migration 018）。テストデータは __TEST__・2099年だけ ─────────
      const dS = plusD(70);   // 定期のテスト（d1 から最大42日）より後の、同じ曜日の日。ほかのテストの定期・予約がない日（部屋 ROOM には延長した定期があるが、台数0）
      const single = (room, s, e, o = {}) => a.from("reservations").insert({ room_id: room, start_at: at(s, dS), end_at: at(e, dS), name: "__TEST__", category: "lesson", ...o }).select("id");
      const probe18 = third15 ? await single(third15, "14:00", "15:00", { parking: 1 }) : null;
      if (!third15 || !OTHER) {
        console.log("\n⚠ 部屋が足りないため、単発の通常レッスンの台数のテストはスキップ");
      } else if (probe18.error?.code === "42501") {
        console.log("\n⚠ migration 018 が未実行のため、単発の通常レッスンの台数のテストはスキップ");
      } else {
        console.log("--- 単発の通常レッスンの駐車場の台数（migration 018）");
        // 確認用に入れた行（台数1）は取り消して、5台で入れ直す
        await a.from("reservations").update({ status: "cancelled" }).eq("id", probe18.data?.[0]?.id);
        r = await single(third15, "14:00", "15:00", { parking: 5 });
        const s1 = r.data?.[0]?.id;
        check("区分が「通常レッスン」の単発の予約に、駐車場の台数（5台）を持たせられる", !!s1, desc(r));
        check("台数を入れても、定期レッスンとのつながり（lesson_id）は付かない", (await a.from("reservations").select("lesson_id, parking").eq("id", s1).single()).data?.lesson_id === null);
        r = await a.from("reservations").insert({ room_id: third15, start_at: at("16:00", dS), end_at: at("17:00", dS), name: "__TEST__", category: "rental", parking: 1 }).select("id");
        check("通常レッスン以外の区分に台数は入れられない (23514)", r.error?.code === "23514", desc(r));
        r = await a.from("reservations").insert({ room_id: third15, start_at: at("16:00", dS), end_at: at("17:00", dS), name: "__TEST__", category: "lesson", parking: 21 }).select("id");
        check("21台は拒否（列の制限 23514。駐車場の上限は警告だけなので、列の制限で止まる）", r.error?.code === "23514", desc(r));
        r = await sb.from("reservations").update({ parking: 1 }).eq("id", s1).select();
        check("一般の人は台数を書き込めない", denied(r), desc(r));
        r = await a.from("reservations").update({ lesson_id: 1 }).eq("id", s1).select();
        check("定期レッスンとのつながり（lesson_id）は、管理者でも直接は書き込めない", !!r.error, desc(r));

        // 上限の判定：単発も数える（前後の余白を含む）
        r = await single(OTHER, "14:30", "15:30", { parking: lim - 4 });
        check(`単発どうしでも、重なる台数の合計が上限（${lim}台）を超えて（5＋${lim - 4}＝${lim + 1}台）も、DB は拒否しない（警告は画面が出す）`, !r.error && !!r.data?.[0]?.id, desc(r));
        if (r.data?.[0]?.id) await a.from("reservations").update({ status: "cancelled" }).eq("id", r.data[0].id).select("id");   // 次の確認のために取り消す（同じ部屋・同じ時間なので）
        r = await single(OTHER, "14:30", "15:30", { parking: lim - 5 });
        const s2 = r.data?.[0]?.id;
        check(`ちょうど上限（5＋${lim - 5}＝${lim}台）までは入る`, !!s2, desc(r));
        const fourth = rooms[3]?.id;
        if (fourth) {
          r = await mk({ course: "__T_S__", room_id: fourth, start_time: "14:00", end_time: "15:00", parking: 1, starts_on: dS }, true, 14);
          const hit = (r.data ?? []).find((x) => x.day === dS);
          check("定期レッスンの登録でも、同じ時間の単発の台数を数える（その日だけ「駐車場が◯台を超えています」の警告つき。ほかの週は警告なし。どの日も登録できる）", !r.error && hit && hit.ok && (hit.reason ?? "").startsWith("駐車場が")
            && (r.data ?? []).filter((x) => x.day !== dS).length === 2 && (r.data ?? []).filter((x) => x.day !== dS).every((x) => x.ok && !x.reason), (r.data ?? []).map((x) => `${x.day.slice(5)}:${x.ok ? "○" : "×"}${x.reason ? "!" : ""}`).join(" "));
        }
        r = await a.from("reservations").update({ parking: lim }).eq("id", s2).select("id");
        check("あとから台数を増やして上限を超える変更も、拒否しない（警告だけ）", !r.error, desc(r));
        await a.from("reservations").update({ parking: lim - 5 }).eq("id", s2).select("id");

        // 一般の画面の案内：単発の台数も入る。部屋の前後の余白（グレー）は定期レッスンだけのまま
        r = await info15(dS, dS);
        const busyS = (r.data ?? []).filter((x) => x.kind === "parking_busy");
        check(`一般の画面の「駐車場が利用できない」時間帯に、単発の台数も入る（${lim}台＞しきい値${th15}台）`,
          !r.error && busyS.some((x) => Date.parse(x.start_at) <= Date.parse(at("14:00", dS)) && Date.parse(x.end_at) >= Date.parse(at("15:00", dS))), desc(r));
        check("部屋の前後の余白（グレーで選べない帯）は、単発の通常レッスンにはつかない（定期レッスンだけ）", !(r.data ?? []).some((x) => x.kind === "buffer" && x.room_id === third15), desc(r));
        r = await sb.rpc("create_reservation", { p_room_id: third15, p_start_at: at("13:30", dS), p_end_at: at("14:00", dS), p_name: "__TEST__" });
        check("単発の直前の時間も、一般の人は予約できる（部屋の余白がないため。営業時間の外なら確認を省く）", !(openM <= 13 * 60 + 30 && closeM >= 14 * 60) || !r.error, desc(r));

        // 取り消した予約は数えない：5台の単発を取り消すと、残りは（上限−5）台だけ。しきい値を超えるときだけ「利用できない」が残る
        await a.from("reservations").update({ status: "cancelled" }).eq("id", s1);
        r = await info15(dS, dS);
        const overlapsWin = (x) => Date.parse(x.end_at) > Date.parse(at("14:00", dS)) && Date.parse(x.start_at) < Date.parse(at("15:00", dS));
        check(`キャンセルした単発の台数は数えない（残りは${lim - 5}台。しきい値${th15}台を${lim - 5 > th15 ? "超えるので残る" : "超えないので消える"}）`,
          !r.error && (r.data ?? []).some((x) => x.kind === "parking_busy" && overlapsWin(x)) === (lim - 5 > th15), desc(r));
      }




    }

    // ───────── 教室の写真（migration 019）：Storage と room_photos の権限。ファイル・行は __TEST__/ 配下だけ ─────────
    {
      const probe = await a.from("room_photos").select("id").limit(1);
      if (probe.error) {
        console.log("\n⚠ migration 019 が未実行のため、教室の写真のテストはスキップ");
      } else {
        console.log("--- 教室の写真（migration 019）：Storage と room_photos の権限");
        const B = a.storage.from("room-photos");
        const JPG = Buffer.from("/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=", "base64");
        const pub = (p) => `${env.NEXT_PUBLIC_SUPABASE_URL}/storage/v1/object/public/room-photos/${p}`;
        const ok1 = "__TEST__/ok.jpg";
        r = await B.upload(ok1, JPG, { contentType: "image/jpeg", upsert: true });
        check("管理者は写真をアップロードできる", !r.error, desc(r));
        r = await fetch(pub(ok1));
        check("一般の人は、公開 URL で写真を見られる（ログイン不要）", r.status === 200 && (r.headers.get("content-type") ?? "").includes("image/jpeg"), String(r.status));

        // 一般の人・管理者でない人：書けない・消せない・一覧も取れない
        const anonB = sb.storage.from("room-photos");
        r = await anonB.upload("__TEST__/anon.jpg", JPG, { contentType: "image/jpeg" });
        check("一般の人は Storage にアップロードできない", !!r.error, desc(r));
        r = await anonB.upload(ok1, JPG, { contentType: "image/jpeg", upsert: true });
        check("一般の人は、既にある写真を上書きもできない", !!r.error, desc(r));
        await anonB.remove([ok1]);
        check("一般の人は写真を削除できない（消そうとしても、ファイルは残る）", (await fetch(pub(ok1))).status === 200);
        r = await anonB.list("__TEST__");
        check("一般の人は、バケットの一覧を取れない（ファイルを探して列挙できない）", !!r.error || (r.data ?? []).length === 0, desc(r));
        r = await B.list("__TEST__");
        check("管理者は、バケットの一覧を取れる", !r.error && (r.data ?? []).some((x) => x.name === "ok.jpg"), desc(r));

        // 形式・大きさの制限（バケットの設定）
        r = await B.upload("__TEST__/note.txt", Buffer.from("hello"), { contentType: "text/plain" });
        check("写真以外（text/plain）は、管理者でもアップロードできない", !!r.error, desc(r));
        r = await B.upload("__TEST__/x.png", JPG, { contentType: "image/png" });
        check("JPEG・WebP 以外（PNG）は、管理者でもアップロードできない（画面側で JPEG に変換してから送る）", !!r.error, desc(r));
        r = await B.upload("__TEST__/huge.jpg", Buffer.concat([JPG, Buffer.alloc(2 * 1024 * 1024 + 1024)]), { contentType: "image/jpeg" });
        check("2MB を超える写真は、管理者でもアップロードできない", !!r.error, desc(r));
        r = await B.upload("__TEST__/w.webp", JPG, { contentType: "image/webp", upsert: true });
        check("WebP は受け付ける", !r.error, desc(r));

        // room_photos：一覧の行
        const priv = (await a.from("rooms").insert({ name: "__TEST__", color: "#6b6b6b", is_public: false, sort_order: 999 }).select("id")).data?.[0]?.id;
        const row = (o = {}) => ({ room_id: priv, kind: "room", path: "__TEST__/row1.jpg", thumb_path: "__TEST__/row1_t.jpg", caption: "__TEST__", sort_order: 0, ...o });
        r = await a.from("room_photos").insert(row()).select("id");
        const pid = r.data?.[0]?.id;
        check("管理者は写真の行を追加できる（非公開のテスト部屋）", !!pid, desc(r));
        r = await sb.from("room_photos").select("id").eq("id", pid);
        check("一般の人には、非公開の部屋の写真は見えない", !r.error && (r.data ?? []).length === 0, desc(r));
        r = await sb.from("room_photos").select("id").eq("kind", "guide").limit(1);
        check("一般の人は、行き方の写真の一覧を読める（エラーにならない）", !r.error, desc(r));
        r = await sb.from("room_photos").select("id").eq("kind", "room").limit(1);
        check("一般の人は、公開中の教室の写真の一覧を読める（エラーにならない）", !r.error, desc(r));
        r = await sb.from("room_photos").insert(row({ path: "__TEST__/anon.jpg" }));
        check("一般の人は写真の行を追加できない", !!r.error, desc(r));
        r = await sb.from("room_photos").update({ caption: "x" }).eq("id", pid).select();
        check("一般の人は写真の説明を変えられない", denied(r), desc(r));
        r = await sb.from("room_photos").delete().eq("id", pid).select();
        check("一般の人は写真の行を削除できない", denied(r), desc(r));
        check("（上の操作のあと、行は変わらず残っている）", (await a.from("room_photos").select("caption").eq("id", pid).single()).data?.caption === "__TEST__");
        r = await a.from("room_photos").update({ path: "__TEST__/other.jpg" }).eq("id", pid);
        check("管理者でも、写真のファイルの場所（path）は書き換えられない（列の権限）", !!r.error, desc(r));
        r = await a.from("room_photos").insert(row({ kind: "guide", path: "__TEST__/g.jpg" }));
        check("行き方の写真に教室は付けられない（kind=guide で room_id あり）", !!r.error, desc(r));
        r = await a.from("room_photos").insert(row({ room_id: null, path: "__TEST__/n.jpg" }));
        check("教室の写真には教室が必要（kind=room で room_id なし）", !!r.error, desc(r));
        r = await a.from("room_photos").insert(row({ path: "../evil.jpg" }));
        check("ファイルの場所に使えない文字（..・空白など）は拒否される", !!r.error, desc(r));

        // 枚数の上限（8枚）
        for (let i = 2; i <= 8; i++) await a.from("room_photos").insert(row({ path: `__TEST__/row${i}.jpg`, thumb_path: null, sort_order: i }));
        r = await a.from("room_photos").insert(row({ path: "__TEST__/row9.jpg", thumb_path: null, sort_order: 9 }));
        check("1つの教室の写真は8枚まで（9枚目は DB が拒否 23514）", r.error?.code === "23514", desc(r));

        // 管理者でないユーザー
        const { c: u11 } = await login(env.TEST_USER_EMAIL, env.TEST_USER_PASSWORD);
        if ((await u11.rpc("is_admin")).data === false) {
          const uB = u11.storage.from("room-photos");
          r = await uB.upload("__TEST__/user.jpg", JPG, { contentType: "image/jpeg" });
          check("管理者でないユーザーは Storage にアップロードできない", !!r.error, desc(r));
          r = await uB.upload(ok1, JPG, { contentType: "image/jpeg", upsert: true });
          check("管理者でないユーザーは、既にある写真を上書きできない", !!r.error, desc(r));
          await uB.remove([ok1]);
          check("管理者でないユーザーは写真を削除できない（ファイルは残る）", (await fetch(pub(ok1))).status === 200);
          r = await uB.list("__TEST__");
          check("管理者でないユーザーは、バケットの一覧を取れない", !!r.error || (r.data ?? []).length === 0, desc(r));
          r = await u11.from("room_photos").select("id").eq("id", pid);
          check("管理者でないユーザーにも、非公開の部屋の写真は見えない", !r.error && (r.data ?? []).length === 0, desc(r));
          r = await u11.from("room_photos").insert(row({ path: "__TEST__/user.jpg" }));
          check("管理者でないユーザーは写真の行を追加できない", !!r.error, desc(r));
          r = await u11.from("room_photos").update({ caption: "x" }).eq("id", pid).select();
          check("管理者でないユーザーは写真の説明を変えられない", denied(r), desc(r));
          r = await u11.from("room_photos").delete().eq("id", pid).select();
          check("管理者でないユーザーは写真の行を削除できない", denied(r), desc(r));
          check("（上の操作のあとも、行は残っている）", (await a.from("room_photos").select("id").eq("id", pid)).data?.length === 1);
        }
        await u11.auth.signOut();

        // 管理者：説明の変更と削除（先にファイル、あとで行）
        r = await a.from("room_photos").update({ caption: "__TEST__2" }).eq("id", pid).select();
        check("管理者は写真の説明を変えられる", r.data?.[0]?.caption === "__TEST__2", desc(r));
        r = await B.remove([ok1]);
        check("管理者は写真のファイルを削除できる", !r.error && (r.data ?? []).length === 1 && !((await B.list("__TEST__")).data ?? []).some((x) => x.name === "ok.jpg"), desc(r));
        r = await a.from("room_photos").delete().eq("id", pid).select();
        check("管理者は写真の行を削除できる", (r.data ?? []).length === 1, desc(r));
      }
    }


    // ───────── 連絡先（migration 021）：一般の人は入れられるが、読めるのは管理者だけ。名前は __TEST__・2099年だけ ─────────
    {
      // テスト日と同じ曜日（営業日）のうち、ROOM の「ほかの予約から30分以上離れた1時間の空き」が4つ取れる日を選ぶ（定期のテストの仮押さえと重ならないように）
      let dc = date, hrs = [];
      for (const k of [56, 63, 70, 77, 84, 91, 98, 105, 112, 119]) {
        dc = new Date(Date.parse(date + "T00:00:00Z") + k * 864e5).toISOString().slice(0, 10);
        const bs = ((await sb.from("booked_slots").select("start_at, end_at").eq("room_id", ROOM).gte("start_at", at("00:00", dc)).lt("start_at", at("23:59", dc))).data ?? [])
          .map((x) => [Date.parse(x.start_at), Date.parse(x.end_at)]);
        hrs = [];
        for (const h of [10, 11, 12, 13, 14, 15, 16, 17, 18, 19]) {
          const s0 = Date.parse(at(`${h}:00`, dc)) - 40 * 60e3, e0 = Date.parse(at(`${h}:00`, dc)) + 100 * 60e3;
          if (!bs.some(([x, y]) => x < e0 && s0 < y) && hrs.length < 4) hrs.push(h);
        }
        if (hrs.length >= 4) break;
      }
      const T = (i) => [`${hrs[i]}:00`, `${hrs[i] + 1}:00`];
      const bookC = (s, e, contact) => sb.rpc("create_reservation", { p_room_id: ROOM, p_start_at: at(s, dc), p_end_at: at(e, dc), p_name: "__TEST__", p_contact: contact });
      const probe = await bookC(...T(0), "090-0000-0000");
      if (probe.error?.code === "PGRST202") {
        console.log("\n⚠ migration 021 が未実行のため、連絡先のテストはスキップ");
      } else {
        console.log("--- 連絡先（migration 021）");
        check("一般の人は、連絡先つきで予約できる", !probe.error && typeof probe.data === "number", desc(probe));
        const cid = probe.data;
        const row = async (id) => (await a.from("reservations").select("contact").eq("id", id).single()).data?.contact;
        check("管理者は、その連絡先を読める", (await row(cid)) === "090-0000-0000");
        r = await sb.from("reservations").select("contact").eq("id", cid);
        check("一般の人は、予約の連絡先を読めない（reservations は読めない）", denied(r), desc(r));
        r = await sb.from("reservations").select("id, contact");
        check("一般の人は、連絡先の列を指定して全件読もうとしても読めない", denied(r), desc(r));
        r = await sb.from("booked_slots").select("*").eq("room_id", ROOM).gte("start_at", at("00:00", dc)).lt("start_at", at("23:59", dc));
        check("一般の人が見られる booked_slots に連絡先は含まれない（部屋・時間・メンテナンスの印だけ）",
          !r.error && (r.data ?? []).length >= 1 && (r.data ?? []).every((x) => Object.keys(x).sort().join(",") === "end_at,is_maint,room_id,start_at"), desc(r));
        r = await sb.from("booked_slots").select("contact");
        check("booked_slots に contact の列を指定すると、エラーになる", !!r.error, desc(r));
        r = await sb.rpc("public_lesson_info", { p_from: dc, p_to: dc });
        check("公開の関数 public_lesson_info の返り値に連絡先は含まれない", !r.error && (r.data ?? []).every((x) => !("contact" in x) && !JSON.stringify(x).includes("090-0000-0000")), desc(r));
        r = await sb.rpc("public_quote", { p_room_id: ROOM, p_start_at: at(T(0)[0], dc), p_end_at: at(T(0)[1], dc), p_people: 1 });
        check("公開の関数 public_quote は金額だけを返す（連絡先は含まれない）", !JSON.stringify(r.data ?? "").includes("090-0000-0000"), desc(r));
        // 長さ・空白
        r = await bookC(...T(1), "あ".repeat(101));
        check("連絡先は100文字まで（101文字は拒否）", !!r.error, desc(r));
        r = await bookC(...T(1), "い".repeat(100));
        check("ちょうど100文字は入る", !r.error && typeof r.data === "number", desc(r));
        r = await bookC(...T(2), "   ");
        check("空白だけの連絡先は「なし」として予約できる", !r.error && (await row(r.data)) === null, desc(r));
        r = await bookC(...T(3), null);
        check("連絡先を送らなくても予約できる", !r.error && (await row(r.data)) === null, desc(r));
        r = await a.from("reservations").update({ contact: "う".repeat(101) }).eq("id", cid).select("id");
        check("管理者が直接入れる場合も100文字まで（101文字は拒否 23514）", r.error?.code === "23514", desc(r));
        r = await sb.from("reservations").update({ contact: "x" }).eq("id", cid).select();
        check("一般の人は、予約の連絡先を書き換えられない", denied(r), desc(r));
        const { c: u12 } = await login(env.TEST_USER_EMAIL, env.TEST_USER_PASSWORD);
        if ((await u12.rpc("is_admin")).data === false) {
          r = await u12.from("reservations").select("contact").eq("id", cid);
          check("管理者でないユーザーも、予約の連絡先を読めない", denied(r), desc(r));
        }
        await u12.auth.signOut();
      }
    }


    // ───────── プランなしでも会場費の請求が作られる（migration 023）。名前は __TEST__・2099年だけ ─────────
    {
      const d1x = new Date(Date.parse(date + "T00:00:00Z") + 7 * 864e5).toISOString().slice(0, 10);   // 定期のテストの開始日と同じ曜日
      const mP = d1x.slice(0, 7), monthP = `${mP}-01`;
      const lfp = { student_name: "__TEST__", course: "__T_NP__", teacher: "", room_id: ROOM, weekday: new Date(d1x + "T00:00:00Z").getUTCDay(), start_time: "22:00", end_time: "23:00",
        plan_count: null, monthly_fee: null, venue_rate: null, venue_fee: 4000, parking: 0, starts_on: d1x };
      r = await a.rpc("create_lesson", { p_fields: lfp, p_dry_run: false, p_horizon_days: 14 });
      const okP = !r.error && (r.data ?? []).some((x) => x.ok);
      const lessonP = (await a.from("lessons").select("id, plan_count, monthly_fee, venue_fee").eq("course", "__T_NP__")).data?.[0];
      check("プランも月謝もなく、会場費（4,000円）だけの定期レッスンを登録できる（DB の制約に当たらない）", okP && lessonP?.plan_count === null && lessonP?.monthly_fee === null && lessonP?.venue_fee === 4000, desc(r));
      r = await a.rpc("generate_lesson_bills", { p_month: monthP });
      const billP = ((await a.from("lesson_bills").select("id, plan_count, monthly_fee, venue_fee, status").eq("lesson_id", lessonP?.id).eq("month", monthP)).data ?? [])[0];
      if (!billP) {
        console.log("⚠ migration 023 が未実行のため、プランなしの請求のテストはスキップ");
      } else {
        check("プランがなくても、会場費さえあれば請求が作られる（プラン null・月謝 null・会場費 4,000円・未収）", billP.plan_count === null && billP.monthly_fee === null && billP.venue_fee === 4000 && billP.status === "unpaid", JSON.stringify(billP));
        r = await a.rpc("generate_lesson_bills", { p_month: monthP });
        check("もう一度作っても二重には作らない", !r.error && ((await a.from("lesson_bills").select("id").eq("lesson_id", lessonP.id).eq("month", monthP)).data ?? []).length === 1, desc(r));
        r = await a.from("lesson_bills").update({ venue_fee: 6000 }).eq("id", billP.id).select("venue_fee");
        check("月謝がない請求の会場費は、あとから自由に直せる（その月だけ。月謝との比較はしない）", r.data?.[0]?.venue_fee === 6000, desc(r));
      }
      // 会場費が未設定の定期は、今までどおり請求を作らない
      r = await a.rpc("create_lesson", { p_fields: { ...lfp, course: "__T_NQ__", start_time: "23:00", end_time: "23:45", venue_fee: null }, p_dry_run: false, p_horizon_days: 14 });
      const lessonQ = (await a.from("lessons").select("id").eq("course", "__T_NQ__")).data?.[0];
      r = await a.rpc("generate_lesson_bills", { p_month: monthP });
      check("会場費が未設定の定期レッスンは、請求を作らない（件数に数える）", ((await a.from("lesson_bills").select("id").eq("lesson_id", lessonQ?.id)).data ?? []).length === 0 && r.data?.[0]?.skipped >= 1, JSON.stringify(r.data?.[0]));
    }

    // ───────── メール通知・予約の制限（migration 022）。名前は __TEST__・2099年だけ。設定は最後に必ず元に戻す ─────────
    {
      const probe22 = await a.from("notify_settings").select("enabled, to_email, max_per_hour, function_url").eq("id", 1).maybeSingle();
      if (probe22.error || !probe22.data) {
        console.log("\n⚠ migration 022 が未実行のため、メール通知・予約の制限のテストはスキップ");
      } else {
        console.log("--- メール通知・予約の制限（migration 022）");
        const orig = probe22.data;
        // 権限：一般の人・管理者でない人は、通知の設定も送信の記録も読めず、関数も呼べない
        r = await sb.from("notify_settings").select("*");
        check("一般の人は通知の設定を読めない", denied(r), desc(r));
        r = await sb.from("mail_outbox").select("*");
        check("一般の人はメールの記録を読めない", denied(r), desc(r));
        r = await sb.from("booking_attempts").select("*");
        check("一般の人は接続元の件数の表を読めない", denied(r), desc(r));
        r = await sb.from("notify_settings").update({ enabled: true }).eq("id", 1).select();
        check("一般の人は通知の設定を書き換えられない", denied(r), desc(r));
        for (const [fn, args] of [["mail_outbox_sweep", {}], ["mail_outbox_retry", { p_id: 1 }], ["mail_send_test", {}], ["_enqueue_mail", { p_reservation: 1 }], ["_dispatch_mail", { p_id: 1 }], ["_client_ip", {}]]) {
          r = await sb.rpc(fn, args);
          check(`一般の人は ${fn} を呼べない`, !!r.error, desc(r));
        }
        const { c: u13 } = await login(env.TEST_USER_EMAIL, env.TEST_USER_PASSWORD);
        if ((await u13.rpc("is_admin")).data === false) {
          r = await u13.from("notify_settings").select("*");
          check("管理者でないユーザーは通知の設定を読めない", denied(r), desc(r));
          r = await u13.from("mail_outbox").select("*");
          check("管理者でないユーザーはメールの記録を読めない", denied(r), desc(r));
          r = await u13.from("notify_settings").update({ enabled: true }).eq("id", 1).select();
          check("管理者でないユーザーは通知の設定を書き換えられない", denied(r), desc(r));
          for (const fn of ["mail_outbox_sweep", "mail_send_test"]) { r = await u13.rpc(fn); check(`管理者でないユーザーは ${fn} を呼べない`, !!r.error, desc(r)); }
          r = await u13.rpc("mail_outbox_retry", { p_id: 1 });
          check("管理者でないユーザーは mail_outbox_retry を呼べない", !!r.error, desc(r));
          r = await u13.from("shop_settings").update({ max_days_ahead: 36500 }).eq("id", 1).select();
          check("管理者でないユーザーは予約の制限（先に取れる日数）を変えられない", denied(r), desc(r));
        }
        await u13.auth.signOut();
        r = await a.from("mail_outbox").select("id").limit(1);
        check("管理者は、メールの記録を読める", !r.error, desc(r));

        // 先に取れる日数・接続元の上限（テストの間だけ緩めてある。ここで一時的に絞って確かめ、また緩める）
        const loose = { max_days_ahead: 36500, ip_limit_hour: 100000, ip_limit_day: 100000 };
        const setLim = (o) => a.from("shop_settings").update(o).eq("id", 1);
        // 2099年の空いている1日を選ぶ（ROOM に、ほかの予約から30分以上離れた1時間の空きが5つ取れる日）
        let dm = date, hm5 = [];
        for (const k of [126, 133, 140, 147, 154, 161, 168, 175]) {
          dm = new Date(Date.parse(date + "T00:00:00Z") + k * 864e5).toISOString().slice(0, 10);
          const bs = ((await sb.from("booked_slots").select("start_at, end_at").eq("room_id", ROOM).gte("start_at", at("00:00", dm)).lt("start_at", at("23:59", dm))).data ?? []).map((x) => [Date.parse(x.start_at), Date.parse(x.end_at)]);
          hm5 = [];
          for (const h of [10, 11, 12, 13, 14, 15, 16, 17, 18, 19]) {
            const s0 = Date.parse(at(`${h}:00`, dm)) - 40 * 60e3, e0 = Date.parse(at(`${h}:00`, dm)) + 100 * 60e3;
            if (!bs.some(([x, y]) => x < e0 && s0 < y) && hm5.length < 5) hm5.push(h);
          }
          if (hm5.length >= 5) break;
        }
        const H = (i) => [`${hm5[i]}:00`, `${hm5[i] + 1}:00`];
        const bk = (i, contact = "090-2222-3333") => sb.rpc("create_reservation", { p_room_id: ROOM, p_start_at: at(H(i)[0], dm), p_end_at: at(H(i)[1], dm), p_name: "__TEST__", p_contact: contact });
        await setLim({ ...loose, max_days_ahead: 60 });
        r = await bk(0);
        check("先に取れる日数（60日）を超える予約は、理由つきで断られる", /60日先/.test(r.error?.message ?? ""), desc(r));
        await setLim(loose);
        await setLim({ ...loose, ip_limit_hour: 1 });
        r = await bk(0);
        check("同じ接続元から1時間に取れる件数を超えると、断られる（この接続元の予約は、これまでのテストで入っている）", /短時間に予約が集中/.test(r.error?.message ?? ""), desc(r));
        await setLim(loose);
        await setLim({ ...loose, ip_limit_day: 1 });
        r = await bk(0);
        check("1日の件数を超えても、断られる", /本日の予約の上限/.test(r.error?.message ?? ""), desc(r));
        await setLim(loose);
        r = await bk(0);
        const m1 = r.data;
        check("制限を緩めると、また予約できる", !r.error && typeof m1 === "number", desc(r));

        // メール通知の記録：一般の予約には1行できる。連絡先・管理画面のリンクも入る
        const ob = async (rid) => (await a.from("mail_outbox").select("status, subject, payload, error, reservation_id").eq("reservation_id", rid)).data ?? [];
        const rows = await ob(m1);
        check("一般の予約が入ると、メールの記録が1行できる（通知がオフなら「送らず」、テスト用の名前なら「テスト用」。送信待ちにはならない）",
          rows.length === 1 && ["disabled", "test"].includes(rows[0].status), JSON.stringify(rows[0] ?? {}).slice(0, 160));
        const pl = rows[0]?.payload ?? {};
        check("記録には 日付・時間・部屋・人数・名前・連絡先・管理画面のリンクが入る",
          pl.date === dm && pl.start === H(0)[0].padStart(5, "0") && pl.end === H(0)[1].padStart(5, "0") && !!pl.room && pl.people === 1 && pl.name === "__TEST__" && pl.contact === "090-2222-3333" && String(pl.admin_url).endsWith(`?date=${dm}`), JSON.stringify(pl).slice(0, 200));
        check("件名に 日付・時間・部屋・名前が入る", (rows[0]?.subject ?? "").includes(`${dm.slice(5, 7)}/${dm.slice(8, 10)}`) && (rows[0]?.subject ?? "").includes("__TEST__様"), rows[0]?.subject);
        // 管理者が入れた予約には、記録を作らない
        r = await a.from("reservations").insert({ room_id: ROOM, start_at: at(H(1)[0], dm), end_at: at(H(1)[1], dm), name: "__TEST__", category: "rental" }).select("id");
        check("管理者が入れた予約には、メールの記録はできない", !r.error && (await ob(r.data?.[0]?.id)).length === 0, desc(r));

        // 1時間のメールの上限：オンにして上限を1通にすると、2通目は「上限で停止」になる（予約は成功する）
        r = await a.from("notify_settings").update({ enabled: true, max_per_hour: 1 }).eq("id", 1);
        check("管理者は通知の設定を変えられる", !r.error, desc(r));
        const b2 = await bk(2), b3 = await bk(3);
        const o2 = await ob(b2.data), o3 = await ob(b3.data);
        check("上限（1時間1通）を超えた分は「上限で停止」になり、理由が残る。予約そのものは成功する",
          !b2.error && !b3.error && o3[0]?.status === "throttled" && /上限/.test(o3[0]?.error ?? "") && ["test", "throttled"].includes(o2[0]?.status), JSON.stringify([o2[0]?.status, o3[0]?.status, o3[0]?.error]));
        check("名前が __TEST__ の予約は、通知がオンでも送られない（送信待ち・送信中・送信済みにならない）", [...o2, ...o3].every((x) => !["pending", "sending", "sent"].includes(x.status)));
        await a.from("notify_settings").update({ enabled: orig.enabled, max_per_hour: orig.max_per_hour }).eq("id", 1);
        const back = (await a.from("notify_settings").select("enabled, max_per_hour").eq("id", 1).single()).data;
        check("通知の設定は、テストの前の状態に戻した", back?.enabled === orig.enabled && back?.max_per_hour === orig.max_per_hour, JSON.stringify(back));
        // 送り先がないまま「再送」しても、予約・画面は壊れず、理由が残る
        const failRow = (await a.from("mail_outbox").select("id").eq("reservation_id", b3.data).single()).data?.id;
        if (!orig.function_url) {
          r = await a.rpc("mail_outbox_retry", { p_id: failRow });
          const after = (await a.from("mail_outbox").select("status, error").eq("id", failRow).single()).data;
          check("送り先（URL）が未設定のまま再送しても、落ちずに「失敗」と理由（設定がない）が残る", !r.error && after?.status === "failed" && /設定/.test(after?.error ?? ""), JSON.stringify(after));
          r = await a.rpc("mail_outbox_sweep");
          check("状態を更新（mail_outbox_sweep）は管理者なら呼べて、エラーにならない", !r.error, desc(r));
        } else {
          console.log("⚠ 送り先（Edge Function の URL）が設定済みのため、再送のテストはスキップ（本物のメールが送られないように）");
        }
      }
    }


    // ───────── お客さんによる取り消し・お客さん向けメール（migration 025）。名前は __TEST__・2099年だけ。設定は最後に必ず元に戻す ─────────
    {
      const probe25 = await sb.rpc("public_config");
      if (probe25.error) {
        console.log("\n⚠ migration 025 が未実行のため、お客さんによる取り消しのテストはスキップ");
      } else {
        console.log("--- お客さんによる取り消し（migration 025）");
        const S0 = (await a.from("shop_settings").select("cancel_deadline_min, cancel_try_hour").eq("id", 1).single()).data;
        const N0 = (await a.from("notify_settings").select("enabled, max_per_hour, customer_mail_enabled, customer_mail_per_hour").eq("id", 1).single()).data;
        const setS = (o) => a.from("shop_settings").update(o).eq("id", 1);
        const setN = (o) => a.from("notify_settings").update(o).eq("id", 1);
        // 2099年の、ROOM に空きが取れる日を探す（ほかの予約から30分以上離れた1時間の空き）
        const pickDay = async (offsets, need) => {
          for (const k of offsets) {
            const d = new Date(Date.parse(date + "T00:00:00Z") + k * 864e5).toISOString().slice(0, 10);
            const bs = ((await sb.from("booked_slots").select("start_at, end_at").eq("room_id", ROOM).gte("start_at", at("00:00", d)).lt("start_at", at("23:59", d))).data ?? []).map((x) => [Date.parse(x.start_at), Date.parse(x.end_at)]);
            const hrs = [];
            for (const h of [10, 11, 12, 13, 14, 15, 16, 17, 18, 19]) {
              const s0 = Date.parse(at(`${h}:00`, d)) - 40 * 60e3, e0 = Date.parse(at(`${h}:00`, d)) + 100 * 60e3;
              if (!bs.some(([x, y]) => x < e0 && s0 < y) && hrs.length < need) hrs.push(h);
            }
            if (hrs.length >= need) return { d, hrs };
          }
          return null;
        };
        const day1 = await pickDay([238, 245, 252, 259, 266, 273, 280, 287], 5), day2 = await pickDay([294, 301, 308, 315, 322, 329, 336, 343], 7);
        if (!day1 || !day2) {
          console.log("⚠ 2099年に、取り消しのテストに使える空きの日が見つからなかったため、スキップ");
        } else {
          const v2 = (day, i, extra = {}) => sb.rpc("create_reservation_v2", { p_room_id: ROOM, p_start_at: at(`${day.hrs[i]}:00`, day.d), p_end_at: at(`${day.hrs[i] + 1}:00`, day.d), p_name: "__TEST__", ...extra });
          const first = (r) => (r.data ?? [])[0];
          const hashOf = async (id) => (await a.from("reservations").select("cancel_token_hash").eq("id", id)).error;
          try {
            await setS({ cancel_deadline_min: 120 });
            // 予約すると、取り消しコードが1回だけ返る
            r = await v2(day1, 0);
            const A = first(r);
            check("予約すると、取り消しコード（64文字・英数字）と、期限（利用開始の2時間前）が1回だけ返る", !r.error && /^[0-9a-f]{64}$/.test(A?.cancel_code ?? "") && A?.cancel_allowed === true && typeof A?.new_id === "number"
              && Date.parse(A?.cancel_deadline) === Date.parse(at(`${day1.hrs[0]}:00`, day1.d)) - 120 * 60e3, desc(r));
            r = await v2(day1, 1);
            const B = first(r);
            check("予約ごとに、別のコードになる（推測できない）", !!B?.cancel_code && B.cancel_code !== A.cancel_code);
            r = await sb.rpc("create_reservation", { p_room_id: ROOM, p_start_at: at(`${day1.hrs[2]}:00`, day1.d), p_end_at: at(`${day1.hrs[2] + 1}:00`, day1.d), p_name: "__TEST__" });
            check("今までの create_reservation は、これまでどおり予約の番号（数）を返す（既存の呼び出しを壊さない）", !r.error && typeof r.data === "number", desc(r));

            // ハッシュの列は、誰にも読めない
            r = await a.from("reservations").select("cancel_token_hash").eq("id", A.new_id);
            check("取り消しコードのハッシュの列は、管理者にも読めない", !!r.error, desc(r));
            r = await a.from("reservations").select("*").eq("id", A.new_id);
            check("管理者が全列（*）を読もうとしても、ハッシュの列があるので読めない（列を指定して読む）", !!r.error, desc(r));
            r = await sb.from("reservations").select("cancel_token_hash, email");
            check("一般の人は、ハッシュもメールアドレスも読めない", denied(r), desc(r));
            const { c: u14 } = await login(env.TEST_USER_EMAIL, env.TEST_USER_PASSWORD);
            if ((await u14.rpc("is_admin")).data === false) {
              r = await u14.from("reservations").select("cancel_token_hash");
              check("管理者でないユーザーも、ハッシュを読めない", denied(r), desc(r));
              r = await u14.from("reservations").select("email");
              check("管理者でないユーザーは、メールアドレスを読めない", denied(r), desc(r));
              r = await u14.rpc("public_reservation_by_token", { p_token: A.cancel_code });
              check("ログインしていても、取り消しの確認はコードで同じように使える（管理者かどうかは関係ない）", !r.error && (r.data ?? []).length === 1, desc(r));
            }
            await u14.auth.signOut();
            r = await a.from("reservations").select("id, email").eq("id", A.new_id);
            check("管理者は、予約のメールアドレスを読める", !r.error, desc(r));
            r = await sb.from("reservations").update({ cancelled_by: "customer" }).eq("id", A.new_id).select();
            check("一般の人は、予約の「取り消した人」を書き換えられない", denied(r), desc(r));
            r = await a.from("reservations").update({ cancel_token_hash: "x" }).eq("id", A.new_id).select();
            check("管理者も、ハッシュを書き換えられない", !!r.error, desc(r));
            const audit = (await a.from("audit_log").select("before, after").eq("table_name", "reservations").eq("row_id", String(A.new_id))).data ?? [];
            check("変更履歴にも、取り消しコードのハッシュ・コードそのものは残らない", audit.length >= 1 && !JSON.stringify(audit).includes("cancel_token_hash") && !JSON.stringify(audit).includes(A.cancel_code), JSON.stringify(audit).slice(0, 120));
            const ob0 = (await a.from("mail_outbox").select("payload, subject").eq("reservation_id", A.new_id)).data ?? [];
            check("メールの記録にも、取り消しコードは残らない", !JSON.stringify(ob0).includes(A.cancel_code));
            r = await a.from("mail_outbox").select("secret");
            check("メールの記録の「秘密」の列（取り消しリンク）は、管理者にも読めない", !!r.error, desc(r));
            r = await sb.from("cancel_attempts").select("*");
            check("一般の人は、取り消しの失敗の回数の表を読めない", denied(r), desc(r));

            // 取り消しの確認：コードが合えば1行。合わないときは、同じ「0行」
            r = await sb.rpc("public_reservation_by_token", { p_token: A.cancel_code });
            check("コードが合うと、部屋・日時・人数・期限が返る（名前・連絡先は返さない）", !r.error && (r.data ?? []).length === 1 && Object.keys(r.data[0]).sort().join(",") === "deadline,end_at,people,room_name,start_at", desc(r));
            const wrong = await sb.rpc("public_reservation_by_token", { p_token: "0".repeat(64) });
            const shortT = await sb.rpc("public_reservation_by_token", { p_token: "abc" });
            const nullT = await sb.rpc("public_reservation_by_token", { p_token: null });
            check("コードが合わない・短すぎる・空のときは、どれも同じ（エラーではなく0行）", !wrong.error && (wrong.data ?? []).length === 0 && !shortT.error && (shortT.data ?? []).length === 0 && !nullT.error && (nullT.data ?? []).length === 0, desc(wrong));
            r = await sb.rpc("public_cancel_by_token", { p_token: "1".repeat(64) });
            check("合わないコードでは取り消せない（false。理由は区別しない）", !r.error && r.data === false, desc(r));
            check("合わないコードで、ほかの予約が取り消されることはない（A も B も確定のまま）", ((await a.from("reservations").select("status").in("id", [A.new_id, B.new_id])).data ?? []).every((x) => x.status === "confirmed"));
            r = await sb.rpc("public_cancel_by_token", { p_token: A.cancel_code.slice(0, 60) });
            check("コードの一部だけでは取り消せない", r.data === false, desc(r));

            // 別の予約のコードでは、その予約だけが取り消される
            r = await sb.rpc("public_cancel_by_token", { p_token: B.cancel_code });
            check("B のコードで取り消せるのは B だけ（A はそのまま）", r.data === true && ((await a.from("reservations").select("status").eq("id", A.new_id).single()).data?.status === "confirmed")
              && ((await a.from("reservations").select("status, cancelled_by, cancelled_at").eq("id", B.new_id).single()).data?.status === "cancelled"), desc(r));
            const Bs = (await a.from("reservations").select("status, cancelled_by, cancelled_at").eq("id", B.new_id).single()).data;
            check("取り消すと、予約は「キャンセル」・取り消した人は「お客さん」・取り消した日時が入る", Bs?.status === "cancelled" && Bs?.cancelled_by === "customer" && !!Bs?.cancelled_at, JSON.stringify(Bs));
            r = await sb.rpc("public_cancel_by_token", { p_token: B.cancel_code });
            check("二重の取り消しは、できない（false）。取り消し後は、確認も0行", r.data === false && ((await sb.rpc("public_reservation_by_token", { p_token: B.cancel_code })).data ?? []).length === 0, desc(r));
            const bookedB = ((await sb.from("booked_slots").select("start_at").eq("room_id", ROOM).eq("start_at", at(`${day1.hrs[1]}:00`, day1.d))).data ?? []).length;
            check("取り消すと、その枠は一般の画面で空きに戻る（booked_slots から消える）", bookedB === 0);
            r = await v2(day1, 1);
            check("空きに戻った枠は、また予約できる", !r.error && typeof first(r)?.new_id === "number", desc(r));
            const histB = (await a.from("audit_log").select("before, after, actor_kind").eq("table_name", "reservations").eq("row_id", String(B.new_id)).eq("action", "update")).data ?? [];
            check("変更履歴に、お客さんによる取り消し（取り消した人＝お客さん・状態＝キャンセル）が、一般の画面からの操作として残る", histB.some((h) => h.after?.cancelled_by === "customer" && h.after?.status === "cancelled" && h.actor_kind === "public"), JSON.stringify(histB).slice(0, 160));
            const mailB = (await a.from("mail_outbox").select("kind, status, subject, payload").eq("reservation_id", B.new_id).eq("kind", "admin_cancel")).data ?? [];
            check("お店への取り消しの通知の記録ができる（件名「予約が取り消されました …」）。名前が __TEST__ なので、送らない（テスト用）", mailB.length === 1 && /予約が取り消されました/.test(mailB[0].subject) && ["test", "disabled", "throttled"].includes(mailB[0].status) && mailB[0].payload?.cancelled === true, JSON.stringify(mailB[0] ?? {}).slice(0, 180));

            // 対象外：実施済み・確定でない予約・削除した予約は取り消せない
            r = await a.from("reservations").update({ status: "used" }).eq("id", A.new_id).select("status");
            check("（準備）管理者が、予約を「実施済み」にした", r.data?.[0]?.status === "used", desc(r));
            r = await sb.rpc("public_cancel_by_token", { p_token: A.cancel_code });
            check("実施済みの予約は、コードが合っても取り消せない（同じ false・同じ0行）", r.data === false && ((await sb.rpc("public_reservation_by_token", { p_token: A.cancel_code })).data ?? []).length === 0, desc(r));
            await a.from("reservations").update({ status: "tentative" }).eq("id", A.new_id);
            r = await sb.rpc("public_cancel_by_token", { p_token: A.cancel_code });
            check("確定でない（仮予約）の予約も、取り消せない", r.data === false, desc(r));
            await a.from("reservations").update({ status: "confirmed" }).eq("id", A.new_id);
            r = await sb.rpc("public_reservation_by_token", { p_token: A.cancel_code });
            check("（準備）確定に戻すと、また取り消せる状態になる", (r.data ?? []).length === 1, desc(r));

            // 管理者が入れた予約・定期レッスンの回は、そもそもコードがないので取り消せない
            r = await a.from("reservations").insert({ room_id: ROOM, start_at: at(`${day1.hrs[3]}:00`, day1.d), end_at: at(`${day1.hrs[3] + 1}:00`, day1.d), name: "__TEST__", category: "rental" }).select("id");
            const adminId = r.data?.[0]?.id;
            check("管理画面から入れた予約には、取り消しコードがない（ハッシュなし。コードを推測しても対象外）", !!adminId && ((await sb.rpc("public_cancel_by_token", { p_token: "2".repeat(64) })).data === false));

            // 期限
            await setS({ cancel_deadline_min: 60000000 });
            r = await sb.rpc("public_cancel_by_token", { p_token: A.cancel_code });
            check("期限を過ぎたものは、取り消せない（取り消せる期限を、利用開始より前にした場合）。確認も0行", r.data === false && ((await sb.rpc("public_reservation_by_token", { p_token: A.cancel_code })).data ?? []).length === 0, desc(r));
            await setS({ cancel_deadline_min: 0 });
            r = await sb.rpc("public_reservation_by_token", { p_token: A.cancel_code });
            check("期限 0（利用開始までいつでも）なら、取り消せる。期限は利用開始の時刻", (r.data ?? []).length === 1 && Date.parse(r.data[0].deadline) === Date.parse(at(`${day1.hrs[0]}:00`, day1.d)), desc(r));
            await setS({ cancel_deadline_min: -1 });
            r = await sb.rpc("public_cancel_by_token", { p_token: A.cancel_code });
            check("期限 -1（取り消し不可）なら、コードが合っていても取り消せない。確認も0行", r.data === false && ((await sb.rpc("public_reservation_by_token", { p_token: A.cancel_code })).data ?? []).length === 0, desc(r));
            r = await v2(day1, 4);
            check("取り消し不可の設定のときは、予約しても取り消しコードを返さない（cancel_allowed=false）", !r.error && first(r)?.cancel_code === null && first(r)?.cancel_allowed === false, desc(r));
            r = await sb.rpc("public_config");
            check("公開の設定（public_config）：取り消し不可のときは cancel_enabled=false・期限は -1。返すのは、メールのスイッチ・取り消しの可否・取り消せる期限（migration 026）だけ", r.data?.cancel_enabled === false && r.data?.cancel_deadline_min === -1 && Object.keys(r.data ?? {}).sort().join(",") === "cancel_deadline_min,cancel_enabled,customer_mail", JSON.stringify(r.data));
            await setS({ cancel_deadline_min: 120 });
            r = await a.from("shop_settings").update({ cancel_deadline_min: -2 }).eq("id", 1);
            check("取り消せる期限は、-1 より小さくできない (23514)", r.error?.code === "23514", desc(r));
            const { c: u15 } = await login(env.TEST_USER_EMAIL, env.TEST_USER_PASSWORD);
            if ((await u15.rpc("is_admin")).data === false) {
              r = await u15.from("shop_settings").update({ cancel_deadline_min: 0 }).eq("id", 1).select();
              check("管理者でないユーザーは、取り消せる期限を変えられない", denied(r), desc(r));
            }
            await u15.auth.signOut();

            // 総当たり対策：接続元ごとの失敗の回数
            await setS({ cancel_try_hour: 1 });   // ここまでに、合わないコードで何度か失敗している（その分が数に入る）ので、1回に絞れば、上限に達した状態になる
            const t1 = await sb.rpc("public_reservation_by_token", { p_token: "3".repeat(64) });
            const t2 = await sb.rpc("public_cancel_by_token", { p_token: "4".repeat(64) });
            const t3 = await sb.rpc("public_reservation_by_token", { p_token: A.cancel_code });
            check("コードが合わない確認・取り消しが、1時間に決まった回数を超えると、断られる（しばらく時間をおく）。確認も取り消しも同じ", /しばらく時間をおいて/.test(t1.error?.message ?? "") && /しばらく時間をおいて/.test(t2.error?.message ?? ""), desc(t1));
            const t4 = await sb.rpc("public_cancel_by_token", { p_token: A.cancel_code });
            check("上限に達している間は、正しいコードでも、確認・取り消しは断られる（総当たりの道を塞ぐ）", /しばらく時間をおいて/.test(t3.error?.message ?? "") && /しばらく時間をおいて/.test(t4.error?.message ?? ""), desc(t4));
            await setS({ cancel_try_hour: 100000 });
            r = await sb.rpc("public_reservation_by_token", { p_token: A.cancel_code });
            check("上限を戻すと、正しいコードで確認できる", !r.error && (r.data ?? []).length === 1, desc(r));
            check("内部の関数（_find_cancellable・_cancel_gate・_cancel_fail）は、一般の人が呼べない", (await Promise.all([sb.rpc("_find_cancellable", { p_token: A.cancel_code, p_lock: false }), sb.rpc("_cancel_gate"), sb.rpc("_cancel_fail")])).every((x) => !!x.error));
            r = await sb.rpc("_enqueue_mail", { p_reservation: A.new_id, p_kind: "customer_confirm", p_secret: { cancel_url: "https://evil.example/" } });
            check("お客さん向けメールの記録をつくる内部関数も、一般の人は呼べない（宛先を指定してメールを送らせることはできない）", !!r.error, desc(r));
            r = await sb.rpc("public_cancel_by_token", { p_token: A.cancel_code });
            check("正しいコードで取り消せる（A）", r.data === true, desc(r));
          } finally {
            await setS({ cancel_deadline_min: S0.cancel_deadline_min, cancel_try_hour: 100000 });
          }

          // お客さん向けメール
          console.log("--- お客さん向けの確認メール（migration 025）");
          try {
            await setS({ cancel_deadline_min: 120 });
            await setN({ customer_mail_enabled: false, customer_mail_per_hour: N0.customer_mail_per_hour });
            r = await sb.rpc("public_config");
            check("オフのとき、public_config の customer_mail は false（予約フォームのメール欄を出さない）", r.data?.customer_mail === false, JSON.stringify(r.data));
            const mails = async (id) => (await a.from("mail_outbox").select("kind, status, to_email, subject, payload, error").eq("reservation_id", id).eq("kind", "customer_confirm")).data ?? [];
            r = await v2(day2, 0, { p_email: "Student.Test@Example.TEST" });
            const E0 = first(r);
            let m = await mails(E0?.new_id);
            check("メールアドレスを入れて予約できる（小文字にそろえて保存）。オフのときは、記録に「送らず」と残るだけで、送らない", !r.error && m.length === 1 && m[0].status === "disabled" && m[0].to_email === "student.test@example.test", JSON.stringify(m[0] ?? {}).slice(0, 200));
            check("お客さん向けの記録に、連絡先・管理画面のリンクは入らない。取り消しリンクも記録に残らない", !JSON.stringify(m[0]?.payload).includes("admin_url") && !JSON.stringify(m[0]?.payload).includes("contact") && !JSON.stringify(m).includes(E0.cancel_code));
            r = await a.from("reservations").select("email").eq("id", E0?.new_id).single();
            check("管理者は、予約のメールアドレスを読める（小文字）", r.data?.email === "student.test@example.test", desc(r));
            r = await v2(day2, 1, { p_email: "not-an-email" });
            check("メールアドレスの形が違うときは、予約を断る（理由つき）", /メールアドレスを確認/.test(r.error?.message ?? ""), desc(r));
            r = await v2(day2, 1, { p_email: "a".repeat(96) + "@x.jp" });
            check("メールアドレスは100文字まで", /メールアドレスを確認/.test(r.error?.message ?? ""), desc(r));
            r = await v2(day2, 1, { p_email: "a@b.c, d@e.f" });
            check("宛先を複数にするような入力（コンマ区切り）は断る", !!r.error, desc(r));
            r = await v2(day2, 1);
            m = await mails(first(r)?.new_id);
            check("メールアドレスなしの予約には、お客さん向けの記録はできない", !r.error && m.length === 0, desc(r));

            // オンにすると
            await setN({ customer_mail_enabled: true });
            r = await sb.rpc("public_config");
            check("オンのとき、public_config の customer_mail は true", r.data?.customer_mail === true, JSON.stringify(r.data));
            r = await v2(day2, 2, { p_email: "ok1@example.test" });
            m = await mails(first(r)?.new_id);
            check("オンのとき、お客さん向けの記録ができる。名前が __TEST__ なので、送らない（テスト用）。1つの予約につき1通", !r.error && m.length === 1 && m[0].status === "test" && /ご予約を受け付けました/.test(m[0].subject), JSON.stringify(m[0] ?? {}).slice(0, 200));
            // 独立した上限：1時間の総数（上限2通以下の設定のときは、テスト用の記録も数える）
            await setN({ customer_mail_per_hour: 1 });
            r = await v2(day2, 3, { p_email: "ok2@example.test" });
            m = await mails(first(r)?.new_id);
            check("お客さん向けメールの1時間の上限を超えると、その記録は「上限で停止」になる（予約は成功する）", !r.error && m[0]?.status === "throttled" && /上限/.test(m[0]?.error ?? ""), JSON.stringify(m[0] ?? {}).slice(0, 200));
            await setN({ customer_mail_per_hour: 1000 });
            const adminMail = (await a.from("mail_outbox").select("status").eq("reservation_id", first(r)?.new_id).eq("kind", "admin_new")).data ?? [];
            check("お客さん向けの上限は、お店向けの通知の上限とは別（お客さん向けが止まっても、お店向けの記録は止まらない）", adminMail.length === 1 && adminMail[0].status !== "throttled", JSON.stringify(adminMail));
            // 同じ宛先は1日3通まで（接続元ごとの上限（1時間5通）も働く）
            let lastS = null;
            for (let i = 4; i < 7; i++) { r = await v2(day2, i, { p_email: "same@example.test" }); const mm = await mails(first(r)?.new_id); lastS = mm[0]; }
            const cnt = ((await a.from("mail_outbox").select("id").eq("kind", "customer_confirm").eq("to_email", "same@example.test").neq("status", "throttled")).data ?? []).length;
            check("同じ宛先・同じ接続元へのお客さん向けメールには、上限がある（3通まで。それ以上は「上限で停止」）", cnt <= 3 && (lastS?.status === "throttled" || cnt === 3), `送る記録 ${cnt} / 最後 ${lastS?.status}`);
          } finally {
            await setN({ customer_mail_enabled: N0.customer_mail_enabled, customer_mail_per_hour: N0.customer_mail_per_hour });
            const backN = (await a.from("notify_settings").select("customer_mail_enabled, customer_mail_per_hour").eq("id", 1).single()).data;
            check("お客さん向けメールの設定は、テストの前の状態に戻した", backN?.customer_mail_enabled === N0.customer_mail_enabled && backN?.customer_mail_per_hour === N0.customer_mail_per_hour, JSON.stringify(backN));
            const backS = (await a.from("shop_settings").select("cancel_deadline_min").eq("id", 1).single()).data;
            check("取り消せる期限は、テストの前の値に戻した", backS?.cancel_deadline_min === S0.cancel_deadline_min, JSON.stringify(backS));
          }
        }
      }
    }

    // ───────── お知らせ（migration 028）。文は __TEST__ で始まるものだけ。最後に必ず消す ─────────
    {
      const probe28 = await a.from("notices").select("id").limit(1);
      if (probe28.error) {
        console.log("\n⚠ migration 028 が未実行のため、お知らせのテストはスキップ");
      } else {
        console.log("--- お知らせ（migration 028）");
        const T = "__TEST__";
        const ins = (o) => a.from("notices").insert({ body: `${T} 通常`, ...o }).select("id");
        try {
          r = await ins({ link_url: "https://example.com/news", sort_order: 9001 });
          const n1 = r.data?.[0]?.id;
          check("管理者はお知らせを追加できる（https のリンクつき）", !!n1, desc(r));
          r = await ins({ body: `${T} 非表示`, active: false, sort_order: 9002 });
          const n2 = r.data?.[0]?.id;
          check("管理者は、表示しないお知らせも追加できる", !!n2, desc(r));
          r = await a.from("notices").select("id, active").in("id", [n1, n2].filter(Boolean));
          check("管理者は、表示しないお知らせも読める", (r.data ?? []).length === 2, desc(r));

          // 一般の人
          r = await sb.from("notices").select("id, body, link_url, sort_order, active, created_at").in("id", [n1, n2].filter(Boolean));
          check("一般の人は、表示するお知らせ（active）を読める。表示しないものは読めない", !r.error && (r.data ?? []).length === 1 && r.data[0].id === n1 && r.data[0].body === `${T} 通常` && r.data[0].link_url === "https://example.com/news", desc(r));
          r = await sb.from("notices").select("id").eq("id", n2);
          check("一般の人は、表示しないお知らせを id を指定しても読めない（0件）", !r.error && (r.data ?? []).length === 0, desc(r));
          r = await sb.from("notices").insert({ body: `${T} 一般から` }).select("id");
          check("一般の人はお知らせを追加できない", !!r.error, desc(r));
          r = await sb.from("notices").update({ body: `${T} 書き換え` }).eq("id", n1).select("id");
          check("一般の人はお知らせを書き換えられない", denied(r), desc(r));
          r = await sb.from("notices").delete().eq("id", n1).select("id");
          check("一般の人はお知らせを削除できない", denied(r), desc(r));
          check("書き換え・削除のあとも、お知らせは変わっていない", (await a.from("notices").select("body").eq("id", n1).single()).data?.body === `${T} 通常`);
          const { c: u28 } = await login(env.TEST_USER_EMAIL, env.TEST_USER_PASSWORD);
          if ((await u28.rpc("is_admin")).data === false) {
            r = await u28.from("notices").insert({ body: `${T} ユーザーから` }).select("id");
            check("管理者でないログイン済みユーザーはお知らせを追加できない", !!r.error, desc(r));
            r = await u28.from("notices").update({ body: `${T} x` }).eq("id", n1).select("id");
            check("管理者でないログイン済みユーザーは書き換えられない", denied(r), desc(r));
            r = await u28.from("notices").delete().eq("id", n1).select("id");
            check("管理者でないログイン済みユーザーは削除できない", denied(r), desc(r));
            r = await u28.from("notices").select("id").eq("id", n2);
            check("管理者でないログイン済みユーザーは、表示しないものを読めない", !r.error && (r.data ?? []).length === 0, desc(r));
          }
          await u28.auth.signOut();

          // 入力の制約
          for (const [label, o] of [
            ["http:// のリンク先は拒否 (23514)", { link_url: "http://example.com" }],
            ["javascript: のリンク先は拒否 (23514)", { link_url: "javascript:alert(1)" }],
            ["空白を含むリンク先は拒否 (23514)", { link_url: "https://example.com/a b" }],
            ["タグ（<）を含む文は拒否 (23514)", { body: `${T} <script>alert(1)</script>` }],
            ["空の文は拒否 (23514)", { body: "   " }],
            ["41字の文は拒否 (23514)", { body: T + "あ".repeat(41 - T.length) }],
          ]) {
            r = await ins(o);
            check(label, r.error?.code === "23514", desc(r));
          }
          r = await ins({ body: T + "あ".repeat(40 - T.length), sort_order: 9003 });
          check("ちょうど40字の文は登録できる", !!r.data?.[0]?.id, desc(r));
          r = await a.from("notices").update({ link_url: "ftp://example.com" }).eq("id", n1).select("id");
          check("あとから https:// 以外のリンク先に変えるのも拒否 (23514)", r.error?.code === "23514", desc(r));
          r = await a.from("notices").update({ link_url: null, active: false, sort_order: 9005 }).eq("id", n1).select("id");
          check("リンク先を外す・表示しない・並び順を変えるのは、管理者ならできる", !r.error && r.data?.length === 1, desc(r));

          // 変更履歴
          const au = (await a.from("audit_log").select("action, table_name, after").eq("table_name", "notices").eq("row_id", String(n1)).order("id")).data ?? [];
          check("追加・変更が変更履歴（audit_log）に残る", au.length >= 2 && au[0].action === "insert" && au.some((x) => x.action === "update"), JSON.stringify(au.map((x) => x.action)));
          r = await sb.from("audit_log").select("id").eq("table_name", "notices").limit(1);
          check("変更履歴は一般の人には読めない", denied(r), desc(r));
          r = await a.from("notices").delete().eq("id", n2).select("id");
          check("管理者は削除できる", r.data?.length === 1, desc(r));
        } finally {
          await a.from("notices").delete().like("body", "\\_\\_TEST\\_\\_%");
          const leftN = await a.from("notices").select("id").like("body", "\\_\\_TEST\\_\\_%");
          check("テストのお知らせは、この節の最後に全部消した", !leftN.error && (leftN.data ?? []).length === 0, `${(leftN.data ?? []).length}件`);
        }
      }
    }

    r = await a.from("admins").insert({ user_id: "00000000-0000-0000-0000-000000000000" });
    check("管理者でも API から管理者を追加できない（SQL Editor のみ）", !!r.error, desc(r));
    await a.auth.signOut();
  }
}

} catch (e) {
  ng++;
  console.log(`❌ テストが途中で止まりました  (${e?.message ?? e})`);
} finally {
  await cleanup();
}

console.log(`\n結果: ${ok} 件OK / ${ng} 件NG`);
process.exit(ng ? 1 : 0);
