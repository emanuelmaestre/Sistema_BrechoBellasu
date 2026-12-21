import { NextRequest, NextResponse } from "next/server"
import { createServerClient } from "@/lib/supabase"
import { enviarTexto, enviarImagem, enviarVideo, enviarBotaoLink } from "@/lib/zapi"
import { lerBotao } from "@/lib/campanha-botao"
import { montarComSaudacao } from "@/lib/campanha-saudacoes"
import { chaveTelefone, chavesDoGrupo, chavesSemConvite, codigoConvite } from "@/lib/grupo-whatsapp"
import { lerPublico, normalizarPublico } from "@/lib/campanha-publico"
import { buildBroadcastMessage } from "@/lib/broadcast-message-builder"
import { withAdminAuth } from "@/lib/with-auth"
import { getClientIp, rateLimit } from "@/lib/rateLimit"
import { parsePositiveInteger } from "@/lib/campanha-seguranca"

export const dynamic = "force-dynamic"

/** Primeiro link do texto, sem pontuação colada no fim. */
function primeiroLink(texto: string): string | null {
  return texto.match(/https?:\/\/[^\s<>"]+/)?.[0]?.replace(/[.,;:!?)\]*]+$/, "") ?? null
}

// Retorna somente clientes ativos que autorizaram campanhas.
export const GET = withAdminAuth(async (req: NextRequest) => {
  const sb = createServerClient()
  const { data, error } = await sb
    .from("clientes")
    .select("id, nome, celular")
    .eq("aceita_novidades", "confirmado")
    .eq("ativo", true)
    .not("celular", "is", null)
    .order("nome")

  if (error) return NextResponse.json({ erro: error.message }, { status: 500 })
  let clientes = data ?? []
  // Link que a campanha vai mandar: o "link" da tela (prévia do disparo)
  // ou, com campanha_id, o botão salvo / primeiro link do texto.
  let linkCampanha = req.nextUrl.searchParams.get("link")
  const modo = req.nextUrl.searchParams.get("publico")
  let publico = modo === null ? null : normalizarPublico(modo, req.nextUrl.searchParams.get("grupo"))
  if (modo !== null && !publico) return NextResponse.json({ erro: "Selecione um grupo válido." }, { status: 400 })
  const campanhaIdParam = req.nextUrl.searchParams.get("campanha_id")
  if (campanhaIdParam !== null) {
    const campanhaId = parsePositiveInteger(campanhaIdParam)
    if (!campanhaId) {
      return NextResponse.json({ erro: "campanha_id invalido." }, { status: 400 })
    }

    const { data: processados, error: processadosError } = await sb
      .from("campanha_envios")
      .select("cliente_id")
      .eq("campanha_id", campanhaId)
    if (processadosError) {
      return NextResponse.json({ erro: "Falha ao carregar o progresso." }, { status: 500 })
    }
    const idsProcessados = new Set((processados ?? []).map(item => item.cliente_id))
    clientes = clientes.filter(cliente => !idsProcessados.has(cliente.id))

    const { data: camp } = await sb.from("campanhas").select("texto").eq("id", campanhaId).maybeSingle()
    const config = await lerPublico(campanhaId)
    if (config.error) return NextResponse.json({ erro: "Falha ao carregar o público da campanha." }, { status: 500 })
    publico = config.publico
    linkCampanha = (await lerBotao(campanhaId))?.url ?? primeiroLink(camp?.texto ?? "")
  }

  // Campanhas antigas mantêm o filtro automático do convite.
  let foraPorGrupo = 0
  if (publico?.modo === "fora_grupo" || (!publico && codigoConvite(linkCampanha))) {
    const semConvite = publico?.modo === "fora_grupo"
      ? await chavesDoGrupo(publico.grupo, true, codigoConvite(linkCampanha) === publico.grupo)
      : await chavesSemConvite(linkCampanha!)
    if (!semConvite) return NextResponse.json({ erro: "Não foi possível consultar a lista completa do grupo. Confira a conexão do WhatsApp e se a loja participa do grupo." }, { status: 503 })
    const antes = clientes.length
    clientes = clientes.filter(c => {
      const k = chaveTelefone(c.celular)
      return !k || !semConvite.has(k)
    })
    foraPorGrupo = antes - clientes.length
  }
  const lista = clientes.map(({ id, nome }) => ({ id, nome }))

  const total = lista.length
  const duracaoMinMin = total <= 1 ? 0 : Math.ceil((total - 1) * 80 / 60)
  const duracaoMinMax = total <= 1 ? 0 : Math.ceil((total - 1) * 150 / 60)

  return NextResponse.json(
    { clientes: lista, total, duracaoMinMin, duracaoMinMax, fora_por_grupo: foraPorGrupo },
    { headers: { "Cache-Control": "no-store" } }
  )
})

// Envia a campanha para um cliente por chamada, com consentimento revalidado.
export const POST = withAdminAuth(async (req: NextRequest, _ctx, auth) => {
  const limit = rateLimit(`broadcast:${auth.id}:${getClientIp(req)}`, 5, 60_000)
  if (!limit.ok) {
    return NextResponse.json(
      { erro: "Muitas tentativas de envio. Aguarde antes de continuar." },
      { status: 429, headers: { "Retry-After": String(limit.retryAfter) } }
    )
  }

  const body = await req.json().catch(() => null) as {
    campanha_id?: unknown
    cliente_id?: unknown
  } | null
  const campanhaId = parsePositiveInteger(body?.campanha_id)
  const clienteId = parsePositiveInteger(body?.cliente_id)
  if (!campanhaId || !clienteId) {
    return NextResponse.json(
      { erro: "campanha_id e cliente_id sao obrigatorios." },
      { status: 400 }
    )
  }

  const sb = createServerClient()
  const { data: camp, error: campErr } = await sb
    .from("campanhas")
    .select("id,texto,midia_tipo,midia_url,status")
    .eq("id", campanhaId)
    .single()

  if (campErr || !camp) {
    return NextResponse.json({ erro: "Campanha nao encontrada." }, { status: 404 })
  }
  if (camp.status !== "enviando") {
    return NextResponse.json(
      { erro: "A campanha nao esta liberada para envio." },
      { status: 409 }
    )
  }

  const { data: cliente, error: cliErr } = await sb
    .from("clientes")
    .select("id, nome, celular")
    .eq("id", clienteId)
    .eq("aceita_novidades", "confirmado")
    .eq("ativo", true)
    .not("celular", "is", null)
    .single()

  if (cliErr || !cliente) {
    return NextResponse.json(
      {
        status: "erro",
        detalhe: "Cliente sem autorizacao valida para campanhas.",
        cliente: "",
      },
      { status: 422 }
    )
  }

  const config = await lerPublico(campanhaId)
  if (config.error) return NextResponse.json({ erro: "Falha ao carregar o público da campanha." }, { status: 500 })
  if (config.publico?.modo === "fora_grupo") {
    const link = (await lerBotao(campanhaId))?.url ?? primeiroLink(camp.texto)
    const membros = await chavesDoGrupo(config.publico.grupo, false, codigoConvite(link) === config.publico.grupo)
    if (!membros) return NextResponse.json({ erro: "Lista de participantes do grupo indisponível." }, { status: 503 })
    const telefone = chaveTelefone(cliente.celular)
    if (telefone && membros.has(telefone)) {
      return NextResponse.json({ status: "ignorada", detalhe: "Cliente já está no grupo.", cliente: cliente.nome })
    }
  }

  // A chave unica impede duplicidade ao retomar a campanha ou usar duas abas.
  const { error: reservationError } = await sb.from("campanha_envios").insert({
    campanha_id: campanhaId,
    cliente_id: clienteId,
    status: "processando",
  })
  if (reservationError) {
    if (reservationError.code === "23505") {
      return NextResponse.json(
        {
          status: "ignorada",
          detalhe: "Esta cliente ja foi processada nesta campanha.",
          cliente: cliente.nome,
        },
        { status: 409 }
      )
    }
    return NextResponse.json(
      { erro: "Nao foi possivel reservar o envio." },
      { status: 500 }
    )
  }

  // Campanha com ganchos próprios usa o rodízio dela; senão, a saudação padrão.
  const mensagem = (await montarComSaudacao(campanhaId, cliente.nome, camp.texto))
    ?? buildBroadcastMessage(cliente.nome, camp.texto)
  let resultado
  if (camp.midia_tipo === "imagem" && camp.midia_url) {
    resultado = await enviarImagem(cliente.celular, camp.midia_url, mensagem, "broadcast")
  } else if (camp.midia_tipo === "video" && camp.midia_url) {
    resultado = await enviarVideo(cliente.celular, camp.midia_url, mensagem, "broadcast")
  } else {
    // Campanha só de texto: usa o botão configurado na campanha. Sem ele,
    // o primeiro link do texto vira botão (o link continua no texto).
    // Mensagem com imagem/vídeo não aceita botão de link no Omni.
    const botao = await lerBotao(campanhaId)
    const link = botao?.url ?? primeiroLink(mensagem)
    if (link) {
      const rotulo = botao?.texto ?? (/chat\.whatsapp\.com\//i.test(link) ? "👉 Entrar no grupo" : "🔗 Abrir link")
      resultado = await enviarBotaoLink(cliente.celular, mensagem, link, rotulo, "broadcast")
    } else {
      resultado = await enviarTexto(cliente.celular, mensagem, "broadcast")
    }
  }

  try {
    if (resultado.ok) {
      await sb.rpc("campanha_inc_enviadas", { p_id: campanhaId })
    } else {
      await sb.rpc("campanha_inc_erros", { p_id: campanhaId })
    }
  } catch {
    // O status individual ainda e persistido e retornado ao operador.
  }

  await sb.from("campanha_envios").update({
    status: resultado.ok ? "enviada" : "erro",
    detalhe: (resultado.erro ?? resultado.messageId ?? "").slice(0, 500),
    enviado_em: resultado.ok ? new Date().toISOString() : null,
  }).eq("campanha_id", campanhaId).eq("cliente_id", clienteId)

  return NextResponse.json({
    status: resultado.ok ? "enviada" : "erro",
    detalhe: resultado.erro ?? resultado.messageId ?? "",
    cliente: cliente.nome,
  })
})
