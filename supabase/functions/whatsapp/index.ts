// Bot oficial da fila (WhatsApp Cloud API) – recebe mensagens, gera senha e responde.
// Segredos (Supabase → Edge Functions → Secrets): WA_TOKEN, WA_VERIFY_TOKEN, WA_APP_SECRET, HUB_URL
import { createClient } from "npm:@supabase/supabase-js@2";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const GRAPH = "https://graph.facebook.com/v21.0";
const L = "ABCDEFGHJKMNPQRSTUVWXYZ", D = "23456789", S7 = "abcdefghjkmnpqrstuvwxyz23456789";
const rnd = (a: string, n: number) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (x) => a[x % a.length]).join("");
const digits = (s: string) => String(s || "").replace(/\D/g, "");
const sameNum = (a: string, b: string) => { a = digits(a); b = digits(b); if (!a || !b) return false; const n = Math.min(a.length, b.length, 8); return a.slice(-n) === b.slice(-n); };
const dayKey = () => new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10);

async function validSig(req: Request, body: string) {
  const secret = (Deno.env.get("WA_APP_SECRET") || "").trim();
  if (!secret) { console.error("WA_APP_SECRET não configurado"); return false; }
  const sig = req.headers.get("x-hub-signature-256") || "";
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body)));
  const hex = "sha256=" + Array.from(mac, (b) => b.toString(16).padStart(2, "0")).join("");
  if (hex.length !== sig.length) { console.error("assinatura inválida: confira WA_APP_SECRET (tamanho do segredo:", secret.length, ")"); return false; }
  let diff = 0; for (let i = 0; i < hex.length; i++) diff |= hex.charCodeAt(i) ^ sig.charCodeAt(i);
  if (diff !== 0) console.error("assinatura não confere: WA_APP_SECRET diferente da Chave secreta do app (tamanho:", secret.length, ")");
  return diff === 0;
}

