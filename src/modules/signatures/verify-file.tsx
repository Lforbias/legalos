"use client";

import * as React from "react";

/** Calcula o SHA-256 do arquivo escolhido NO NAVEGADOR (nada é enviado) e compara com o registrado. */
export function VerifyFile({ finalSha256, originalSha256 }: { finalSha256: string | null; originalSha256: string | null }) {
  const [result, setResult] = React.useState<{ hash: string; match: "final" | "original" | "none" } | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const onFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    setError(null); setResult(null);
    const f = e.target.files?.[0];
    if (!f) return;
    if (f.size > 64 * 1024 * 1024) return setError("Arquivo grande demais para conferir aqui.");
    if (!globalThis.crypto?.subtle) return setError("Seu navegador não permite calcular o hash nesta conexão. Use uma conexão segura (https).");
    const buf = await f.arrayBuffer();
    const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", buf))].map((b) => b.toString(16).padStart(2, "0")).join("");
    setResult({ hash, match: hash === finalSha256 ? "final" : hash === originalSha256 ? "original" : "none" });
  };
  return (
    <section className="rounded-lg border border-border bg-card p-5" data-testid="verify-file">
      <h2 className="text-sm font-semibold">Conferir um arquivo</h2>
      <p className="mt-1 text-xs text-muted">Escolha o PDF que você recebeu. O cálculo é feito no seu navegador; o arquivo não é enviado a ninguém.</p>
      <input type="file" accept="application/pdf" className="mt-2 text-sm" onChange={onFile} data-testid="verify-input" aria-label="PDF para conferir" />
      {error ? <p role="alert" className="mt-2 text-sm text-danger">{error}</p> : null}
      {result ? (
        <p className="mt-3 text-sm" data-testid="verify-result" data-match={result.match}>
          {result.match === "final" ? "✔ Este arquivo é exatamente o PDF selado registrado: não foi alterado." : result.match === "original" ? "Este é o PDF original, antes das assinaturas (confere com o registrado no pedido)." : "✖ Este arquivo NÃO confere com nenhum dos registros deste pedido."}
          <br /><span className="break-all font-mono text-xs text-muted">{result.hash}</span>
        </p>
      ) : null}
    </section>
  );
}
