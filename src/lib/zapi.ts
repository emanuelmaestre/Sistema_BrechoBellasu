// ══════════════════════════════════════════════════════════════════
// Z-API Omni Client — serviço centralizado de envio de WhatsApp.
// Todas as funções são assíncronas e não travam a UI.
// Registra log de cada disparo na tabela whatsapp_log.
//
// Usa a camada de compatibilidade Z-API do Omni (zapi.omni.z-api.io):
// mesmas rotas e payloads da Z-API clássica, mas autenticação por
// "Authorization: Bearer <Secret Key>" no lugar do header Client-Token.
//   ZAPI_INSTANCE_ID → ID do canal no Omni
//   ZAPI_TOKEN       → token do canal
//   ZAPI_SECRET_KEY  → Secret Key do workspace (sk_live_...)
// A rota /status não existe na compatibilidade para canais WhatsApp Web,
// por isso o teste de conexão usa a API nativa (api.omni.z-api.io).
// ══════════════════════════════════════════════════════════════════
import { createServerClient } from "./supabase"

// Remove qualquer caractere fora do ASCII imprimível (evita
// "Cannot convert argument to a ByteString" quando o env var foi colado
// com aspas tipográficas, espaços invisíveis ou quebras de linha).
const limpaHeader = (s: string) => s.replace(/[^\x21-\x7E]/g, "")

const INSTANCE_ID   = () => limpaHeader(process.env.ZAPI_INSTANCE_ID   ?? "")
const TOKEN         = () => limpaHeader(process.env.ZAPI_TOKEN         ?? "")
const SECRET_KEY    = () => limpaHeader(process.env.ZAPI_SECRET_KEY    ?? "")
const BASE          = () => `https://zapi.omni.z-api.io/instances/${INSTANCE_ID()}/token/${TOKEN()}`

/** URL base das rotas no formato Z-API (send-text, phone-exists...). */
export const zapiBase = BASE

/** Header de autenticação do Omni. */
export function authHeaders(): Record<string, string> {
  return { Authorization: `Bearer ${SECRET_KEY()}` }
}

/** true se canal, token e Secret Key estão configurados. */
export function zapiConfigurado(): boolean {
  return !!INSTANCE_ID() && !!TOKEN() && !!SECRET_KEY()
}

