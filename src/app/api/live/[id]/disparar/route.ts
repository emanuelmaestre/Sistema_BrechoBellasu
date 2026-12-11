import { NextRequest, NextResponse } from "next/server"
import { type SupabaseClient } from "@supabase/supabase-js"
import { createServerClient } from "@/lib/supabase"
import { verifyAuth } from "@/lib/auth"
import { enviarTexto } from "@/lib/zapi"
import {
  buildCompleteMessage,
  type CompraData,
  type ProdutoMensagem,
} from "@/lib/live-message-builder"
import { elegivelReenvio, podeReenviar } from "@/lib/live-reenvio"
import { lerConfigDisparo } from "@/lib/live-config-disparo"

/**
 * Segunda mensagem da cobrança: a chave em linha própria, com instrução.
 * Chave em formato de telefone vira link no WhatsApp; tocar nela abre o
 * menu com "Copiar", que copia só a chave.
 */
function mensagemChavePix(chave: string): string {
  return `🔑 *Copiar chave PIX*\n\n${chave}\n\n👆 Toque na chave acima e escolha *Copiar*.`
}

export const dynamic = "force-dynamic"
export const maxDuration = 60

// Tempo máximo que uma compra fica travada (envio em andamento). Passado
// isso, uma trava órfã (aba fechada no meio do envio) é liberada.
const TRAVA_MS = 3 * 60_000

const PENDENTE =(c: Record<string, unknown>) =>
  !c.msg_status || c.msg_status === "pendente" || c.msg_status === "erro"

// GET — lista as compras desta live para o front orquestrar o disparo.
// ?reenvio=1 → compras já enviadas e ainda não pagas (reenvio da cobrança).
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = verifyAuth(req)
  if (!auth) return NextResponse.json({ erro: "Não autorizado." }, { status: 401 })

  const { id } = await params
  const live_id = parseInt(id)
  const reenvio = req.nextUrl.searchParams.get("reenvio") === "1"
  const sb = createServerClient()

  const { data: todas } = await sb
    .from("live_compras")
    .select("id, nome_cliente, msg_status, pagamento_status, valor_total, desconto, credito_aplicado")
    .eq("live_id", live_id)
    .order("nome_cliente")

  const pendentes = (todas ?? [])
    .filter((c: Record<string, unknown>) => reenvio ? elegivelReenvio(c) : PENDENTE(c))
    .map((c: Record<string, unknown>) => ({ id: c.id as number, nome: c.nome_cliente as string }))

  return NextResponse.json({ ok: true, total: pendentes.length, pendentes })
}

