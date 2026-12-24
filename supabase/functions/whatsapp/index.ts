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
  const raw = Deno.env.get("WA_TOKEN") || "";
  // limpa sujeira de copiar/colar (aspas, espaços, "Bearer ", caracteres invisíveis)
  const token = raw.replace(/^\s*Bearer\s+/i, "").replace(/[^A-Za-z0-9_\-.]/g, "");
  if (!token) return "WA_TOKEN não configurado";
  if (token.length !== raw.length) console.log(`WA_TOKEN limpo: ${raw.length} → ${token.length} caracteres`);
  const post = (dest: string) => fetch(`${GRAPH}/${pnid}/messages`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ messaging_product: "whatsapp", to: dest, type: "text", text: { body: text, preview_url: true } }),
  });
  let r = await post(to);
  if (r.ok) { console.log("resposta aceita pela Meta:", to); return ""; }
  let j: any = await r.json().catch(() => ({}));
  // celular do Brasil chega sem o 9 (55 + DDD + 8 dígitos): tenta de novo com o 9
  const br = /^55(\d{2})([6-9]\d{7})$/.exec(digits(to));
  if (br && (j?.error?.code === 131030 || j?.error?.code === 131026)) {
    r = await post(`55${br[1]}9${br[2]}`);
    if (r.ok) { console.log("resposta aceita pela Meta (com o 9):", to); return ""; }
    j = await r.json().catch(() => ({}));
  }
  console.error("send", r.status, JSON.stringify(j));
  return j?.error?.error_data?.details || j?.error?.message || ("erro " + r.status);
}

const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...CORS, "Content-Type": "application/json" } });

function textOf(m: any): string {
  if (m.type === "text") return m.text?.body || "";
  if (m.type === "button") return m.button?.text || "";
  if (m.type === "interactive") return m.interactive?.button_reply?.title || m.interactive?.list_reply?.title || "";
  const map: Record<string, string> = { audio: "[áudio]", image: "[imagem]", video: "[vídeo]", document: "[documento]", sticker: "[figurinha]", location: "[localização]", contacts: "[contato]" };
  return (map[m.type] || "[mensagem]") + (m[m.type]?.caption ? " " + m[m.type].caption : "");
}

async function position(owner: string, id: string) {
  const { data } = await db.from("fila").select("id,prio,created_at").eq("owner", owner).eq("status", "wait").gte("prio", 0);
  const arr = (data || []).sort((a: any, b: any) => b.prio - a.prio || a.created_at.localeCompare(b.created_at));
  return arr.findIndex((x: any) => x.id === id) + 1;
}

// horário comercial (fuso de Fortaleza, UTC-3)
function inHours(h: any): boolean {
  const cfg = h || { days: [1, 2, 3, 4, 5], start: "08:00", end: "18:00" };
  const d = new Date(Date.now() - 3 * 3600e3);
  const dow = d.getUTCDay(), min = d.getUTCHours() * 60 + d.getUTCMinutes();
  const toMin = (x: string) => { const [hh, mm] = String(x || "0:0").split(":").map(Number); return (hh || 0) * 60 + (mm || 0); };
  return (cfg.days || []).includes(dow) && min >= toMin(cfg.start) && min < toMin(cfg.end);
}

