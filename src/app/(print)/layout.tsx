/** Páginas para imprimir (boleto): fundo branco, sem o menu do sistema. */
export default function PrintLayout({ children }: { children: React.ReactNode }) {
  return <div className="min-h-screen bg-white">{children}</div>;
}
