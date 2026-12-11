import { lerConfigDisparo } from "@/lib/live-config-disparo"
import { CopiarChave } from "./CopiarChave"

export const dynamic = "force-dynamic"

export const metadata = { title: "Chave PIX — Brechó Bellasu" }

// Página pública aberta pelo botão "Copiar chave PIX" da cobrança da live.
// A chave vem sempre do campo do disparo (configuracoes.live_disparo), e
// não da URL, para ninguém montar um link da loja com outra chave.
export default async function PixPage() {
  const { chave_pix } = await lerConfigDisparo()
  const chave = chave_pix.trim()

  return (
    <main style={{ minHeight: "100dvh", display: "flex", alignItems: "center", justifyContent: "center", background: "#fdf6f0", padding: 24, fontFamily: "system-ui, -apple-system, sans-serif" }}>
      <div style={{ width: "100%", maxWidth: 380, background: "#fff", borderRadius: 20, padding: "32px 24px", boxShadow: "0 8px 30px rgba(0,0,0,0.08)", textAlign: "center", color: "#3a2a22" }}>
        <p style={{ fontSize: 13, letterSpacing: 2, textTransform: "uppercase", color: "#a07a5f", margin: 0 }}>Brechó Bellasu</p>
        <h1 style={{ fontSize: 24, margin: "8px 0 24px" }}>🔑 Chave PIX</h1>
        {chave ? (
          <CopiarChave chave={chave} />
        ) : (
          <p style={{ color: "#8a6a55" }}>A chave PIX não está disponível agora. Fale com a loja pelo WhatsApp. 💖</p>
        )}
      </div>
    </main>
  )
}
