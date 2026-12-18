// 管理画面のテスト・スクリーンショット用：ログイン済みの管理者とサンプルデータを通信のモックで再現する（DB には触れない）
export const DAY = "2026-11-27";
export const t = (hm, d = DAY) => `${d}T${hm}:00+09:00`;

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const jwt = `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ sub: "u1", exp: 4102444800, role: "authenticated", email: "admin@example.com" })}.x`;
export const session = {
  access_token: jwt, token_type: "bearer", expires_in: 3600, expires_at: 4102444800, refresh_token: "r",
  user: { id: "u1", aud: "authenticated", role: "authenticated", email: "admin@example.com", app_metadata: {}, user_metadata: {}, created_at: t("09:00") },
};

const room = (id, name, color, o = {}) => ({ id, name, color, capacity: 4, description: null, sort_order: id, is_public: false,
  instruments: null, is_hall: false, target_rate: 40, sales_target: 20000, ...o });
export const ROOMS = [
  room(1, "2階 練習室A", "#4f7a87", { capacity: 5, is_public: true, description: "ドラムセット" }),
  room(2, "2階 練習室B", "#8a6474", { capacity: 3, is_public: true }),
  room(3, "L-1", "#7a7a52", { instruments: "アップライトピアノ" }),
  room(4, "M-3", "#5b6f8f", { instruments: "グランドピアノ、ステージア ELS-01C" }),
  room(5, "ホール", "#6b6b6b", { capacity: 30, instruments: "グランドピアノ", is_hall: true }),
];

let seq = 0;
export const R = (room_id, s, e, name, o = {}) => ({
  id: ++seq, room_id, start_at: t(s), end_at: t(e), name, school: null, source: "admin", status: "confirmed",
  created_at: t("08:12", "2026-11-25"), cancelled_at: null, category: "rental", teacher: null, course: null, people: 1,
  contact: null, staff: null, note: null, payment: "unpaid", extras: [], discount: 0, price_override: null, deleted_at: null,
  price_base: 0, price_extras: 0, price_net: 0, price_tax: 0, price_total: 0, series_id: null, lesson_id: null, parking: 0, ...o,
});
// 練習室A: 11:00-12:30 仮予約（一般貸出）、17:15-18:45 確定 ／ B: 13:00-14:00 メンテナンス ／ L-1: 16:00-17:00 レッスン
export const RESERVATIONS = [
  R(1, "11:00", "12:30", "山田 太郎", { status: "tentative", school: "○○中学校", source: "○○中", contact: "090-1234-5678", price_net: 1500, price_total: 1650 }),
  R(1, "17:15", "18:45", "佐藤 花子", { school: "△△高校", source: "△△高", payment: "paid", price_net: 1500, price_total: 1650 }),
  R(2, "13:00", "14:00", "ピアノ調律", { category: "maint", payment: "free" }),
  R(3, "16:00", "17:00", "生徒 12", { category: "lesson", teacher: "高山", course: "ピアノ初級", payment: "free", series_id: "s1", lesson_id: 1, parking: 5, price_override: 10000 }),
  R(3, "17:00", "18:00", "生徒 5", { category: "pass", teacher: "三吉", payment: "free", status: "used", lesson_id: 1, parking: 4 }),
  R(4, "10:00", "11:30", "体験 鈴木", { category: "lesson", teacher: "戸嶋", payment: "free", parking: 3 }),   // 単発の通常レッスン（定期ではない）・駐車場3台
  R(5, "13:00", "15:00", "発表会リハーサル", { category: "event", people: 12, payment: "unpaid" }),
  R(4, "15:00", "16:00", "田中 次郎", { status: "cancelled", cancelled_at: t("09:30"), cancelled_by: "customer", email: "tanaka@example.test" }),
];
export const SETTINGS = { base_per_hour: 1000, add_per_person: 100, hall_per_hour: 1500, tax_rate: 10, public_charge: true };
export const EXTRAS = [
  { id: 1, name: "グランドピアノ", price: 500, unit: "hour", sort_order: 1, active: true },
  { id: 2, name: "その他打楽器", price: 300, unit: "once", sort_order: 2, active: true },
];
/** quote_price と同じ計算（モック用） */
export function quote(rooms, b) {
  const h = (Date.parse(b.p_end_at) - Date.parse(b.p_start_at)) / 3600e3, S = SETTINGS;
  let base = 0, ex = 0;
  if (b.p_category === "rental") {
    if (rooms.find((r) => r.id === b.p_room_id)?.is_hall) {
      base = S.hall_per_hour * h;
      ex = EXTRAS.filter((x) => (b.p_extras ?? []).includes(x.name)).reduce((a, x) => a + x.price * (x.unit === "hour" ? h : 1), 0);
    } else base = (S.base_per_hour + Math.max(0, (b.p_people ?? 1) - 1) * S.add_per_person) * h;
  }
  base = Math.round(base); ex = Math.round(ex);
  const net = Math.max(0, b.p_override ?? base + ex - (b.p_discount ?? 0)), tax = Math.round((net * S.tax_rate) / 100);
  return [{ base, extras: ex, net, tax, total: net + tax }];
}
/** create_series のモック：2回目は重複、3回目は定休日 */
const series = (b) => {
  const out = [];
  for (let i = 0, d = b.p_first; d <= b.p_until; i++, d = new Date(Date.parse(d + "T00:00:00Z") + b.p_every_days * 864e5).toISOString().slice(0, 10)) {
    const reason = i === 1 ? "重複：16:00〜17:00 生徒 3" : i === 2 ? "定休日" : null;
    out.push({ day: d, ok: !reason, reason, id: reason || b.p_dry_run ? null : 1000 + i });
  }
  return out;
};
export const SHOP = { analysis_open: "09:00:00", analysis_close: "21:00:00", lesson_buffer_min: 30, parking_limit: 9, parking_notice_threshold: 4, lesson_warn_from_day: 20, max_days_ahead: 60, ip_limit_hour: 10, ip_limit_day: 20, cancel_deadline_min: 120, cancel_try_hour: 10 };

