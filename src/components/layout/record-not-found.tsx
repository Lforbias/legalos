import Link from "next/link";
import { SearchX } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";

/** Registro apagado, restrito ou endereço errado: diz o que faltou e volta à lista. Não revela qual dos casos é (sigilo). */
export function RecordNotFound({ title, listHref, listLabel }: { title: string; listHref: string; listLabel: string }) {
  return (
    <div className="mx-auto mt-16 max-w-md rounded-lg border border-border bg-surface p-8 text-center">
      <SearchX className="mx-auto h-8 w-8 text-muted" aria-hidden />
      <h1 className="mt-3 text-base font-semibold">{title}</h1>
      <p className="mt-1 text-sm text-muted">Pode ter sido excluído ou estar restrito. Se você deveria ter acesso, fale com o administrador do escritório.</p>
      <Link href={listHref} className={`${buttonVariants({})} mt-4`}>{listLabel}</Link>
    </div>
  );
}
