import { beforeEach, describe, expect, it, vi } from "vitest"

const { lerEstado, upsert } = vi.hoisted(() => ({
  lerEstado: vi.fn(),
  upsert: vi.fn(),
}))

vi.mock("./supabase", () => ({
  createServerClient: () => ({
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: lerEstado }) }),
      upsert,
    }),
  }),
}))

vi.mock("./zapi", () => ({ authHeaders: () => ({}), zapiBase: () => "https://example.com" }))

import { normalizarPublico } from "./campanha-publico"
import { chavesDoGrupo } from "./grupo-whatsapp"

describe("público da campanha", () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    lerEstado.mockReset()
    upsert.mockReset()
  })

  it("permite todas as clientes e valida o grupo escolhido", () => {
    expect(normalizarPublico("todas", null)).toEqual({ modo: "todas" })
    expect(normalizarPublico("fora_grupo", "https://chat.whatsapp.com/Grupo123"))
      .toEqual({ modo: "fora_grupo", grupo: "Grupo123" })
    expect(normalizarPublico("fora_grupo", "")).toBeNull()
  })

  it("exclui membros atuais e preserva o filtro de ex-membros nos convites", async () => {
    lerEstado.mockResolvedValue({ data: { valor: {
      lista_completa: true,
      membros: {
        "1691234567": { status: "no_grupo" },
        "1698765432": { status: "saiu" },
      },
    } } })
    expect(await chavesDoGrupo("Grupo123", false)).toEqual(new Set(["1691234567"]))
    expect(await chavesDoGrupo("Grupo123", false, true)).toEqual(new Set(["1691234567", "1698765432"]))
  })

  it("impede o filtro quando a lista está incompleta ou a nova consulta falha", async () => {
    lerEstado.mockResolvedValue({ data: { valor: { lista_completa: false, membros: {} } } })
    expect(await chavesDoGrupo("Grupo123", false)).toBeNull()

    lerEstado.mockResolvedValue({ data: { valor: { lista_completa: true, membros: {} } } })
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 503 }))
    expect(await chavesDoGrupo("Grupo123")).toBeNull()
  })
})
