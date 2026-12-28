/** Ao lado do botão de salvar: quais campos ainda impedem o envio. */
export function FormErrorSummary({ errors, labels }: { errors: object; labels: Record<string, string> }) {
  const names = Object.keys(errors).map((k) => labels[k] ?? k);
  return names.length ? <p role="status" className="text-sm font-medium text-danger">Não foi salvo. Confira: {names.join(", ")}.</p> : null;
}
