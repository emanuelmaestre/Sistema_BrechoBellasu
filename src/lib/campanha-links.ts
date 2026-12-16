// Links salvos para o botão das campanhas (o "+" do campo de link).
// Guardados em configuracoes, chave "campanha_links_salvos".
import { createServerClient } from "./supabase"
import { codigoConvite } from "./grupo-whatsapp"

export interface LinkSalvo { url: string; rotulo: string; texto_botao: string }
const CHAVE = "campanha_links_salvos"

export async function lerLinksSalvos(): Promise<LinkSalvo[]> {
  const { data } = await createServerClient().from("configuracoes").select("valor").eq("chave", CHAVE).maybeSingle()
  return Array.isArray(data?.valor) ? (data!.valor as LinkSalvo[]) : []
}

async function gravar(lista: LinkSalvo[]) {
  await createServerClient().from("configuracoes").upsert({ chave: CHAVE, valor: lista }, { onConflict: "chave" })
}

/** Valida e normaliza; devolve mensagem de erro ou o link pronto. */
export function validarLink(url: unknown, rotulo: unknown, textoBotao: unknown): string | LinkSalvo {
  const u = typeof url === "string" ? url.trim() : ""
  if (!/^https?:\/\/\S+$/i.test(u) || u.length > 500) return "Link inválido. Use um link completo, começando com https://"
  const r = (typeof rotulo === "string" ? rotulo.trim() : "") || (codigoConvite(u) ? "Grupo do WhatsApp" : u)
  if ([...r].length > 60) return "O nome do link pode ter no máximo 60 caracteres."
  const t = (typeof textoBotao === "string" ? textoBotao.trim() : "") || (codigoConvite(u) ? "👉 Entrar no grupo" : "🔗 Abrir link")
  if ([...t].length > 20) return "O texto do botão pode ter no máximo 20 caracteres."
  return { url: u, rotulo: r, texto_botao: t }
}

export async function adicionarLink(link: LinkSalvo) {
  const lista = (await lerLinksSalvos()).filter(l => l.url !== link.url)
  lista.push(link)
  await gravar(lista)
}

export async function removerLink(url: string) {
  await gravar((await lerLinksSalvos()).filter(l => l.url !== url))
}
