// ══════════════════════════════════════════════════════════════════
// Botão de link opcional de uma campanha (ex.: "Entrar no grupo").
// Guardado em configuracoes com a chave "campanha_botao:<id>", para não
// exigir coluna nova na tabela campanhas.
// O WhatsApp por QR code não aceita botão junto com imagem ou vídeo, então
// o botão só vale para campanha só de texto.
// ══════════════════════════════════════════════════════════════════
import { createServerClient } from "./supabase"

export interface BotaoCampanha { url: string; texto: string }

export const BOTAO_TEXTO_MAX = 20
const chave = (id: number) => `campanha_botao:${id}`

/** Valida e normaliza. null = sem botão; "invalido" = dados ruins. */
export function normalizarBotao(urlBruta: unknown, textoBruto: unknown): BotaoCampanha | null | "invalido" {
  const url = typeof urlBruta === "string" ? urlBruta.trim() : ""
  const texto = typeof textoBruto === "string" ? textoBruto.trim() : ""
  if (!url && !texto) return null
  if (!url || !texto) return "invalido"
  if ([...texto].length > BOTAO_TEXTO_MAX) return "invalido"
  try {
    const u = new URL(url)
    if (u.protocol !== "https:" && u.protocol !== "http:") return "invalido"
  } catch { return "invalido" }
  return { url, texto }
}

export async function lerBotao(id: number): Promise<BotaoCampanha | null> {
  const { data } = await createServerClient().from("configuracoes").select("valor").eq("chave", chave(id)).maybeSingle()
  const v = data?.valor as Partial<BotaoCampanha> | undefined
  return v?.url && v?.texto ? { url: v.url, texto: v.texto } : null
}

export async function lerBotoes(): Promise<Record<number, BotaoCampanha>> {
  const { data } = await createServerClient().from("configuracoes").select("chave, valor").like("chave", "campanha_botao:%")
  const out: Record<number, BotaoCampanha> = {}
  for (const r of data ?? []) {
    const id = Number(String(r.chave).split(":")[1])
    const v = r.valor as Partial<BotaoCampanha>
    if (id && v?.url && v?.texto) out[id] = { url: v.url, texto: v.texto }
  }
  return out
}

export async function salvarBotao(id: number, botao: BotaoCampanha | null): Promise<void> {
  const sb = createServerClient()
  if (!botao) { await sb.from("configuracoes").delete().eq("chave", chave(id)); return }
  await sb.from("configuracoes").upsert({ chave: chave(id), valor: botao }, { onConflict: "chave" })
}
