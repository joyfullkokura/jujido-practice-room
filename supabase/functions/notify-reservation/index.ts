// 予約のメール通知（Supabase の Edge Function）。ダッシュボードのエディタに、このファイルの中身をそのまま貼って使う。
//
// ・DB（pg_net）から POST される：{ id, kind, to, from, subject, payload, secret }。合言葉（x-webhook-secret）が合わないものは断る
//     kind = admin_new（お店向け：予約が入った）／admin_cancel（お店向け：お客さんが取り消した）／customer_confirm（お客さん向け：確認メール＋取り消しリンク）
//     kind がない古い呼び出しは、admin_new として扱う
// ・Resend の API でメールを1通送る。キーは Secrets（RESEND_API_KEY）だけに置き、コード・DB には置かない
// ・宛先は1つのアドレスだけ（複数・改行・コンマ・「<>」を含むものは断る）。件名にも改行を入れさせない
// ・返事：成功は 200（{ ok: true }）。失敗は 4xx/5xx（DB 側が「失敗」として記録し、あとで再送する）
// ・Secrets：RESEND_API_KEY（Resend の API キー）、WEBHOOK_SECRET（DB の Vault の notify_webhook_secret と同じ文字列）
//
// 画面・メールに出す文字（名前・連絡先など）は、お客さんが入力したもの。HTML に入れるときは必ず無害化（esc）する

type Payload = {
  date: string; weekday: string; start: string; end: string; room: string; people: number;
  name: string; school?: string | null; contact?: string | null; parking?: number | null; admin_url?: string; customer?: boolean; cancelled?: boolean;
};
export type Kind = "admin_new" | "admin_cancel" | "customer_confirm";
export type Body = { id: number; kind?: Kind; to: string; from: string; subject: string; payload: Payload; secret?: { cancel_url?: string; deadline?: string } | null };

export const esc = (s: unknown) =>
  String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

const dash = (v: unknown) => (v === null || v === undefined || String(v).trim() === "" ? "—" : String(v));

const wrap = (inner: string) => `<div style="font-family:sans-serif;font-size:15px;line-height:1.7;color:#1d2025">${inner}</div>`;
const table = (rows: [string, string][]) =>
  `<table style="border-collapse:collapse">${rows.map(([k, v]) =>
    `<tr><td style="padding:4px 16px 4px 0;color:#666;white-space:nowrap">${esc(k)}</td><td style="padding:4px 0;font-weight:600">${esc(v)}</td></tr>`).join("")}</table>`;

