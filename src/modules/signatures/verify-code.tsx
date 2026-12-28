"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/form";

/** Aceita o código ou o link inteiro colado. */
export function VerifyCode() {
  const router = useRouter();
  const [error, setError] = useState(false);
  return (
    <form
      className="mt-4 space-y-2"
      onSubmit={(e) => {
        e.preventDefault();
        const code = String(new FormData(e.currentTarget).get("codigo") ?? "").match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i)?.[0];
        setError(!code);
        if (code) router.push(`/verificar/${code.toLowerCase()}`);
      }}
    >
      <label className="block text-sm font-medium" htmlFor="codigo">Cole o código ou o link novamente</label>
      <div className="flex flex-wrap gap-2">
        <Input id="codigo" name="codigo" required autoComplete="off" className="min-w-0 flex-1" />
        <Button type="submit">Verificar</Button>
      </div>
      {error ? <p role="alert" className="text-sm text-danger">O código tem 36 caracteres, no formato 00000000-0000-0000-0000-000000000000. Confira se ele está completo.</p> : null}
    </form>
  );
}