// 講師マスタ・定期レッスン（migration 012）
export const TEACHERS = [
  { id: 1, name: "高山", active: true, sort_order: 1 }, { id: 2, name: "三吉", active: true, sort_order: 2 },
  { id: 3, name: "戸嶋", active: true, sort_order: 3 }, { id: 4, name: "扇", active: false, sort_order: 4 },
];
const L = (id, o) => ({ id, student_name: "", school: null, teacher: null, course: null, contact: null, note: null, room_id: 3, weekday: 5,
  start_time: "16:00:00", end_time: "17:00:00", plan_count: null, monthly_fee: null, venue_rate: null, venue_fee: null, parking: 0,
  starts_on: "2026-04-03", ends_on: null, hold_until: "2027-11-26", auto_extend: true, ...o });
export const LESSONS = [
  L(1, { student_name: "山本 花", teacher: "高山", course: "ピアノ初級", contact: "090-0000-0000", plan_count: 4, monthly_fee: 12000, venue_rate: 25, venue_fee: 3000, parking: 2 }),
  L(2, { student_name: "旧 定期 太郎", room_id: 4, weekday: 3, start_time: "15:00:00", end_time: "16:00:00", starts_on: "2026-09-02", ends_on: "2026-12-23", hold_until: "2026-12-23", auto_extend: false }),
  L(3, { student_name: "鈴木 次郎", teacher: "三吉", course: "ギター", room_id: 4, weekday: 3, start_time: "17:00:00", end_time: "18:00:00",
    plan_count: 2, monthly_fee: 8000, venue_rate: 25, venue_fee: 2000, parking: 1 }),
  // 終了済み（終了日が過ぎた）定期：一覧では初期状態で隠れる。月末の確定・会場費の請求では、過去分を今までどおり扱う
  // 半角カナの名前（検索の確認用）：講師なし・曜日は火
  L(6, { student_name: "ﾔﾏﾀﾞ ｼﾞｭﾆｱ", school: "ｱｲｳ音楽院", course: "ﾋﾟｱﾉ", room_id: 4, weekday: 2, start_time: "16:00:00", end_time: "17:00:00" }),
  L(5, { student_name: "終了 花子", teacher: "高山", course: "ピアノ", room_id: 4, weekday: 2, start_time: "18:00:00", end_time: "19:00:00", plan_count: 4, monthly_fee: 10000, venue_rate: 20, venue_fee: 2000, starts_on: "2026-04-07", ends_on: "2026-10-31", hold_until: "2026-10-31", auto_extend: false }),
];
/** create_lesson のモック：1回目と3〜4回目は仮押さえできる、2回目は重複、3回目は定休日。駐車場 6台以上は「上限超え」 */
export const lessonPlan = (b) => {
  const f = b.p_fields, out = [];
  for (let i = 0, d = f.starts_on; i < 5; i++, d = new Date(Date.parse(d + "T00:00:00Z") + 7 * 864e5).toISOString().slice(0, 10)) {
    const warn = f.parking > 5 && i === 0 ? "駐車場が9台を超えています（最大" + (f.parking + 4) + "台）" : null;   // 警告だけ：ok のまま
    const reason = i === 1 ? "重複：16:00〜17:00 生徒 3" : i === 2 ? "定休日" : null;
    out.push({ day: d, ok: !reason, reason: reason ?? warn, id: reason || b.p_dry_run ? null : 2000 + i });
  }
  return out;
};
export const EXTEND_SKIPPED = [{ lesson: 1, day: "2027-01-01", ok: false, reason: "重複：16:00〜17:00 生徒 3" }];
const A = (id, at, kind, email, table_name, row_id, action, before, after) => ({ id, at: t(at), actor_kind: kind, actor_email: email, table_name, row_id, action, before, after });
export const AUDIT = [
  A(5, "10:05", "admin", "admin@example.com", "reservations", "8", "update", { status: "confirmed", cancelled_at: null }, { status: "cancelled", cancelled_at: t("10:05") }),
  A(4, "09:40", "public", null, "reservations", "1", "insert", null,
    { id: 1, room_id: 1, start_at: t("11:00"), end_at: t("12:30"), name: "山田 太郎", school: "○○中学校", category: "rental", status: "tentative", people: 1, payment: "unpaid", extras: [], discount: 0, price_total: 1650, source: "○○中" }),
  A(3, "09:30", "admin", "admin@example.com", "price_settings", "1", "update", { tax_rate: 8 }, { tax_rate: 10 }),
  A(2, "09:20", "admin", "admin@example.com", "business_hours", "0", "update", { is_closed: false }, { is_closed: true }),
  A(1, "09:00", "system", null, "rooms", "3", "insert", null, { id: 3, name: "L-1", capacity: 4, is_public: false, instruments: "アップライトピアノ" }),
  // 1回の操作（定期レッスンの登録）で3件。同じ時刻・同じ人・同じ表・同じ種類なので1行にまとまる
  ...[8, 7, 6].map((id, i) => A(id, "08:50", "admin", "admin@example.com", "reservations", String(100 + i), "insert", null,
    { id: 100 + i, room_id: 3, start_at: t("16:00", `2026-12-${String(4 + 7 * (2 - i)).padStart(2, "0")}`), end_at: t("17:00", `2026-12-${String(4 + 7 * (2 - i)).padStart(2, "0")}`),
      name: "山本 花", category: "lesson", status: "tentative", people: 1, payment: "free", parking: 2, lesson_id: 1 })),
];
const S = (lesson, room, date, s0, e0, name, o = {}) => R(room, s0, e0, name, {
  lesson_id: lesson, category: "lesson", payment: "free", status: "tentative", parking: lesson === 1 ? 2 : 1, start_at: t(s0, date), end_at: t(e0, date), ...o });