/** メールの本文（テキストと HTML）。お店向けには連絡先も載せる。お客さん向けには、連絡先・管理画面のリンクは載せない */
export function render(p: Payload, kind: Kind = "admin_new", secret?: Body["secret"]): { text: string; html: string } {
  if (kind === "customer_confirm") {
    const rows: [string, string][] = [
      ["日付", `${p.date}（${p.weekday}）`], ["時間", `${p.start}〜${p.end}`], ["部屋", dash(p.room)], ["人数", `${p.people}人`], ["お名前", dash(p.name)],
    ];
    const url = secret?.cancel_url, dl = secret?.deadline;
    const text = ["ご予約を受け付けました。", "", ...rows.map(([k, v]) => `${k}：${v}`), "",
      ...(url ? ["ご予約の確認・取り消しは、こちらから：", url, ...(dl ? [`取り消せる期限：${dl} まで`] : []), "※このリンクを知っている人は、予約を取り消せます。人に見せないでください。"]
        : ["予約を取り消すときは、お店にご連絡ください。"]), "", "十字堂楽器店"].join("\n");
    const html = wrap(`<p style="margin:0 0 12px">ご予約を受け付けました。</p>${table(rows)}`
      + (url ? `<p style="margin:16px 0 0">ご予約の確認・取り消しは、こちらから：<br><a href="${esc(url)}">${esc(url)}</a></p>${dl ? `<p style="margin:4px 0 0">取り消せる期限：${esc(dl)} まで</p>` : ""}`
        + `<p style="margin:12px 0 0;color:#a00">※このリンクを知っている人は、予約を取り消せます。人に見せないでください。</p>`
        : `<p style="margin:16px 0 0">予約を取り消すときは、お店にご連絡ください。</p>`)
      + `<p style="margin:16px 0 0;color:#666">十字堂楽器店</p>`);
    return { text, html };
  }
  const rows: [string, string][] = [
    ["日付", `${p.date}（${p.weekday}）`],
    ["時間", `${p.start}〜${p.end}`],
    ["部屋", dash(p.room)],
    ["人数", `${p.people}人`],
    ["名前", dash(p.name)],
    ["学校名", dash(p.school)],
    ["連絡先", dash(p.contact)],
    ["駐車場", p.parking ? `${p.parking}台` : "—"],
  ];
  const lead = kind === "admin_cancel" ? "お客さんが、予約を取り消しました。" : "一般の予約画面から、予約が入りました。";
  const text = [lead, "", ...rows.map(([k, v]) => `${k}：${v}`), "", `管理画面を開く：${p.admin_url ?? ""}`].join("\n");
  const html = wrap(`<p style="margin:0 0 12px">${esc(lead)}</p>${table(rows)}<p style="margin:16px 0 0"><a href="${esc(p.admin_url ?? "")}">管理画面を開く</a></p>`);
  return { text, html };
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const KINDS = new Set(["admin_new", "admin_cancel", "customer_confirm"]);
/** 宛先は、1つのメールアドレスだけ（複数・改行・コンマ・セミコロン・「<>」・空白を含むものは断る） */
export const okAddress = (v: unknown) => typeof v === "string" && v.length <= 200 && /^[^\s@,;<>"'()\\]+@[^\s@,;<>"'()\\]+\.[^\s@,;<>"'()\\]+$/.test(v);

/** 本体（テストしやすいよう、環境変数と fetch を引数にしている） */
export async function handle(req: Request, env: Record<string, string | undefined>, fetchFn: typeof fetch): Promise<Response> {
  if (req.method !== "POST") return json(405, { ok: false, error: "POST だけです" });
  const secret = env.WEBHOOK_SECRET;
  if (!secret || req.headers.get("x-webhook-secret") !== secret) return json(401, { ok: false, error: "合言葉が違います" });
  const key = env.RESEND_API_KEY;
  if (!key) return json(500, { ok: false, error: "RESEND_API_KEY が設定されていません" });

  let b: Body;
  try { b = await req.json(); } catch { return json(400, { ok: false, error: "本文を読めません" }); }
  const okStr = (v: unknown, max: number) => typeof v === "string" && v.length > 0 && v.length <= max;
  const kind = (b?.kind ?? "admin_new") as Kind;
  if (!b || !Number.isInteger(b.id) || !KINDS.has(kind) || !okAddress(b.to) || !okStr(b.from, 200) || !okStr(b.subject, 300) || /[\r\n]/.test(b.subject) || /[\r\n]/.test(b.from) || !b.payload) {
    return json(400, { ok: false, error: "内容が足りません、または宛先・件名が正しくありません" });
  }
  if (kind !== "customer_confirm" && !okStr(b.payload.admin_url, 300)) return json(400, { ok: false, error: "内容が足りません" });
  // お客さん向け：取り消しリンクは、https の /cancel# だけ（ほかの URL は載せない）
  if (kind === "customer_confirm" && b.secret?.cancel_url && !/^https:\/\/[^\s/]+\/cancel#[A-Za-z0-9_-]{20,200}$/.test(b.secret.cancel_url)) {
    return json(400, { ok: false, error: "取り消しリンクが正しくありません" });
  }
  const { text, html } = render(b.payload, kind, b.secret);

  let res: Response;
  try {
    res = await fetchFn("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", "Idempotency-Key": `outbox-${b.id}` },
      body: JSON.stringify({ from: b.from, to: [b.to], subject: b.subject, text, html }),
    });
  } catch {
    return json(502, { ok: false, error: "Resend に接続できませんでした" });
  }
  if (!res.ok) {
    let msg = "";
    try { msg = String((await res.json())?.message ?? ""); } catch { /* 本文なし */ }
    msg = msg.split(key).join("***");   // 万一 Resend の説明にキーが混ざっていても、返さない
    return json(502, { ok: false, error: `Resend が断りました（${res.status}）${msg ? "：" + msg.slice(0, 120) : ""}` });
  }
  return json(200, { ok: true });
}

// Supabase の Edge Function として動かすとき（Node のテストでは Deno がないので動かない）
declare const Deno: { serve: (h: (r: Request) => Response | Promise<Response>) => void; env: { toObject: () => Record<string, string> } } | undefined;
if (typeof Deno !== "undefined") Deno.serve((req) => handle(req, Deno.env.toObject(), fetch));
