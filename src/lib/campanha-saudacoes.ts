// Saudações próprias de uma campanha (ganchos de prévia).
// Se a campanha tiver uma lista em configuracoes ("campanha_saudacoes:<id>"),
// a primeira linha da mensagem vem dela, no lugar da saudação genérica.
// A ordem é embaralhada por campanha e percorrida em rodízio: nenhuma frase
// se repete antes de todas terem sido usadas.
import { createServerClient } from "./supabase"

const chave = (id: number) => `campanha_saudacoes:${id}`

export async function lerSaudacoes(campanhaId: number): Promise<string[] | null> {
  const { data } = await createServerClient().from("configuracoes").select("valor").eq("chave", chave(campanhaId)).maybeSingle()
  const v = data?.valor
  return Array.isArray(v) && v.length > 0 ? (v as string[]) : null
}

export async function salvarSaudacoes(campanhaId: number, lista: string[]) {
  await createServerClient().from("configuracoes").upsert({ chave: chave(campanhaId), valor: lista }, { onConflict: "chave" })
}

/** Ordem embaralhada fixa para a campanha (mesma semente = mesma ordem). */
function ordem(n: number, semente: number): number[] {
  const idx = Array.from({ length: n }, (_, i) => i)
  let s = (semente * 2654435761) >>> 0
  for (let i = n - 1; i > 0; i--) {
    s = (s * 1664525 + 1013904223) >>> 0
    const j = s % (i + 1)
    ;[idx[i], idx[j]] = [idx[j], idx[i]]
  }
  return idx
}

/** Frase da posição `posicao` do rodízio, com o primeiro nome aplicado. */
export function escolherSaudacao(lista: string[], campanhaId: number, posicao: number, nome: string | null): string {
  const volta = Math.floor(posicao / lista.length)
  const o = ordem(lista.length, campanhaId * 31 + volta)
  const frase = lista[o[posicao % lista.length]]
  const primeiro = nome?.trim().split(/\s+/)[0]
  const valido = primeiro && primeiro.length > 1 && !/^\d+$/.test(primeiro)
  const n = valido ? primeiro.charAt(0).toUpperCase() + primeiro.slice(1).toLowerCase() : null
  return n ? frase.replaceAll("{nome}", n) : frase.replaceAll("{nome}", "Oi")
}

/** Mensagem completa: gancho + texto da campanha. */
export async function montarComSaudacao(campanhaId: number, nome: string | null, texto: string): Promise<string | null> {
  const lista = await lerSaudacoes(campanhaId)
  if (!lista) return null
  const { count } = await createServerClient().from("campanha_envios").select("cliente_id", { count: "exact", head: true }).eq("campanha_id", campanhaId)
  const posicao = Math.max(0, (count ?? 1) - 1)
  return `${escolherSaudacao(lista, campanhaId, posicao, nome)}\n\n${texto}`
}