/** Extensão do arquivo para a rota /send-document/{extension}. */
function extensaoDocumento(nome: string, url: string): string {
  const doNome = nome.match(/\.([a-z0-9]{1,8})$/i)?.[1]
  const daUrl = url.split(/[?#]/)[0].match(/\.([a-z0-9]{1,8})$/i)?.[1]
  return (doNome ?? daUrl ?? "pdf").toLowerCase()
}

// ── Tipos ────────────────────────────────────────────────────
export interface ZAPIResult {
  ok: boolean
  messageId?: string
  erro?: string
}

type LogTipo =
  | "recibo_venda"
  | "aviso_live"
  | "rastreio_envio"
  | "status_envio"
  | "consentimento_novidades"
  | "consentimento_lives"
  | "consentimento"
  | "aviso_penalidade"
  | "aniversario"
  | "teste_conexao"
  | "alerta_google_desconectado"
  | "broadcast"
  | "outro"

// ── Funções internas ─────────────────────────────────────────

async function registrarLog(
  telefone: string,
  tipo: LogTipo,
  mensagem: string,
  status: "enviado" | "erro",
  erro?: string,
  messageId?: string,
) {
  try {
    const sb = createServerClient()
    await sb.from("whatsapp_log").insert({
      telefone,
      tipo,
      mensagem: mensagem.substring(0, 1000),
      status,
      erro: erro?.substring(0, 500) ?? null,
      message_id: messageId ?? null,
    })
  } catch { /* não falha se log não gravar */ }
}

function formatarTelefone(tel: string): string {
  const digits = tel.replace(/\D/g, "")
  // Se não começa com 55, adiciona
  if (!digits.startsWith("55")) return `55${digits}`
  return digits
}

/**
 * Resolve o número real do WhatsApp antes de enviar.
 *
 * O endpoint /phone-exists do Z-API faz duas coisas essenciais:
 *  1. Diz se o número possui WhatsApp ativo (exists: true/false)
 *  2. Devolve o número NORMALIZADO (phone) — corrige o 9º dígito faltante,
 *     que o /send-text NÃO corrige sozinho.
 *
 * Sem isso, números mal formatados eram "enviados" com sucesso (messageId)
 * mas nunca entregues, fazendo o sistema marcar "enviada" falsamente.
 *
 * - exists:true  → retorna { ok:true, phone: <normalizado> }
 * - exists:false → retorna { ok:false } (número inválido / sem WhatsApp)
 * - falha de rede / resposta inesperada → tenta de novo; se persistir,
 *   NÃO envia ({ ok:false }). Antes o envio seguia com o número bruto e,
 *   se faltasse o 9º dígito, era marcado "enviado" sem nunca chegar. Com
 *   erro, a compra fica pendente e entra de novo numa retomada.
 */
async function resolverNumeroWhatsApp(telefone: string): Promise<{ ok: boolean; phone: string; erro?: string }> {
  const bruto = formatarTelefone(telefone)
  for (let tentativa = 1; tentativa <= 2; tentativa++) {
    try {
      const res = await fetch(`${BASE()}/phone-exists/${bruto}`, {
        headers: { ...authHeaders() },
        signal: AbortSignal.timeout(10000),
      })
      const json = await res.json().catch(() => ({})) as { exists?: boolean; phone?: string | null }
      if (json.exists === true && typeof json.phone === "string" && json.phone) {
        return { ok: true, phone: json.phone.replace(/\D/g, "") }
      }
      if (json.exists === false) {
        return { ok: false, phone: bruto, erro: "Número sem WhatsApp ativo ou mal formatado — verifique o cadastro" }
      }
    } catch { /* tenta de novo */ }
    if (tentativa === 1) await new Promise((r) => setTimeout(r, 1500))
  }
  return { ok: false, phone: bruto, erro: "Não foi possível validar o número na Z-API (instabilidade) — tente novamente" }
}

// ── API pública ──────────────────────────────────────────────

/** Envia mensagem de texto simples */
export async function enviarTexto(
  telefone: string,
  mensagem: string,
  tipo: LogTipo = "outro",
): Promise<ZAPIResult> {
  // Resolve o número real (valida existência + corrige 9º dígito) antes de enviar
  const resolvido = await resolverNumeroWhatsApp(telefone)
  if (!resolvido.ok) {
    await registrarLog(resolvido.phone, tipo, mensagem, "erro", resolvido.erro)
    return { ok: false, erro: resolvido.erro }
  }
  const phone = resolvido.phone
  try {
    const res = await fetch(`${BASE()}/send-text`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...authHeaders(),
      },
      body: JSON.stringify({ phone, message: mensagem }),
      signal: AbortSignal.timeout(15000),
    })
    const text = await res.text().catch(() => "")
    let json: Record<string, unknown> = {}
    try { json = JSON.parse(text) } catch {
      // Z-API retornou HTML (instância desconectada ou erro de servidor)
      const erro = res.status === 401 ? "Instância não autorizada. Verifique o token Z-API."
        : !res.ok ? `Instância Z-API indisponível (HTTP ${res.status}). Verifique se o WhatsApp está conectado.`
        : "Resposta inválida da Z-API. Verifique se a instância está conectada."
      await registrarLog(phone, tipo, mensagem, "erro", erro)
      return { ok: false, erro }
    }
    // Z-API pode retornar falha de duas formas:
    // 1. json.error presente (erro explícito)
    // 2. json.value === false (número sem WhatsApp, bloqueado, inválido)
    const erroMsg = (json.error || json.message) as string | undefined
    const ok = res.ok && !json.error && json.value !== false
    await registrarLog(phone, tipo, mensagem, ok ? "enviado" : "erro", erroMsg, json.messageId as string)
    return { ok, messageId: json.messageId as string, erro: erroMsg }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    await registrarLog(phone, tipo, mensagem, "erro", msg)
    return { ok: false, erro: msg }
  }
}

