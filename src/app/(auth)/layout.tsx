/* eslint-disable @next/next/no-img-element -- logo SVG estático; sem processamento de imagem. */
import { Brand } from "@/components/layout/brand";
import { product } from "@/config/product";

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <main className="grid min-h-dvh lg:grid-cols-2">
      <aside className="relative m-4 bg-[linear-gradient(165deg,#e2061f_0%,#e8374b_55%,#ee5f70_100%)] text-white hidden overflow-hidden rounded-3xl p-12 lg:flex lg:flex-col">
        <img src="/brand/legalos-horizontal-dark.svg" alt="" width={120} height={30} className="h-7 w-auto self-start brightness-0 invert" />
        <div className="my-auto pb-24">
          <p className="text-[clamp(38px,4.2vw,60px)] font-medium leading-[1.05] tracking-[-0.045em]">
            O escritório inteiro,
            <br />
            <em>em um só lugar.</em>
          </p>
          <p className="mt-5 text-lg opacity-90">Prazos, clientes, atendimento e financeiro.</p>
        </div>
        <span aria-hidden className="pointer-events-none absolute -bottom-[0.22em] left-9 select-none text-[clamp(100px,12vw,190px)] font-bold leading-none tracking-[-0.05em] opacity-[0.16]">
          {product.name}
        </span>
      </aside>
      <div className="flex flex-col items-center justify-center px-6 py-10">
        <div className="mb-8 lg:hidden">
          <Brand />
        </div>
        <div className="w-full max-w-sm [&_h1]:!text-[40px] [&_button[type=submit]]:h-12 [&_button[type=submit]]:font-semibold [&_input:not([type=checkbox])]:h-12 [&_input:not([type=checkbox])]:rounded-xl">{children}</div>
      </div>
    </main>
  );
}