export const SESSIONS = [
  ...["2026-11-06", "2026-11-13", "2026-11-20"].map((d) => S(1, 3, d, "16:00", "17:00", "山本 花", { status: "used" })),
  S(1, 3, "2026-11-27", "16:00", "17:00", "山本 花"),
  ...["2026-12-04", "2026-12-11", "2026-12-25"].map((d) => S(1, 3, d, "16:00", "17:00", "山本 花")),
  // 12/18 の回は 12/19(土) 10:00 へ臨時変更済み
  S(1, 3, "2026-12-19", "10:00", "11:00", "山本 花", { status: "confirmed", moved_from: t("16:00", "2026-12-18"), moved_from_room: 3 }),
  // 終了済みの定期（終了 花子）の過去の回：10月に2回（月末の確定・請求では、一覧から隠れていても扱える）
  ...["2026-10-06", "2026-10-13"].map((d) => S(5, 4, d, "18:00", "19:00", "終了 花子", { status: "used" })),
  ...["2026-11-04", "2026-11-11", "2026-11-18", "2026-11-25"].map((d) => S(3, 4, d, "17:00", "18:00", "鈴木 次郎", { status: "used" })),
  ...["2026-12-02", "2026-12-09", "2026-12-16", "2026-12-23", "2026-12-30"].map((d) => S(3, 4, d, "17:00", "18:00", "鈴木 次郎")),
];
// 会場費の請求（migration 016）：2026年11月は3件（未収5,500円・入金済2,000円）、12月は山本 花だけ
const B = (id, lesson, month, student, teacher, course, plan, fee, rate, venue, status, paid_on = null) => ({
  id, lesson_id: lesson, month: `${month}-01`, student_name: student, teacher, course, plan_count: plan, monthly_fee: fee, venue_rate: rate, venue_fee: venue, status, paid_on, note: null });