/** Envia mensagem com link (documento/PDF) */
export async function enviarDocumento(
  telefone: string,
  documentUrl: string,
  documentName: string,
  caption: string,
  tipo: LogTipo = "outro",
): Promise<ZAPIResult> {
  const resolvido = await resolverNumeroWhatsApp(telefone)
  if (!resolvido.ok) {
    await registrarLog(resolvido.phone, tipo, caption, "erro", resolvido.erro)
    return { ok: false, erro: resolvido.erro }
  }
  const phone = resolvido.phone
  try {
    const res = await fetch(`${BASE()}/send-document/${extensaoDocumento(documentName, documentUrl)}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...authHeaders(),
      },
      body: JSON.stringify({
        phone,
        document: documentUrl,
        fileName: documentName,
        caption,
      }),
      signal: AbortSignal.timeout(20000),
    })
    const text = await res.text().catch(() => "")
    let json: Record<string, unknown> = {}
    try { json = JSON.parse(text) } catch {
      const erro = !res.ok ? `Instância Z-API indisponível (HTTP ${res.status}). Verifique se o WhatsApp está conectado.` : "Resposta inválida da Z-API."
      await registrarLog(phone, tipo, caption, "erro", erro)
      return { ok: false, erro }
    }
    const erroMsgDoc = (json.error || json.message) as string | undefined
    const ok = res.ok && !json.error && json.value !== false
    await registrarLog(phone, tipo, caption, ok ? "enviado" : "erro", erroMsgDoc, json.messageId as string)
    return { ok, messageId: json.messageId as string, erro: erroMsgDoc }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    await registrarLog(phone, tipo, caption, "erro", msg)
    return { ok: false, erro: msg }
  }
}

/** Envia mensagem com link clicável */
export async function enviarLink(
  telefone: string,
  mensagem: string,
  linkUrl: string,
  titulo: string,
  tipo: LogTipo = "outro",
): Promise<ZAPIResult> {
  const resolvido = await resolverNumeroWhatsApp(telefone)
  if (!resolvido.ok) {
    await registrarLog(resolvido.phone, tipo, mensagem, "erro", resolvido.erro)
    return { ok: false, erro: resolvido.erro }
  }
  const phone = resolvido.phone
  try {
    const res = await fetch(`${BASE()}/send-link`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...authHeaders(),
      },
      body: JSON.stringify({
        phone,
        message: mensagem,
        linkUrl,
        title: titulo,
        linkDescription: "",
      }),
      signal: AbortSignal.timeout(15000),
    })
    const text = await res.text().catch(() => "")
    let json: Record<string, unknown> = {}
    try { json = JSON.parse(text) } catch {
      const erro = !res.ok ? `Instância Z-API indisponível (HTTP ${res.status}). Verifique se o WhatsApp está conectado.` : "Resposta inválida da Z-API."
      await registrarLog(phone, tipo, mensagem, "erro", erro)
      return { ok: false, erro }
    }
    const erroMsgLink = (json.error || json.message) as string | undefined
    const ok = res.ok && !json.error && json.value !== false
    await registrarLog(phone, tipo, mensagem, ok ? "enviado" : "erro", erroMsgLink, json.messageId as string)
    return { ok, messageId: json.messageId as string, erro: erroMsgLink }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    await registrarLog(phone, tipo, mensagem, "erro", msg)
    return { ok: false, erro: msg }
  }
}

/**
 * Envia texto com um botão de link (send-button-actions, tipo URL).
 * Rótulo do botão: até 20 caracteres; texto: até 1.024.
 * Se o Omni recusar a mensagem com botão (400/422, nada foi enviado),
 * cai para o texto simples, para a cliente não ficar sem o aviso.
 */
export async function enviarBotaoLink(
  telefone: string,
  mensagem: string,
  url: string,
  rotulo: string,
  tipo: LogTipo = "outro",
): Promise<ZAPIResult> {
  const resolvido = await resolverNumeroWhatsApp(telefone)
  if (!resolvido.ok) {
    await registrarLog(resolvido.phone, tipo, mensagem, "erro", resolvido.erro)
    return { ok: false, erro: resolvido.erro }
  }
  const phone = resolvido.phone
  let res: Response
  try {
    res = await fetch(`${BASE()}/send-button-actions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...authHeaders() },
      body: JSON.stringify({
        phone,
        message: mensagem.slice(0, 1024),
        buttonActions: [{ id: "1", type: "URL", url, label: rotulo.slice(0, 20) }],
      }),
      signal: AbortSignal.timeout(15000),
    })
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    await registrarLog(phone, tipo, mensagem, "erro", msg)
    return { ok: false, erro: msg }
  }
  const json = await res.json().catch(() => ({})) as Record<string, unknown>
  if (res.status === 400 || res.status === 422) {
    // Mensagem com botão recusada antes do envio: manda como texto.
    return enviarTexto(phone, mensagem, tipo)
  }
  const erroMsg = (json.error || json.message) as string | undefined
  const ok = res.ok && !json.error && json.value !== false
  await registrarLog(phone, tipo, mensagem, ok ? "enviado" : "erro", erroMsg ?? (ok ? undefined : `HTTP ${res.status}`), json.messageId as string)
  return { ok, messageId: json.messageId as string, erro: erroMsg }
}