async function handle(pnid: string, m: any, contacts: any[]) {
  const { data: cfg } = await db.from("wa_cfg").select("owner,active").eq("phone_number_id", pnid).maybeSingle();
  if (!cfg || !cfg.active) { console.error("número sem bot configurado:", pnid); return; }
  const owner = cfg.owner, from = m.from, text = textOf(m).slice(0, 2000), at = Date.now();
  const hub = (Deno.env.get("HUB_URL") || "").trim().replace(/\/+$/, "");

  // cliente conhecido? (categoria, nome e se usa a fila, salvos no hub)
  const { data: cl } = await db.from("items").select("data").eq("user_id", owner).eq("col", "clients");
  const cli: any = (cl || []).map((r: any) => r.data).find((c: any) => c && !c.del && sameNum(c.phone, from)) || null;
  if (cli && cli.fila === false) return; // número ignorado: o bot não faz nada

  // conversa travada? o cliente já recebeu ficha: o bot fica em silêncio até você liberar no hub
  const { data: lock } = await db.from("wa_lock").select("ticket_id").eq("owner", owner).eq("wa_from", from).maybeSingle();
  if (lock) {
    if (lock.ticket_id) {
      const { data: it } = await db.from("items").select("data").eq("user_id", owner).eq("col", "fila").eq("id", lock.ticket_id).maybeSingle();
      if (it?.data) {
        const d: any = it.data;
        const upd = { ...d, msg: [d.msg, text].filter(Boolean).join("\n").slice(-2000), msgs: [...(d.msgs || []), { t: text, at }].slice(-50), lastMsg: at };
        await db.from("items").upsert({ user_id: owner, col: "fila", id: lock.ticket_id, data: upd, updated_at: new Date().toISOString() });
      }
    }
    return; // nenhuma resposta: evita gastar mensagens com spam
  }

  const { data: fc } = await db.from("fila_cfg").select("open,hours").eq("owner", owner).maybeSingle();
  const hours = fc?.hours || null, open = inHours(hours);
  if (!open && hours && hours.out === "ignore") return; // fora do horário e configurado para ignorar

  const prof = contacts?.find((c: any) => c.wa_id === from)?.profile?.name || "";
  const tier = cli?.tier || "novo";
  const prio = tier === "ouro" ? -1 : 0; // ordem de chegada; Ouro fica fora da fila (atendimento manual)
  const silent = tier === "ouro" || !open; // Ouro e fora do horário: ficha criada sem mensagem

  // senha única
  const { data: used } = await db.from("fila").select("code").eq("owner", owner);
  const usedSet = new Set((used || []).map((x: any) => x.code));
  let code = "";
  for (let i = 0; i < 200 && (!code || usedSet.has(code)); i++) code = rnd(L, 3) + "-" + rnd(D, 2);
  const id = crypto.randomUUID(), sid = rnd(S7, 7), now = Date.now();

  const { error } = await db.from("fila").insert({ id, owner, sid, code, prio, status: "wait", created_at: new Date(now).toISOString(), wa_from: from });
  if (error) { console.error(error); return; }
  await db.from("wa_lock").upsert({ owner, wa_from: from, ticket_id: id, locked_at: new Date(now).toISOString() });
  const ticket = { id, sid, code, n: now, day: dayKey(), name: cli?.name || prof, phone: from, tier, urg: false, msg: text, msgs: [{ t: text, at }], lastMsg: at, st: "wait", created: now, wa: 1, silent: tier === "ouro" ? 1 : 0, offHours: open ? 0 : 1, waNotified: now };
  await db.from("items").upsert({ user_id: owner, col: "fila", id, data: ticket, updated_at: new Date(now).toISOString() });

  if (silent) return;
  const p = await position(owner, id);
  const h = new Date(Date.now() - 3 * 3600e3).getUTCHours();
  const saud = h < 12 ? "Bom dia" : h < 18 ? "Boa tarde" : "Boa noite";
  const first = String(cli?.name || prof || "").trim().split(/\s+/)[0];
  const pos = p <= 1 ? "você é o *próximo* a ser atendido" : `você é o *${p}º* da fila`;
  const link = hub ? `\n\nAcompanhe sua posição em tempo real:\n${hub}/fila.html?t=${id}` : "";
  const msg = `${saud}${first ? ", " + first : ""}! Tudo bem? 😊\n\nPara atender a todos com agilidade, organizo os atendimentos por ordem de chegada.\nSua senha é *${code}* e ${pos}.${link}\n\nEm instantes falo com você!`;
  const err = await send(pnid, from, msg);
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
  if (j && j.notify) return json({ ok: true, skipped: "o bot só envia a mensagem da ficha" });
  if (!(await validSig(req, body))) return new Response("bad signature", { status: 401 });
  const jobs: Promise<void>[] = [];
  for (const e of j.entry || []) for (const ch of e.changes || []) {
    if (ch.field !== "messages") continue; // ignora ecos do app (coexistência), status etc.
    const v = ch.value || {}, pnid = v.metadata?.phone_number_id;
    for (const st of v.statuses || []) { // confirmação de entrega da resposta do bot
      if (st.status === "failed") console.error("entrega falhou:", st.recipient_id, JSON.stringify(st.errors || []));
      else console.log("entrega:", st.status, st.recipient_id);
    }
    for (const m of v.messages || []) if (pnid && m.from) jobs.push(handle(pnid, m, v.contacts || []).catch((x) => console.error(x)));
  }
  await Promise.all(jobs);
  return new Response("ok");
});