async function send(pnid: string, to: string, text: string): Promise<string> {
  const token = Deno.env.get("WA_TOKEN");
  if (!token) return "WA_TOKEN não configurado";
  const r = await fetch(`${GRAPH}/${pnid}/messages`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token.trim()}`, "Content-Type": "application/json" },
    body: JSON.stringify({ messaging_product: "whatsapp", to, type: "text", text: { body: text, preview_url: true } }),
  });
  if (r.ok) return "";
  const j = await r.json().catch(() => ({}));
  console.error("send", r.status, JSON.stringify(j));
  return j?.error?.error_data?.details || j?.error?.message || ("erro " + r.status);
}

const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...CORS, "Content-Type": "application/json" } });

// Aviso enviado pelo hub (ex.: "É a sua vez"), só para o dono da senha
async function notify(req: Request, j: any) {
  const jwt = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  const { data: u } = await db.auth.getUser(jwt);
  const uidv = u?.user?.id;
  if (!uidv) return json({ error: "não autenticado" }, 401);
  const { data: t } = await db.from("fila").select("id,code,wa_from,owner").eq("id", j.id).eq("owner", uidv).maybeSingle();
  if (!t || !t.wa_from) return json({ error: "senha sem WhatsApp" }, 404);
  const { data: itn } = await db.from("items").select("data").eq("user_id", uidv).eq("col", "fila").eq("id", t.id).maybeSingle();
  const dd: any = itn?.data || {};
  if (dd.silent || dd.tier === "ouro") return json({ ok: true, skipped: "cliente Ouro: o bot não manda mensagem" });
  const { data: cfg } = await db.from("wa_cfg").select("phone_number_id").eq("owner", uidv).eq("active", true).limit(1).maybeSingle();
  if (!cfg) return json({ error: "bot não configurado" }, 400);
  const custom = typeof j.text === "string" && j.text.trim() ? j.text.trim().slice(0, 1000) : "";
  const text = custom || (j.kind === "serve" ? `É a sua vez! 🙋 Estou com o seu atendimento agora (senha *${t.code}*).` : j.kind === "next" ? `Você é o próximo da fila (senha *${t.code}*). Já já falo com você!` : `Atendimento concluído ✅ Obrigado! Se precisar de algo novo, é só chamar.`);
  const err = await send(cfg.phone_number_id, t.wa_from, text);
  return err ? json({ error: err }, 502) : json({ ok: true });
}

function textOf(m: any): string {
  if (m.type === "text") return m.text?.body || "";
  if (m.type === "button") return m.button?.text || "";
  if (m.type === "interactive") return m.interactive?.button_reply?.title || m.interactive?.list_reply?.title || "";
  const map: Record<string, string> = { audio: "[áudio]", image: "[imagem]", video: "[vídeo]", document: "[documento]", sticker: "[figurinha]", location: "[localização]", contacts: "[contato]" };
  return (map[m.type] || "[mensagem]") + (m[m.type]?.caption ? " " + m[m.type].caption : "");
}

async function position(owner: string, id: string) {
  const { data } = await db.from("fila").select("id,prio,created_at").eq("owner", owner).eq("status", "wait");
  const arr = (data || []).sort((a: any, b: any) => b.prio - a.prio || a.created_at.localeCompare(b.created_at));
  return arr.findIndex((x: any) => x.id === id) + 1;
}

async function handle(pnid: string, m: any, contacts: any[]) {
  const { data: cfg } = await db.from("wa_cfg").select("owner,active").eq("phone_number_id", pnid).maybeSingle();
  if (!cfg || !cfg.active) { console.error("número sem bot configurado:", pnid); return; }
  const owner = cfg.owner, from = m.from, text = textOf(m).slice(0, 2000), at = Date.now();
  const hub = (Deno.env.get("HUB_URL") || "").trim().replace(/\/+$/, "");

  // cliente conhecido? (categoria, nome e se usa a fila, salvos no hub)
  const { data: cl } = await db.from("items").select("data").eq("user_id", owner).eq("col", "clients");
  const cli: any = (cl || []).map((r: any) => r.data).find((c: any) => c && !c.del && sameNum(c.phone, from)) || null;
  if (cli && cli.fila === false) return; // fila desativada para este cliente: o bot não responde

  // já tem senha aberta? então só informa a posição (no máximo 1 vez a cada 10 min)
  const { data: open } = await db.from("fila").select("id,code,status,sid").eq("owner", owner).eq("wa_from", from).in("status", ["wait", "serving"]).limit(1);
  if (open && open.length) {
    const t = open[0];
    const { data: it } = await db.from("items").select("data").eq("user_id", owner).eq("col", "fila").eq("id", t.id).maybeSingle();
    const d: any = it?.data || {};
    const now = Date.now();
    const upd: any = { ...d, msg: [d.msg, text].filter(Boolean).join("\n").slice(-2000), msgs: [...(d.msgs || []), { t: text, at }].slice(-50), lastMsg: at };
    let reply = "";
    if (!d.silent && d.tier !== "ouro" && t.status === "wait" && (!d.waNotified || now - d.waNotified > 600000)) {
      const p = await position(owner, t.id);
      reply = `Sua senha *${t.code}* continua na fila: você é o ${p}º. Já te respondo.`;
      upd.waNotified = now;
    }
    await db.from("items").upsert({ user_id: owner, col: "fila", id: t.id, data: upd, updated_at: new Date().toISOString() });
    if (reply) await send(pnid, from, reply);
    return;
  }

  const prof = contacts?.find((c: any) => c.wa_id === from)?.profile?.name || "";
  const tier = cli?.tier || "novo";
  const prio = tier === "ouro" ? 1 : 0;
  const silent = tier === "ouro"; // cliente Ouro: entra na frente e não recebe nenhuma mensagem do bot

  // senha única
  const { data: used } = await db.from("fila").select("code").eq("owner", owner);
  const usedSet = new Set((used || []).map((x: any) => x.code));
  let code = "";
  for (let i = 0; i < 200 && (!code || usedSet.has(code)); i++) code = rnd(L, 3) + "-" + rnd(D, 2);
  const id = crypto.randomUUID(), sid = rnd(S7, 7), now = Date.now();

  const { error } = await db.from("fila").insert({ id, owner, sid, code, prio, status: "wait", created_at: new Date(now).toISOString(), wa_from: from });
  if (error) { console.error(error); return; }
  const ticket = { id, sid, code, n: now, day: dayKey(), name: cli?.name || prof, phone: from, tier, urg: false, msg: text, msgs: [{ t: text, at }], lastMsg: at, st: "wait", created: now, wa: 1, silent: silent ? 1 : 0, waNotified: now };
  await db.from("items").upsert({ user_id: owner, col: "fila", id, data: ticket, updated_at: new Date(now).toISOString() });

  if (silent) return;
  const p = await position(owner, id);
  const { data: c } = await db.from("fila_cfg").select("open").eq("owner", owner).maybeSingle();
  const link = hub ? `\nAcompanhe: ${hub}/fila.html?t=${id}` : "";
  const pos = p <= 1 ? "Você é o primeiro da fila" : `Você é o ${p}º da fila`;
  const pause = c && c.open === false ? "\nNo momento o atendimento está pausado, mas sua posição está garantida." : "";
  const err = await send(pnid, from, `Recebido ✅ Sua senha é *${code}*. ${pos}, já te respondo.${pause}${link}`);
  if (err) console.error("resposta não enviada:", err);
}

Deno.serve(async (req) => {
  const url = new URL(req.url);
  if (req.method === "GET") {
    const ok = url.searchParams.get("hub.mode") === "subscribe" && url.searchParams.get("hub.verify_token") === (Deno.env.get("WA_VERIFY_TOKEN") || "").trim();
    return ok ? new Response(url.searchParams.get("hub.challenge") || "", { status: 200 }) : new Response("forbidden", { status: 403 });
  }
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return new Response("ok");
  const body = await req.text();
  let j: any = {};
  try { j = JSON.parse(body); } catch { return new Response("ok"); }
  if (j && j.notify) return notify(req, j);
  if (!(await validSig(req, body))) return new Response("bad signature", { status: 401 });
  const jobs: Promise<void>[] = [];
  for (const e of j.entry || []) for (const ch of e.changes || []) {
    if (ch.field !== "messages") continue; // ignora ecos do app (coexistência), status etc.
    const v = ch.value || {}, pnid = v.metadata?.phone_number_id;
    for (const m of v.messages || []) if (pnid && m.from) jobs.push(handle(pnid, m, v.contacts || []).catch((x) => console.error(x)));
  }
  await Promise.all(jobs);
  return new Response("ok");
});
