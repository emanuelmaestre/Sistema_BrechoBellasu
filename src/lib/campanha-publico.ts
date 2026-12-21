import { createServerClient } from "./supabase"
import { codigoConvite } from "./grupo-whatsapp"

export type PublicoCampanha = { modo: "todas" } | { modo: "fora_grupo"; grupo: string }

export function normalizarPublico(modo: unknown, grupo: unknown): PublicoCampanha | null {
  if (modo === "todas") return { modo }
  if (modo !== "fora_grupo" || typeof grupo !== "string") return null
  const codigo = codigoConvite(grupo) ?? (/^[A-Za-z0-9]+$/.test(grupo) ? grupo : null)
  return codigo ? { modo, grupo: codigo } : null
}

const chave = (id: number) => `campanha_publico:${id}`

export async function lerPublico(id: number) {
  const { data, error } = await createServerClient().from("configuracoes").select("valor").eq("chave", chave(id)).maybeSingle()
  const valor = data?.valor as Partial<{ modo: string; grupo: string }> | undefined
  return { publico: valor ? normalizarPublico(valor.modo, valor.grupo) : null, error }
}

export async function salvarPublico(id: number, publico: PublicoCampanha | null) {
  const sb = createServerClient()
  return publico
    ? sb.from("configuracoes").upsert({ chave: chave(id), valor: publico }, { onConflict: "chave" })
    : sb.from("configuracoes").delete().eq("chave", chave(id))
}
