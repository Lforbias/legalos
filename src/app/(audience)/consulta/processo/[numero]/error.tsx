"use client";

export default function Erro({ retry }: { error: Error & { digest?: string }; retry: () => void }) {
  return (
    <div className="aud-wrap aud-content">
      <section className="aud-card">
        <h3>Não foi possível abrir esta consulta</h3>
        <p className="aud-muted">Tivemos uma falha do nosso lado. Nada foi perdido.</p>
        <button className="aud-btn primary" onClick={() => retry()}>Tentar de novo</button>
      </section>
    </div>
  );
}
