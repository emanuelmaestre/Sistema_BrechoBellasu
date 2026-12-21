import { NextRequest, NextResponse } from "next/server"
import { withAdminAuth } from "@/lib/with-auth"
import { grupoIdDoConvite, listarGrupos } from "@/lib/grupo-whatsapp"
import { enviarNoGrupo, zapiConfigurado } from "@/lib/zapi"

export const dynamic = "force-dynamic"

/** Grupos conhecidos pelo sistema, para o seletor "Enviar no grupo". */
export const GET = withAdminAuth(async () => {
  const grupos = await listarGrupos()
  return NextResponse.json({ grupos }, { headers: { "Cache-Control": "no-store" } })
})

/** Publica a mensagem da campanha dentro de um grupo (uma mensagem só). */
export const POST = withAdminAuth(async (req: NextRequest) => {
  if (!zapiConfigurado()) return NextResponse.json({ erro: "WhatsApp não configurado." }, { status: 500 })
  const body = await req.json().catch(() => ({})) as {
    grupo?: string; texto?: string; midia_tipo?: string | null; midia_url?: string | null
  }
  const texto = String(body.texto ?? "").trim()
  if (!texto) return NextResponse.json({ erro: "Escreva a mensagem." }, { status: 400 })
  if (texto.length > 4096) return NextResponse.json({ erro: "Mensagem longa demais." }, { status: 400 })
  const grupoId = body.grupo ? await grupoIdDoConvite(String(body.grupo)) : null
  if (!grupoId) return NextResponse.json({ erro: "Não achei esse grupo. Confira o link de convite." }, { status: 400 })

  const tipo = body.midia_tipo === "imagem" || body.midia_tipo === "video" ? body.midia_tipo : null
  const url = typeof body.midia_url === "string" && /^https:\/\//i.test(body.midia_url) ? body.midia_url : null
  const r = await enviarNoGrupo(grupoId, texto, tipo && url ? { tipo, url } : null)
  if (!r.ok) return NextResponse.json({ erro: r.erro ?? "Falha ao enviar no grupo." }, { status: 502 })
  return NextResponse.json({ ok: true })
})
