// 予約が入ったときのメール通知（Supabase の Edge Function）。ダッシュボードのエディタに、このファイルの中身をそのまま貼って使う。
//
// ・DB（pg_net）から POST される：{ id, to, from, subject, payload }。合言葉（x-webhook-secret）が合わないものは断る
// ・Resend の API でメールを1通送る。キーは Secrets（RESEND_API_KEY）だけに置き、コード・DB には置かない
// ・返事：成功は 200（{ ok: true }）。失敗は 4xx/5xx（DB 側が「失敗」として記録し、あとで再送する）
// ・Secrets：RESEND_API_KEY（Resend の API キー）、WEBHOOK_SECRET（DB の Vault の notify_webhook_secret と同じ文字列）
//
// 画面に出す文字（名前・連絡先など）は、お客さんが入力したもの。HTML に入れるときは必ず無害化（esc）する

type Payload = {
  date: string; weekday: string; start: string; end: string; room: string; people: number;
  name: string; school?: string | null; contact?: string | null; parking?: number | null; admin_url: string;
};
export type Body = { id: number; to: string; from: string; subject: string; payload: Payload };

export const esc = (s: unknown) =>
  String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

const dash = (v: unknown) => (v === null || v === undefined || String(v).trim() === "" ? "—" : String(v));

/** メールの本文（テキストと HTML）。連絡先は、管理者宛てのメールにだけ載せる */
export function render(p: Payload): { text: string; html: string } {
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
  const text = ["一般の予約画面から、予約が入りました。", "", ...rows.map(([k, v]) => `${k}：${v}`), "", `管理画面を開く：${p.admin_url}`].join("\n");
  const html = `<div style="font-family:sans-serif;font-size:15px;line-height:1.7;color:#1d2025">
<p style="margin:0 0 12px">一般の予約画面から、予約が入りました。</p>
<table style="border-collapse:collapse">${rows.map(([k, v]) =>
    `<tr><td style="padding:4px 16px 4px 0;color:#666;white-space:nowrap">${esc(k)}</td><td style="padding:4px 0;font-weight:600">${esc(v)}</td></tr>`).join("")}</table>
<p style="margin:16px 0 0"><a href="${esc(p.admin_url)}">管理画面を開く</a></p>
</div>`;
  return { text, html };
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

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
  if (!b || !Number.isInteger(b.id) || !okStr(b.to, 200) || !okStr(b.from, 200) || !okStr(b.subject, 300) || !b.payload || !okStr(b.payload.admin_url, 300)) {
    return json(400, { ok: false, error: "内容が足りません" });
  }
  const { text, html } = render(b.payload);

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
