// ══════════════════════════════════════════════════════════════════
// Grupo do WhatsApp nas campanhas: quem já está no grupo não recebe o
// convite de novo, e quem entrou e saiu também não (saiu = não quer).
//
// O Omni devolve os participantes do grupo a partir do link de convite
// (GET /group-invitation-metadata). A cada leitura guardamos o estado de
// cada número em configuracoes ("grupo_whatsapp:<código do convite>"):
//   no_grupo → está no grupo agora
//   saiu     → já esteve e não está mais (fica marcado para sempre)
// "Saiu" só é detectado se a pessoa apareceu em alguma leitura anterior;
// por isso a leitura roda no início de cada disparo e num cron diário.
// ══════════════════════════════════════════════════════════════════
import { createServerClient } from "./supabase"
import { authHeaders, zapiBase } from "./zapi"

type Status = "no_grupo" | "saiu"
interface Membro { status: Status; desde: string }
interface EstadoGrupo {
  grupoId: string; nome: string; atualizado_em: string
  /** false = a loja não está no grupo e o WhatsApp só mostrou parte dos participantes */
  lista_completa: boolean
  total_participantes: number
  membros: Record<string, Membro>
}

const RE_CONVITE = /chat\.whatsapp\.com\/([A-Za-z0-9]+)/i

/** Código do convite (ex.: HjHSMFz6Qp2J4BICmE4Qf3) ou null se não é link de grupo. */
export function codigoConvite(url: string | null | undefined): string | null {
  return url?.match(RE_CONVITE)?.[1] ?? null
}

/**
 * Chave do telefone que ignora DDI e o 9º dígito: DDD + 8 últimos dígitos.
 * "5516991533020", "16991533020" e "1691533020" viram "1691533020".
 */
export function chaveTelefone(tel: string | null | undefined): string | null {
  let d = (tel ?? "").replace(/\D/g, "")
  if (d.length >= 12 && d.startsWith("55")) d = d.slice(2)
  if (d.length < 10) return null
  return d.slice(0, 2) + d.slice(-8)
}

const chaveConfig = (codigo: string) => `grupo_whatsapp:${codigo}`

async function lerEstado(codigo: string): Promise<EstadoGrupo | null> {
  const { data } = await createServerClient().from("configuracoes").select("valor").eq("chave", chaveConfig(codigo)).maybeSingle()
  return (data?.valor as EstadoGrupo | undefined) ?? null
}

/**
 * Lê os participantes atuais e atualiza quem está e quem saiu.
 * Devolve o estado salvo, ou null se não foi possível ler o grupo
 * (nesse caso o estado anterior continua valendo).
 */