export const BILLS = [
  B(1, 1, "2026-11", "山本 花", "高山", "ピアノ初級", 4, 12000, 25, 3000, "unpaid"),
  B(2, 3, "2026-11", "鈴木 次郎", "三吉", "ギター", 2, 8000, 25, 2000, "paid", "2026-11-05"),
  B(3, 4, "2026-11", "田中 美咲", "高山", "ピアノ中級", 3, 10000, 25, 2500, "unpaid"),
  B(4, 1, "2026-12", "山本 花", "高山", "ピアノ初級", 4, 12000, 25, 3000, "unpaid"),
];
// 一般来店の行（migration 017）：15:00頃に2件・11:00頃に1件の来店予定、扇の不在 13:00〜15:00
const V = (id, at, name, o = {}) => ({ id, visit_at: t(at), name, contact: null, purpose: "other", cars: 0, stay_minutes: null, note: null, staff: "受付", ...o });
export const VISITS = [
  V(1, "11:00", "木村 様", { purpose: "browse", contact: "090-1111-2222" }),
  V(2, "15:00", "山田 様", { purpose: "repair", contact: "090-3333-4444", cars: 1, stay_minutes: 30, note: "ギターの調整" }),
  V(3, "15:00", "佐々木 様", { purpose: "trial", cars: 1 }),
];
export const ABSENCES = [{ id: 1, staff_name: "扇", start_at: t("13:00"), end_at: t("15:00"), reason: "外出" }];
export const CLOSURES = [{ id: 1, room_id: null, start_at: t("20:00"), end_at: t("21:00"), reason: "店の都合" }];