/** Envia mensagem com imagem */
export async function enviarImagem(
  telefone: string,
  imagemUrl: string,
  caption: string,
  tipo: LogTipo = "outro",
): Promise<ZAPIResult> {
  const resolvido = await resolverNumeroWhatsApp(telefone)
  if (!resolvido.ok) {
    await registrarLog(resolvido.phone, tipo, caption, "erro", resolvido.erro)
    return { ok: false, erro: resolvido.erro }
  }
  const phone = resolvido.phone
  try {
    const res = await fetch(`${BASE()}/send-image`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...authHeaders() },
      body: JSON.stringify({ phone, image: imagemUrl, caption }),
      signal: AbortSignal.timeout(30000),
    })
    const text = await res.text().catch(() => "")
    let json: Record<string, unknown> = {}
    try { json = JSON.parse(text) } catch {
      const erro = !res.ok ? `Z-API indisponível (HTTP ${res.status}).` : "Resposta inválida da Z-API."
      await registrarLog(phone, tipo, caption, "erro", erro)
      return { ok: false, erro }
    }
    const erroMsg = (json.error || json.message) as string | undefined
    const ok = res.ok && !json.error && json.value !== false
    await registrarLog(phone, tipo, caption, ok ? "enviado" : "erro", erroMsg, json.messageId as string)
    return { ok, messageId: json.messageId as string, erro: erroMsg }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    await registrarLog(phone, tipo, caption, "erro", msg)
    return { ok: false, erro: msg }
  }
}

/** Envia mensagem com vídeo */
export async function enviarVideo(
  telefone: string,
  videoUrl: string,
  caption: string,
  tipo: LogTipo = "outro",
): Promise<ZAPIResult> {
  const resolvido = await resolverNumeroWhatsApp(telefone)
  if (!resolvido.ok) {
    await registrarLog(resolvido.phone, tipo, caption, "erro", resolvido.erro)
    return { ok: false, erro: resolvido.erro }
  }
  const phone = resolvido.phone
  try {
    const res = await fetch(`${BASE()}/send-video`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...authHeaders() },
      body: JSON.stringify({ phone, video: videoUrl, caption }),
      signal: AbortSignal.timeout(45000),
    })
    const text = await res.text().catch(() => "")
    let json: Record<string, unknown> = {}
    try { json = JSON.parse(text) } catch {
      const erro = !res.ok ? `Z-API indisponível (HTTP ${res.status}).` : "Resposta inválida da Z-API."
      await registrarLog(phone, tipo, caption, "erro", erro)
      return { ok: false, erro }
    }
    const erroMsg = (json.error || json.message) as string | undefined
    const ok = res.ok && !json.error && json.value !== false
    await registrarLog(phone, tipo, caption, ok ? "enviado" : "erro", erroMsg, json.messageId as string)
    return { ok, messageId: json.messageId as string, erro: erroMsg }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    await registrarLog(phone, tipo, caption, "erro", msg)
    return { ok: false, erro: msg }
  }
}

