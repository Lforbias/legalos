"use client";
import { useActionState } from "react";
import Link from "next/link";
import { enviarDemo, type EstadoDemo } from "./actions";

export function FormDemo({ nome, email, consentimento }: { nome: string; email: string; consentimento: string }) {
  const [estado, acao, enviando] = useActionState<EstadoDemo, FormData>(enviarDemo, {});
  if (estado.ok) return <p role="status" className="aud-feedback">Pedido recebido. Vamos falar com você pelo contato informado.</p>;
  const v = estado.valores;
  return (
    <form action={acao}>
      <label>
        Seu nome
        <input className="aud-input" name="nome" required minLength={2} maxLength={100} autoComplete="name" defaultValue={v?.nome ?? nome} />
      </label>
      <label>
        Seu e-mail
        <input className="aud-input" name="email" type="email" required maxLength={254} autoComplete="email" defaultValue={v?.email ?? email} />
      </label>
      <label>
        WhatsApp (opcional)
        <input className="aud-input" name="whatsapp" type="tel" maxLength={30} autoComplete="tel" defaultValue={v?.whatsapp ?? ""} />
      </label>
      <label>
        Nome do escritório (opcional)
        <input className="aud-input" name="escritorio" maxLength={150} autoComplete="organization" defaultValue={v?.escritorio ?? ""} />
      </label>
      <label className="aud-busca-isca" aria-hidden="true">
        Não preencha
        <input name="site" tabIndex={-1} autoComplete="off" />
      </label>
      <label className="aud-check">
        <input type="checkbox" name="aceite" required />
        <span>
          {consentimento}{" "}
          <Link className="aud-link" href="/transparencia/privacidade">Política de privacidade</Link>.
        </span>
      </label>
      {estado.erro && <p role="alert" className="aud-feedback error">{estado.erro}</p>}
      <button className="aud-btn primary" disabled={enviando}>{enviando ? "Enviando…" : "Pedir demonstração"}</button>
    </form>
  );
}