/** ログイン済みの管理者として /admin を開く */
export async function openAdmin(page, url, { rooms = ROOMS, reservations = RESERVATIONS, closures = CLOSURES, hours = [], shop = SHOP, shopTables = true } = {}) {
  await page.route(/\/auth\/v1\/token/, (r) => r.fulfill({ json: session }));
  await page.route(/\/auth\/v1\/user/, (r) => r.fulfill({ json: session.user }));
  await page.route(/\/rest\/v1\/rpc\/is_admin/, (r) => r.fulfill({ json: true }));
  await page.route(/\/rest\/v1\/rpc\/quote_price/, (r) => r.fulfill({ json: quote(rooms, r.request().postDataJSON()) }));
  await page.route(/\/rest\/v1\/rpc\/create_series/, (r) => r.fulfill({ json: series(r.request().postDataJSON()) }));
  await page.route(/\/rest\/v1\/rpc\/search_free_rooms/, (r) => r.fulfill({ json: rooms.filter((x) => x.id !== 1).map((x) => ({ room_id: x.id, name: x.name,
    instruments: x.instruments, capacity: x.capacity, is_hall: x.is_hall, is_public: x.is_public, total: quote(rooms, { p_category: "rental", p_room_id: x.id,
      p_start_at: t("10:00"), p_end_at: t("11:00"), p_people: 1 })[0].total })) }));
  await page.route(/\/rest\/v1\/hall_extras/, (r) => r.fulfill({ json: EXTRAS }));
  // shopTables=false：来店予定・不在のテーブルがない状態（migration 017 の前）
  const noTable = (r) => r.fulfill({ status: 404, json: { code: "42P01", message: "relation does not exist" } });
  await page.route(/\/rest\/v1\/visits/, (r) => !shopTables ? noTable(r) : r.request().method() === "GET" ? r.fulfill({ json: VISITS }) : r.fulfill({ status: 201, body: "" }));
  await page.route(/\/rest\/v1\/absences/, (r) => !shopTables ? noTable(r) : r.request().method() === "GET" ? r.fulfill({ json: ABSENCES }) : r.fulfill({ status: 201, body: "" }));
  await page.route(/\/rest\/v1\/lesson_bills/, (r) => {
    if (r.request().method() !== "GET") return r.fulfill({ status: 204, body: "" });
    const m = /month=eq\.(\d{4}-\d{2}-\d{2})/.exec(r.request().url())?.[1];
    return r.fulfill({ json: BILLS.filter((b) => b.month === m) });
  });
  await page.route(/\/rest\/v1\/rpc\/generate_lesson_bills/, (r) => r.fulfill({ json: [{ created: 0, existing: 3, skipped: 1 }] }));
  await page.route(/\/rest\/v1\/teachers/, (r) => r.request().method() === "GET" ? r.fulfill({ json: TEACHERS }) : r.fulfill({ status: 201, json: [] }));
  await page.route(/\/rest\/v1\/lessons/, (r) => r.fulfill({ json: LESSONS }));
  await page.route(/\/rest\/v1\/rpc\/create_lesson/, (r) => r.fulfill({ json: lessonPlan(r.request().postDataJSON()) }));
  await page.route(/\/rest\/v1\/rpc\/update_lesson/, (r) => r.fulfill({ status: 204, body: "" }));
  await page.route(/\/rest\/v1\/rpc\/end_lesson/, (r) => r.fulfill({ json: 12 }));
  await page.route(/\/rest\/v1\/rpc\/extend_lesson_holds/, (r) => r.fulfill({ json: EXTEND_SKIPPED }));
  await page.route(/\/rest\/v1\/shop_settings/, (r) => r.request().method() === "GET" ? r.fulfill({ json: shop }) : r.fulfill({ status: 204 }));
  await page.route(/\/rest\/v1\/audit_log/, (r) => r.fulfill({ json: AUDIT }));
  await page.route(/\/rest\/v1\/price_settings/, (r) => r.fulfill({ json: SETTINGS }));
  await page.route(/\/rest\/v1\/rooms/, (r) => r.fulfill({ json: rooms }));
  await page.route(/\/rest\/v1\/reservations/, (r) => r.request().method() === "GET"
    ? r.fulfill({ json: r.request().url().includes("lesson_id=not.is.null") ? SESSIONS : reservations }) : r.fulfill({ status: 201, json: [] }));
  await page.route(/\/rest\/v1\/rpc\/confirm_lesson_months/, (r) => r.fulfill({ json: r.request().postDataJSON().p_items.map((it) => ({ lesson: it.lesson, confirmed: it.days.length, released: 0, failures: [] })) }));
  await page.route(/\/rest\/v1\/rpc\/(move|unmove)_lesson_session/, (r) => r.fulfill({ status: 204, body: "" }));
  await page.route(/\/rest\/v1\/closures/, (r) => r.fulfill({ json: closures }));
  await page.route(/\/rest\/v1\/business_hours/, (r) => r.fulfill({ json: hours }));
  // 定期レッスンの回の削除・台数の変更（migration 029）：サーバーの数え方をまねる。呼び出しは page.scopeCalls に残る。
  // 会場費の請求（page.scopeMock.bills：月 → paid／unpaid）。入金済みの月の回だけが、削除されずに残る（未収の月の回は消せる。月を unpaid_months で返す）。今日は 2026-11-27。yearShift：返す日付の年をずらす
  page.scopeCalls = [];
  page.scopeMock = { bills: { "2026-11": "paid", "2026-12": "unpaid" }, yearShift: 0 };
  await page.route(/\/rest\/v1\/rpc\/(delete_lesson_sessions|set_lesson_parking)/, (r) => {
    const q = r.request(), b = q.postDataJSON(), name = /rpc\/(\w+)/.exec(q.url())[1];
    page.scopeCalls.push({ name, ...b });
    const TODAY = "2026-11-27", d = (x) => x.start_at.slice(0, 10), orig = (x) => (x.moved_from ?? x.start_at);
    const target = [...reservations, ...SESSIONS].find((x) => x.id === b.p_reservation);
    if (!target?.lesson_id) return r.fulfill({ status: 400, json: { code: "P0001", message: "定期レッスンの回ではありません" } });
    const all = SESSIONS.filter((x) => x.lesson_id === target.lesson_id && !x.deleted_at).sort((x, y) => x.start_at.localeCompare(y.start_at));
    const scoped = b.p_scope === "one" ? [target] : all.filter((x) => b.p_scope === "from" ? orig(x) >= orig(target) : true);
    const yr = (x) => x && page.scopeMock.yearShift ? `${Number(x.slice(0, 4)) + page.scopeMock.yearShift}${x.slice(4)}` : x;
    const span = (xs) => ({ first_day: xs.length ? yr(d(xs[0])) : null, last_day: xs.length ? yr(d(xs.at(-1))) : null });
    if (name === "set_lesson_parking") {
      const xs = scoped.filter((x) => (x.status === "tentative" || x.status === "confirmed") && (b.p_scope === "one" || d(x) >= TODAY));
      const over = b.p_parking >= 7;
      return r.fulfill({ json: [{ n_target: xs.length, n_changed: xs.filter((x) => x.parking !== b.p_parking).length, n_over: over ? xs.length : 0, max_total: b.p_parking + 4, parking_limit: 9, ...span(xs) }] });
    }
    let keep = 0, pastFree = 0; const del = [], months = [], umonths = [];
    for (const x of scoped) {
      const mon = d(x).slice(0, 7), bill = page.scopeMock.bills[mon] ?? "", past = d(x) < TODAY && b.p_scope === "all";
      if (past && !b.p_include_past) { if (bill !== "paid") pastFree++; continue; }
      if (bill === "paid") { keep++; if (!months.includes(mon)) months.push(mon); continue; }
      if (bill === "unpaid" && !umonths.includes(mon)) umonths.push(mon);
      if (past) pastFree++;
      del.push(x);
    }
    return r.fulfill({ json: [{ n_delete: del.length, n_keep: keep, n_past_free: pastFree, keep_months: months.join(","), unpaid_months: umonths.join(","), ...span(del) }] });
  });
  // お知らせ（notices）：追加・変更・削除ができる簡単な入れ物（page.notices に残る）
  const nst = (page.notices = [{ id: 1, body: "年末年始は休業します", link_url: null, sort_order: 1, active: true, created_at: t("08:00") },
    { id: 2, body: "公式LINEができました", link_url: "https://line.me/R/ti/p/@193zuazn", sort_order: 2, active: true, created_at: t("08:01") }]);
  await page.route(/\/rest\/v1\/notices/, (r) => {
    const q = r.request(), m = q.method(), id = Number(/id=eq\.(\d+)/.exec(q.url())?.[1]);
    if (m === "GET") return r.fulfill({ json: [...nst].sort((x, y) => x.sort_order - y.sort_order || x.id - y.id) });
    if (m === "POST") { const b = q.postDataJSON(); nst.push({ id: Math.max(0, ...nst.map((x) => x.id)) + 1, created_at: t("09:00"), ...b }); return r.fulfill({ status: 201, json: [{ id: nst.at(-1).id }] }); }
    if (m === "PATCH") { Object.assign(nst.find((x) => x.id === id) ?? {}, q.postDataJSON()); return r.fulfill({ status: 204, body: "" }); }
    if (m === "DELETE") { const k = nst.findIndex((x) => x.id === id); if (k >= 0) nst.splice(k, 1); return r.fulfill({ status: 204, body: "" }); }
    return r.fulfill({ status: 204, body: "" });
  });
  await mockPhotos(page);   // 既定は写真なし
  await mockMail(page);     // 既定はメールの記録なし（知らせは出ない）（テストで必要なときは、あとから mockPhotos で上書きする）
  await page.goto(`${url}/admin`, { waitUntil: "networkidle" });
  await page.getByLabel("メールアドレス").fill("admin@example.com");
  await page.getByLabel("パスワード").fill("x");
  await page.getByRole("button", { name: "ログイン" }).click();
  await page.locator("[data-timeline]").waitFor();
  await page.waitForTimeout(300);
}

