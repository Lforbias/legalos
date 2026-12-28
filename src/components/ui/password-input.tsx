"use client";

import * as React from "react";
import { Input } from "@/components/ui/form";
import { cn } from "@/lib/utils";

/** Campo de senha com "Mostrar/Ocultar" dentro da caixa. O texto do botão não tem "senha" para não se confundir com o rótulo do campo. */
export const PasswordInput = React.forwardRef<HTMLInputElement, Omit<React.InputHTMLAttributes<HTMLInputElement>, "type">>(function PasswordInput({ className, ...props }, ref) {
  const [show, setShow] = React.useState(false);
  return (
    <div className="relative">
      <Input ref={ref} type={show ? "text" : "password"} className={cn("pr-20", className)} autoCapitalize="none" spellCheck={false} {...props} />
      <button type="button" aria-pressed={show} onClick={() => setShow((v) => !v)} className="absolute inset-y-0 right-0 cursor-pointer rounded-r-lg px-3 text-xs font-medium text-muted hover:text-fg">
        {show ? "Ocultar" : "Mostrar"}
      </button>
    </div>
  );
});