/**
 * Testa a conexão do canal WhatsApp no Omni.
 * Usa a API nativa (GET /v1/channels/{id}/zapi/status), porque a rota
 * /status da compatibilidade ainda responde 422 para canais WhatsApp Web.
 */
export async function testarConexao(timeoutMs = 8000): Promise<{ conectado: boolean; detalhe: string; httpStatus?: number }> {
  if (!zapiConfigurado()) return { conectado: false, detalhe: "Canal, token ou Secret Key do Omni não configurados" }
  try {
    const res = await fetch(`https://api.omni.z-api.io/v1/channels/${INSTANCE_ID()}/zapi/status`, {
      headers: authHeaders(),
      signal: AbortSignal.timeout(timeoutMs),
    })
    const json = await res.json().catch(() => ({})) as {
      connected?: boolean; smartphoneConnected?: boolean; error?: string; message?: string
    }
    const conectado = res.ok && json.connected === true
    if (conectado) {
      const detalhe = json.smartphoneConnected === false ? "Canal conectado (celular sem internet)" : "Canal conectado"
      return { conectado, detalhe, httpStatus: res.status }
    }
    const detalhe = res.status === 401 || res.status === 403
      ? "Secret Key do Omni recusada"
      : (json.message ?? json.error ?? `Desconectado (HTTP ${res.status})`)
    return { conectado: false, detalhe, httpStatus: res.status }
  } catch (e) {
    return { conectado: false, detalhe: e instanceof Error ? e.message : "Erro de conexão" }
  }
}

/**
 * Publica uma mensagem dentro de um grupo do WhatsApp (texto, imagem ou vídeo).
 * O grupoId vem do /group-invitation-metadata (ex.: "120363...-group") e vai
 * direto no campo phone, sem passar pelo /phone-exists, que só vale para números.
 * O número conectado precisa estar no grupo (e ser admin se só admins enviam).
 */
export async function enviarNoGrupo(
  grupoId: string,
  mensagem: string,
  midia?: { tipo: "imagem" | "video"; url: string } | null,
): Promise<ZAPIResult> {
  const phone = grupoId.trim()
  if (!phone) return { ok: false, erro: "Grupo sem identificador. Abra o link do grupo no sistema de novo." }
  const rota = midia?.tipo === "imagem" ? "send-image" : midia?.tipo === "video" ? "send-video" : "send-text"
  const corpo = midia?.tipo === "imagem" ? { phone, image: midia.url, caption: mensagem }
    : midia?.tipo === "video" ? { phone, video: midia.url, caption: mensagem }
    : { phone, message: mensagem }
  try {
    const res = await fetch(`${BASE()}/${rota}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...authHeaders() },
      body: JSON.stringify(corpo),
      signal: AbortSignal.timeout(midia ? 45000 : 15000),
    })
    const text = await res.text().catch(() => "")
    let json: Record<string, unknown> = {}
    try { json = JSON.parse(text) } catch {
      const erro = !res.ok ? `Z-API indisponível (HTTP ${res.status}).` : "Resposta inválida da Z-API."
      await registrarLog(phone, "broadcast", mensagem, "erro", erro)
      return { ok: false, erro }
    }
    const erroMsg = (json.error || json.message) as string | undefined
    const ok = res.ok && !json.error && json.value !== false
    await registrarLog(phone, "broadcast", mensagem, ok ? "enviado" : "erro", erroMsg ?? (ok ? undefined : `HTTP ${res.status}`), json.messageId as string)
    return { ok, messageId: json.messageId as string, erro: ok ? undefined : (erroMsg ?? `HTTP ${res.status}`) }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    await registrarLog(phone, "broadcast", mensagem, "erro", msg)
    return { ok: false, erro: msg }
  }
}
