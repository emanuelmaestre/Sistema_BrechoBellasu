"use client"

import { useState } from "react"

export function CopiarChave({ chave }: { chave: string }) {
  const [copiado, setCopiado] = useState(false)

  async function copiar() {
    try {
      await navigator.clipboard.writeText(chave)
    } catch {
      // Navegadores antigos: seleciona o texto e usa o comando legado.
      const el = document.getElementById("chave-pix") as HTMLInputElement | null
      el?.select()
      document.execCommand("copy")
    }
    setCopiado(true)
  }

  return (
    <>
      <input
        id="chave-pix"
        readOnly
        value={chave}
        onFocus={(e) => e.currentTarget.select()}
        style={{ width: "100%", boxSizing: "border-box", fontSize: 20, fontWeight: 600, textAlign: "center", padding: "14px 12px", border: "1px solid #ead8c8", borderRadius: 12, background: "#fbf3ec", color: "#3a2a22" }}
      />
      <button
        type="button"
        onClick={copiar}
        style={{ marginTop: 16, width: "100%", padding: "16px 12px", fontSize: 18, fontWeight: 700, border: "none", borderRadius: 12, cursor: "pointer", color: "#fff", background: copiado ? "#2e9e5b" : "#c2185b" }}
      >
        {copiado ? "✅ Chave copiada!" : "📋 Copiar chave"}
      </button>
      <p style={{ fontSize: 14, color: "#8a6a55", marginTop: 16, lineHeight: 1.5 }}>
        {copiado ? "Agora é só colar no app do seu banco, na opção PIX. 💖" : "Toque no botão e cole no app do seu banco."}
      </p>
    </>
  )
}
