import { NextRequest, NextResponse } from "next/server"
import { withAdminAuth } from "@/lib/with-auth"
import { adicionarLink, removerLink, validarLink } from "@/lib/campanha-links"

export const dynamic = "force-dynamic"

// POST — salva um link na lista do campo de link das campanhas.
export const POST = withAdminAuth(async (req: NextRequest) => {
  const body = await req.json().catch(() => ({}))
  const r = validarLink(body?.url, body?.rotulo, body?.texto_botao)
  if (typeof r === "string") return NextResponse.json({ erro: r }, { status: 400 })
  await adicionarLink(r)
  return NextResponse.json({ ok: true, link: r })
})

// DELETE ?url= — tira um link da lista.
export const DELETE = withAdminAuth(async (req: NextRequest) => {
  const url = req.nextUrl.searchParams.get("url")
  if (!url) return NextResponse.json({ erro: "url obrigatória." }, { status: 400 })
  await removerLink(url)
  return NextResponse.json({ ok: true })
})
