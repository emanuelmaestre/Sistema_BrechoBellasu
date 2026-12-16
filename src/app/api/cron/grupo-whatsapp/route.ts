import { NextRequest, NextResponse } from "next/server"
import { createServerClient } from "@/lib/supabase"
import { requireCronAuth } from "@/lib/server-guards"
import { lerBotoes } from "@/lib/campanha-botao"
import { codigoConvite, sincronizarGrupo } from "@/lib/grupo-whatsapp"

export const dynamic = "force-dynamic"

// GET /api/cron/grupo-whatsapp — Vercel Cron diário.
// Lê os participantes de cada grupo convidado nas campanhas e atualiza
// quem está e quem saiu. É o que permite saber que alguém "entrou e saiu"
// mesmo entre um disparo e outro.
export async function GET(req: NextRequest) {
  const authError = requireCronAuth(req)
  if (authError) return authError

  const links = new Set<string>()
  for (const b of Object.values(await lerBotoes())) if (codigoConvite(b.url)) links.add(b.url)
  const { data } = await createServerClient().from("campanhas").select("texto")
  for (const c of data ?? []) {
    const m = (c.texto as string).match(/https?:\/\/chat\.whatsapp\.com\/[A-Za-z0-9]+/i)?.[0]
    if (m) links.add(m)
  }

  // Um grupo por código de convite.
  const porCodigo = new Map<string, string>()
  for (const l of links) porCodigo.set(codigoConvite(l)!, l)

  const resultado: Record<string, { no_grupo: number; saiu: number } | "falhou"> = {}
  for (const [codigo, link] of porCodigo) {
    const estado = await sincronizarGrupo(link)
    if (!estado) { resultado[codigo] = "falhou"; continue }
    const v = Object.values(estado.membros)
    resultado[codigo] = { no_grupo: v.filter(m => m.status === "no_grupo").length, saiu: v.filter(m => m.status === "saiu").length }
  }
  return NextResponse.json({ ok: true, grupos: resultado })
}