export async function sincronizarGrupo(urlConvite: string, aceitarEstadoAnterior = true): Promise<EstadoGrupo | null> {
  const codigo = codigoConvite(urlConvite)
  if (!codigo) return null
  type Participante = { phone?: string }
  let json: { phone?: string; name?: string; participantsCount?: number; participants?: Participante[] }
  try {
    const url = `${zapiBase()}/group-invitation-metadata?url=${encodeURIComponent(`https://chat.whatsapp.com/${codigo}`)}`
    const res = await fetch(url, { headers: authHeaders(), signal: AbortSignal.timeout(20000) })
    if (!res.ok) return aceitarEstadoAnterior ? lerEstado(codigo) : null
    json = await res.json()
  } catch {
    return aceitarEstadoAnterior ? lerEstado(codigo) : null
  }
  if (!Array.isArray(json.participants)) return aceitarEstadoAnterior ? lerEstado(codigo) : null

  // Pelo convite o WhatsApp só mostra parte dos participantes. Se o número
  // da loja estiver no grupo, /group-metadata devolve a lista inteira.
  let participantes: Participante[] = json.participants
  let completa = typeof json.participantsCount === "number" && participantes.length >= json.participantsCount
  if (!completa && json.phone) {
    try {
      const res = await fetch(`${zapiBase()}/group-metadata/${json.phone}`, { headers: authHeaders(), signal: AbortSignal.timeout(20000) })
      const meta = await res.json() as { participants?: Participante[] }
      if (res.ok && Array.isArray(meta.participants) && meta.participants.length > 0) {
        participantes = meta.participants
        completa = true
      }
    } catch { /* fica com a lista parcial */ }
  }

  const agora = new Date().toISOString()
  const anterior = await lerEstado(codigo)
  const membros: Record<string, Membro> = { ...(anterior?.membros ?? {}) }
  const presentes = new Set<string>()
  for (const p of participantes) {
    const k = chaveTelefone(p.phone)
    if (!k) continue
    presentes.add(k)
    if (membros[k]?.status !== "no_grupo") membros[k] = { status: "no_grupo", desde: agora }
  }
  // "Saiu" só com a lista completa: na parcial, sumir da lista não quer
  // dizer que a pessoa saiu.
  if (completa) {
    for (const [k, m] of Object.entries(membros)) {
      if (m.status === "no_grupo" && !presentes.has(k)) membros[k] = { status: "saiu", desde: agora }
    }
  }
  const estado: EstadoGrupo = {
    grupoId: json.phone ?? anterior?.grupoId ?? "",
    nome: json.name ?? anterior?.nome ?? "",
    atualizado_em: agora,
    lista_completa: completa,
    total_participantes: json.participantsCount ?? participantes.length,
    membros,
  }
  const { error } = await createServerClient().from("configuracoes").upsert({ chave: chaveConfig(codigo), valor: estado }, { onConflict: "chave" })
  return error && !aceitarEstadoAnterior ? null : estado
}

/** Telefones (chaveTelefone) que não devem receber o convite: no grupo ou saíram. */
export async function chavesSemConvite(urlConvite: string, sincronizar = true): Promise<Set<string>> {
  const codigo = codigoConvite(urlConvite)
  if (!codigo) return new Set()
  const estado = sincronizar ? await sincronizarGrupo(urlConvite) : await lerEstado(codigo)
  return new Set(Object.keys(estado?.membros ?? {}))
}

/** Participantes atuais de um grupo, somente quando a lista é completa. */
export async function chavesDoGrupo(codigo: string, sincronizar = true, incluirExMembros = false): Promise<Set<string> | null> {
  const estado = sincronizar
    ? await sincronizarGrupo(`https://chat.whatsapp.com/${codigo}`, false)
    : await lerEstado(codigo)
  if (!estado?.lista_completa) return null
  return new Set(Object.entries(estado.membros).filter(([, membro]) => incluirExMembros || membro.status === "no_grupo").map(([chave]) => chave))
}

export interface GrupoConhecido { codigo: string; nome: string; grupoId: string }

/** Grupos que o sistema já leu (pelo convite), para escolher onde publicar. */
export async function listarGrupos(): Promise<GrupoConhecido[]> {
  const { data } = await createServerClient().from("configuracoes").select("chave, valor").like("chave", "grupo_whatsapp:%")
  return (data ?? []).map(g => {
    const v = (g.valor ?? {}) as Partial<EstadoGrupo>
    return { codigo: String(g.chave).split(":")[1] ?? "", nome: v.nome || "Grupo do WhatsApp", grupoId: v.grupoId ?? "" }
  }).filter(g => g.codigo)
}

/** grupoId de um convite; lê o grupo de novo se ainda não tiver. */
export async function grupoIdDoConvite(urlOuCodigo: string): Promise<string | null> {
  const codigo = codigoConvite(urlOuCodigo) ?? (/^[A-Za-z0-9]+$/.test(urlOuCodigo) ? urlOuCodigo : null)
  if (!codigo) return null
  const salvo = await lerEstado(codigo)
  if (salvo?.grupoId) return salvo.grupoId
  const novo = await sincronizarGrupo(`https://chat.whatsapp.com/${codigo}`)
  return novo?.grupoId || null
}