// ───────── 教室の写真（room_photos と Storage の偽物） ─────────
const JPEG_1PX = Buffer.from("/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=", "base64");
/** 写真の一覧と Storage を偽物にする。state.rows が一覧、state.uploads が Storage へ置かれたファイル名、state.removed が消されたファイル名 */
export async function mockPhotos(page, rows = [], { failList = false, failUpload = false } = {}) {
  const state = { rows: rows.map((r) => ({ ...r })), uploads: [], removed: [], inserted: [], bodies: [], nextId: 1000 };
  await page.route(/\/rest\/v1\/room_photos/, async (r) => {
    const m = r.request().method(), u = r.request().url();
    if (m === "GET") {
      if (failList) return r.fulfill({ status: 500, json: { code: "XX000", message: "boom" } });
      const kind = /kind=eq\.(\w+)/.exec(u)?.[1], room = /room_id=eq\.(\d+)/.exec(u)?.[1];
      return r.fulfill({ json: state.rows.filter((x) => (!kind || x.kind === kind) && (!room || String(x.room_id) === room)).sort((a, b) => a.sort_order - b.sort_order || a.id - b.id) });
    }
    const id = Number(/id=eq\.(\d+)/.exec(u)?.[1]);
    if (m === "POST") { const b = r.request().postDataJSON(); const row = { id: state.nextId++, ...b }; state.rows.push(row); state.inserted.push(b); return r.fulfill({ status: 201, body: "" }); }
    if (m === "PATCH") { Object.assign(state.rows.find((x) => x.id === id) ?? {}, r.request().postDataJSON()); return r.fulfill({ status: 204, body: "" }); }
    if (m === "DELETE") { state.rows = state.rows.filter((x) => x.id !== id); return r.fulfill({ status: 204, body: "" }); }
    return r.fallback();
  });
  await page.route(/\/storage\/v1\/object\/public\/room-photos\//, (r) => r.fulfill({ status: 200, contentType: "image/jpeg", body: JPEG_1PX }));
  await page.route(/\/storage\/v1\/object\/room-photos/, (r) => {
    const m = r.request().method();
    if (m === "POST") {
      if (failUpload) return r.fulfill({ status: 413, json: { statusCode: "413", error: "Payload too large", message: "The object exceeded the maximum allowed size" } });
      state.bodies.push(r.request().postDataBuffer());
      state.uploads.push(decodeURIComponent(new URL(r.request().url()).pathname.replace(/^.*\/object\/room-photos\//, "")));
      return r.fulfill({ json: { Key: "room-photos/x", Id: "x" } });
    }
    if (m === "DELETE") { const b = r.request().postDataJSON(); state.removed.push(...(b?.prefixes ?? [])); return r.fulfill({ json: [] }); }
    return r.fallback();
  });
  return state;
}

// ───────── メール通知（notify_settings・mail_outbox と関連の関数の偽物） ─────────
export const NOTIFY = { enabled: false, to_email: null, from_email: "十字堂 予約通知 <onboarding@resend.dev>", subject_prefix: "[テスト]", max_per_hour: 20, function_url: null, admin_url: "https://jujido-practice-room.vercel.app/admin",
  customer_mail_enabled: false, customer_mail_per_hour: 20, site_url: "https://jujido-practice-room.vercel.app" };
export const OB = (id, status, o = {}) => ({ id, created_at: `2026-11-27T0${id % 9}:10:00+09:00`, status, error: null, attempts: 0, subject: "[テスト] 予約が入りました",
  payload: { name: "山田 花子", date: "2026-11-28", start: "14:00", end: "15:00", room: "2階 練習室A" }, ...o });
/** 通知の設定と記録を偽物にする。state.patches＝設定の保存内容、state.rpc＝呼んだ関数 */
export async function mockMail(page, { settings = NOTIFY, rows = [], failSettings = false } = {}) {
  const state = { settings: { ...settings }, rows, patches: [], rpc: [] };
  await page.route(/\/rest\/v1\/notify_settings/, (r) => {
    if (failSettings) return r.fulfill({ status: 404, json: { code: "42P01", message: "relation does not exist" } });
    if (r.request().method() === "GET") return r.fulfill({ json: state.settings });
    state.patches.push(r.request().postDataJSON()); Object.assign(state.settings, r.request().postDataJSON()); return r.fulfill({ status: 204, body: "" });
  });
  await page.route(/\/rest\/v1\/mail_outbox/, (r) => {
    const u = r.request().url();
    const m = /status=in\.\(([^)]*)\)/.exec(decodeURIComponent(u));
    const want = m ? m[1].split(",") : null;
    return r.fulfill({ json: state.rows.filter((x) => !want || want.includes(x.status)) });
  });
  await page.route(/\/rest\/v1\/rpc\/mail_(send_test|outbox_sweep|outbox_retry)/, (r) => {
    state.rpc.push({ name: /rpc\/(\w+)/.exec(r.request().url())[1], body: r.request().postDataJSON() });
    return r.fulfill({ json: 99 });
  });
  return state;
}
