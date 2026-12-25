// Assistente de resumo do caderno (Gemini, plano gratuito).
// Segredo (Supabase → Edge Functions → Secrets): GEMINI_API_KEY  (opcional: GEMINI_MODEL)
import { createClient } from "npm:@supabase/supabase-js@2";

const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...CORS, "Content-Type": "application/json" } });

const BASE = `Você é um assistente de estudos em português do Brasil. Você recebe um trecho de anotações em HTML simples.
Responda SOMENTE com HTML (sem markdown, sem \`\`\`, sem <html>/<body>), usando apenas: p, h2, h3, ul, ol, li, b, i, u, mark, blockquote, table, tr, th, td, br, hr.
Marcadores como ⟦IMG1⟧ representam imagens: mantenha cada um exatamente igual, sozinho em um <p>, perto do texto ao qual se refere. Nunca invente fatos que não estejam no texto, exceto quando a tarefa pedir explicação ou exemplo.`;
const TASKS: Record<string, string> = {
  melhorar: "Melhore este resumo de estudo: mantenha TODAS as informações e o sentido, corrija o português, deixe mais claro e bem organizado com títulos (h2/h3), listas e parágrafos curtos, e destaque com <mark> apenas os poucos termos-chave mais importantes.",
  corrigir: "Corrija apenas ortografia, acentuação, gramática e pontuação. Mantenha as palavras, a estrutura e a formatação o mais iguais possível.",
  topicos: "Transforme em um resumo curto em tópicos, só com o essencial para revisar antes da prova. Comece com <h3>Resumo em tópicos</h3>.",
  perguntas: "Crie de 5 a 8 perguntas de revisão (estilo flashcard) cobrindo os pontos principais, com resposta curta. Formato: <h3>Perguntas de revisão</h3><ol><li><b>pergunta</b><br>resposta</li>...</ol>. Não repita o texto original.",
  explicar: "Explique este trecho de forma simples e didática, como um bom professor, com um exemplo prático curto. Comece com <h3>Explicação</h3>. Não repita o texto original.",
};
const MODELS = () => [Deno.env.get("GEMINI_MODEL") || "", "gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "gemini-2.5-flash-lite"].filter(Boolean);

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "método" }, 405);
  const auth = req.headers.get("Authorization") || "";
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  const { data: u } = await sb.auth.getUser(auth.replace(/^Bearer\s+/i, ""));
  if (!u?.user) return json({ error: "login" }, 401);
  const key = (Deno.env.get("GEMINI_API_KEY") || "").replace(/[^A-Za-z0-9_\-]/g, "");
  if (!key) return json({ error: "sem_chave" }, 412);
  let body: { task?: string; html?: string; title?: string; subject?: string };
  try { body = await req.json(); } catch { return json({ error: "corpo" }, 400); }
  const task = TASKS[body.task || ""];
  const html = String(body.html || "").slice(0, 40000);
  if (!task || !html.replace(/<[^>]+>/g, "").trim()) return json({ error: "vazio" }, 400);
  const ctx = [body.subject ? `Matéria: ${body.subject}` : "", body.title ? `Título da página: ${body.title}` : ""].filter(Boolean).join("\n");
  const payload = {
    systemInstruction: { parts: [{ text: BASE }] },
    contents: [{ role: "user", parts: [{ text: `${task}\n${ctx}\n\nTEXTO:\n${html}` }] }],
    generationConfig: { temperature: body.task === "corrigir" ? 0.1 : 0.4, maxOutputTokens: 8192 },
  };
  let last = "";
  for (const m of MODELS()) {
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent`, { method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": key }, body: JSON.stringify(payload) });
    const t = await r.text();
    if (r.ok) {
      try {
        const j = JSON.parse(t);
        let out = (j.candidates?.[0]?.content?.parts || []).filter((p: { thought?: boolean }) => !p.thought).map((p: { text?: string }) => p.text || "").join("");
        out = out.replace(/^\s*```(?:html)?\s*/i, "").replace(/\s*```\s*$/i, "").trim();
        if (out) return json({ html: out, model: m });
        last = "resposta vazia (" + (j.candidates?.[0]?.finishReason || "?") + ")";
      } catch { last = "resposta inválida"; }
      continue;
    }
    console.error("gemini", m, r.status, t.slice(0, 300));
    if (r.status === 400 && /API key|API_KEY/i.test(t)) return json({ error: "chave_invalida" }, 400);
    if (r.status === 403) return json({ error: "chave_invalida" }, 403);
    last = r.status === 429 ? "limite" : `erro ${r.status}`;
    if (![404, 429, 500, 503].includes(r.status)) break;
  }
  return json({ error: last === "limite" ? "limite" : "falha", detail: last }, last === "limite" ? 429 : 502);
});