// POST body { compra_id, chave_pix, dias_prazo, reenvio? } — processa UMA
// compra: monta a mensagem com a chave PIX e envia via Z-API.
// reenvio=true reenvia a MESMA cobrança a uma compra já enviada e não paga,
// com o prazo ORIGINAL da live (o dias_prazo do corpo é ignorado).
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = verifyAuth(req)
  if (!auth) return NextResponse.json({ erro: "Não autorizado." }, { status: 401 })

  const { id } = await params
  const live_id = parseInt(id)
  const sb = createServerClient()

  const body = await req.json().catch(() => ({})) as { compra_id?: number; chave_pix?: string; dias_prazo?: number; reenvio?: boolean }
  const compraId = body.compra_id
  const reenvio = body.reenvio === true
  const chavePix = (body.chave_pix ?? "").trim()
  let diasPrazo = typeof body.dias_prazo === "number" && body.dias_prazo >= 1 ? body.dias_prazo : 2
  if (!compraId) {
    return NextResponse.json({ erro: "compra_id é obrigatório." }, { status: 400 })
  }
  if (reenvio) {
    const cfg = await lerConfigDisparo()
    diasPrazo = cfg.prazo_por_live[String(live_id)] ?? diasPrazo
  }

  // ── Dados da live ──
  const { data: liveRow } = await sb.from("lives").select("data_live").eq("id", live_id).single()
  const dataLive = ((liveRow as Record<string, unknown>)?.data_live ?? null) as string | null

  // ── A compra ──
  const { data: compra } = await sb
    .from("live_compras").select("*").eq("id", compraId).eq("live_id", live_id).single()
  if (!compra) return NextResponse.json({ erro: "Compra não encontrada." }, { status: 404 })

  if (reenvio) {
    const check = podeReenviar(compra)
    if (!check.ok) {
      return NextResponse.json({ id: compraId, cliente: compra.nome_cliente, status: "ignorada", detalhe: check.motivo })
    }
  } else if (!PENDENTE(compra as Record<string, unknown>)) {
    return NextResponse.json({ id: compraId, cliente: compra.nome_cliente, status: "ignorada", detalhe: "já processada" })
  }

  // ── Trava: só um disparo por compra por vez ──
  // Update condicional e atômico no banco. Se outra aba/aparelho já pegou
  // esta compra nos últimos TRAVA_MS, nenhuma linha volta e não enviamos —
  // evita a cliente receber a mesma mensagem duas vezes.
  const agoraIso = new Date().toISOString()
  const travaExpirada = new Date(Date.now() - TRAVA_MS).toISOString()
  const livre = `or(msg_travado_em.is.null,msg_travado_em.lt."${travaExpirada}")`
  let trava = sb
    .from("live_compras")
    .update({ msg_travado_em: agoraIso })
    .eq("id", compraId)
  if (reenvio) {
    // Reenvio: continua "enviada", não paga, e o último envio não mudou
    // desde a leitura (outro aparelho que acabou de reenviar derruba esta).
    // (pagamento_status NULL também conta como não pago)
    trava = trava.eq("msg_status", "enviada").or(
      `and(pagamento_status.is.null,${livre}),` +
      `and(pagamento_status.neq.PAGO,${livre})`,
    )
    trava = compra.msg_enviada_em ? trava.eq("msg_enviada_em", compra.msg_enviada_em) : trava.is("msg_enviada_em", null)
  } else {
    trava = trava.or(
      `and(msg_status.is.null,${livre}),` +
      `and(msg_status.in.(pendente,erro),${livre})`,
    )
  }
  const { data: travada } = await trava.select("id")
  if (!travada?.length) {
    return NextResponse.json({ id: compraId, cliente: compra.nome_cliente, status: "ignorada", detalhe: "já está sendo enviada em outro aparelho" })
  }
  // Falha no reenvio não pode rebaixar a compra para "erro": a cobrança
  // original já foi entregue antes. Só solta a trava.
  const marcarFalha = reenvio ? { msg_travado_em: null } : { msg_status: "erro", msg_travado_em: null }

  // ── Dados do cliente ──
  let nomeCadastro: string | null = null
  let celularCadastro: string | null = null
  let saldoCreditoAtual: number = 0

  if (compra.cliente_id) {
    const { data: cli } = await sb.from("clientes")
      .select("nome, celular, saldo_credito")
      .eq("id", compra.cliente_id).single()
    nomeCadastro      = cli?.nome ?? null
    celularCadastro   = cli?.celular ?? null
    saldoCreditoAtual = parseFloat(String(cli?.saldo_credito ?? 0)) || 0
  }

  // ── Produtos vinculados à compra ──
  // produto_id nulo (item manual, sem vínculo de estoque) → join retorna produtos = null,
  // então marca/cor/tamanho ficam null abaixo (comportamento esperado, não é erro).
  const { data: produtosRaw } = await sb
    .from("live_compra_produtos")
    .select("nome_produto, preco_live, preco_original, produtos(marca, cor, tamanho)")
    .eq("compra_id", compraId)
    .order("id")

  const produtos: ProdutoMensagem[] = (produtosRaw ?? []).map((p: Record<string, unknown>) => {
    const prod = p.produtos as { marca?: string | null; cor?: string | null; tamanho?: string | null } | null
    return {
      nome:    String(p.nome_produto ?? ""),
      marca:   prod?.marca ?? null,
      cor:     prod?.cor ?? null,
      tamanho: prod?.tamanho ?? null,
      preco:   parseFloat(String(p.preco_live ?? p.preco_original ?? 0)),
    }
  })

  const numero = ((celularCadastro || compra.whatsapp || "") as string).replace(/\D/g, "")
  if (!numero) {
    await sb.from("live_compras").update(marcarFalha).eq("id", compraId)
    return NextResponse.json({ id: compraId, cliente: compra.nome_cliente, numero: "", status: "erro", detalhe: "Sem WhatsApp" })
  }

  // ── Calcula valor final (desconto + crédito registrado na compra) ──
  const valorTotal      = parseFloat(String(compra.valor_total ?? 0))
  const desconto        = parseFloat(String(compra.desconto ?? 0))
  const creditoAplicado = parseFloat(String(compra.credito_aplicado ?? 0))
  const valorFinal      = Math.max(0, valorTotal - desconto - creditoAplicado)

  // ── Caso especial: crédito quita tudo ──
  const pagoCreditoTotal = valorFinal === 0 && creditoAplicado > 0

  // ── Monta a mensagem ──
  const compraData: CompraData = {
    data_compra:            dataLive ?? compra.data_compra,
    data_live:              dataLive ?? compra.data_compra ?? null,
    numero_sacola:          compra.numero_sacola,
    quantidade_itens:       compra.quantidade_itens,
    valor_total:            compra.valor_total,
    desconto:               desconto,
    nome_cliente:           nomeCadastro ?? compra.nome_cliente,
    chave_pix:              pagoCreditoTotal ? null : (chavePix || null),
    credito_aplicado:       creditoAplicado || null,
    pago_com_credito:       pagoCreditoTotal,
    saldo_credito_anterior: creditoAplicado > 0 ? saldoCreditoAtual + creditoAplicado : null,
    produtos,
  }

  const msgResult = buildCompleteMessage(compraData, undefined, diasPrazo)
  if (!msgResult.valida) {
    await sb.from("live_compras").update(marcarFalha).eq("id", compraId)
    return NextResponse.json({ id: compraId, cliente: compra.nome_cliente, numero, status: "erro", detalhe: msgResult.erro })
  }

  // ── Envia ──
  let resultadoZap
  try {
    resultadoZap = await enviarTexto(numero, msgResult.mensagem, "aviso_live")
  } catch (e) {
    resultadoZap = { ok: false, erro: e instanceof Error ? e.message : String(e) }
  }

  if (!resultadoZap.ok) {
    await sb.from("live_compras").update(marcarFalha).eq("id", compraId)
    return NextResponse.json({ id: compraId, cliente: compra.nome_cliente, numero, status: "erro", detalhe: resultadoZap.erro ?? "Falha Z-API" })
  }

  // ── Marca enviada ── (quando o crédito quitou tudo, a compra já está paga)
  // Um único update: msg_zapi_id liga a compra ao webhook de entrega.
  const updateEnviada: Record<string, unknown> = {
    msg_status: "enviada",
    msg_enviada_em: new Date().toISOString(),
    msg_texto: msgResult.mensagem,
    msg_zapi_id: resultadoZap.messageId ?? null,
    msg_entrega_status: "SENT",
    msg_travado_em: null,
  }
  if (pagoCreditoTotal) updateEnviada.pagamento_status = "PAGO"
  const { error: erroUpdate } = await sb.from("live_compras").update(updateEnviada).eq("id", compraId)
  if (erroUpdate) {
    // A mensagem JÁ saiu: não pode voltar para pendente (reenviaria).
    // Marca só o essencial e registra o problema no log do servidor.
    console.error(`[disparar] compra ${compraId}: falha ao gravar rastreio —`, erroUpdate.message)
    // msg_enviada_em entra aqui junto com o status, e não é opcional: é
    // dele que `podeReenviar` tira o intervalo mínimo entre cobranças.
    // Gravar "enviada" sem a data desliga essa trava em silêncio, e a
    // cliente pode levar a mesma cobrança várias vezes seguidas.
    const essencial: Record<string, unknown> = {
      msg_status: "enviada",
      msg_enviada_em: updateEnviada.msg_enviada_em,
    }
    if (pagoCreditoTotal) essencial.pagamento_status = "PAGO"
    await sb.from("live_compras").update(essencial).eq("id", compraId)
  }

  // ── Chave PIX sozinha, logo abaixo da cobrança ──
  // O botão de copiar não chega no WhatsApp por QR code. Uma mensagem só
  // com a chave (a digitada no campo do disparo) deixa a cliente copiar
  // segurando o dedo. Falha aqui não desfaz a cobrança, que já saiu.
  if (!pagoCreditoTotal && chavePix) {
    await new Promise((r) => setTimeout(r, 1500))
    try {
      const r = await enviarTexto(numero, mensagemChavePix(chavePix), "aviso_live")
      if (!r.ok) console.error(`[disparar] compra ${compraId}: chave PIX não enviada —`, r.erro)
    } catch (e) {
      console.error(`[disparar] compra ${compraId}: chave PIX não enviada —`, e instanceof Error ? e.message : e)
    }
  }

  // Reenvio não mexe no status da live (ela pode já estar encerrada).
  if (!reenvio) await verificarLiveFinalizada(sb, live_id)

  return NextResponse.json({
    id: compraId,
    cliente: compra.nome_cliente,
    numero,
    status: "enviada",
    messageId: resultadoZap.messageId,
  })
}

async function verificarLiveFinalizada(sb: SupabaseClient, live_id: number) {
  const { data: restantes } = await sb
    .from("live_compras").select("msg_status").eq("live_id", live_id)
  const aindaPendentes = (restantes ?? []).filter(PENDENTE).length
  if (aindaPendentes === 0) {
    await sb.from("lives").update({ status: "disparada" }).eq("id", live_id)
  }
}
