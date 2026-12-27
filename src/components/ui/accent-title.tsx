/** Título no estilo DwarfOps: a última palavra em itálico e na cor principal. O texto continua o mesmo. */
export function AccentTitle({ children }: { children: string }) {
  const cut = children.trim().lastIndexOf(" ");
  if (cut < 0) return <>{children}</>;
  const text = children.trim();
  return (
    <>
      {text.slice(0, cut + 1)}
      <em className="title-accent">{text.slice(cut + 1)}</em>
    </>
  );
}
