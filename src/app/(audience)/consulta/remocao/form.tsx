"use client";
import { useActionState } from "react";
import Link from "next/link";
import { enviarRemocao, type EstadoRemocao } from "./actions";

export function FormRemocao({ tipo, alvo }: { tipo: string; alvo: string }) {
  const [estado, acao, enviando] = useActionState<EstadoRemocao, FormData>(enviarRemocao, {});
  if (estado.protocolo)
    return (
      <p role="status" className="aud-feedback">
        Pedido registrado. {estado.oculto ? "O item já deixou de aparecer e uma pessoa vai analisar." : "O item continua visível até uma pessoa analisar o pedido."} Anote o protocolo: <b>{estado.protocolo}</b>
      </p>
    );
  const v = estado.valores;
  return (
    <form action={acao}>
      <label>
        O que você quer remover
        <select key={v?.tipo ?? tipo} className="aud-input" name="tipo" required defaultValue={v?.tipo ?? tipo}>
          <option value="">Escolha</option>
          <option value="processo">Um processo</option>
          <option value="oab">A página de uma OAB</option>
          <option value="publicacao">Uma publicação</option>
        </select>
      </label>
      <label>
        Número do processo, OAB (ex.: SP123456) ou código da publicação
        <input className="aud-input" name="alvo" required maxLength={60} defaultValue={v?.alvo ?? alvo} />
      </label>
      <label>
        Seu nome
        <input className="aud-input" name="nome" required minLength={2} maxLength={100} autoComplete="name" defaultValue={v?.nome ?? ""} />
      </label>
      <label>
        Seu e-mail
        <input className="aud-input" name="email" type="email" required maxLength={254} autoComplete="email" defaultValue={v?.email ?? ""} />
      </label>
      <label>
        Por que deve ser removido
        <textarea className="aud-input" name="motivo" required rows={4} minLength={10} maxLength={1000} defaultValue={v?.motivo ?? ""} />
      </label>
      <p className="aud-muted">Não envie CPF, documentos nem detalhes sigilosos. Seus dados servem só para tratar este pedido.</p>
      <label className="aud-busca-isca" aria-hidden="true">
        Não preencha
        <input name="site" tabIndex={-1} autoComplete="off" />
      </label>
      <p className="aud-muted">
        Veja a <Link className="aud-link" href="/transparencia/privacidade">Política de privacidade</Link>.
      </p>
      {estado.erro && <p role="alert" className="aud-feedback error">{estado.erro}</p>}
      <button className="aud-btn primary" disabled={enviando}>{enviando ? "Enviando…" : "Enviar pedido"}</button>
    </form>
  );
}
