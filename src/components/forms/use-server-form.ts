"use client";

import * as React from "react";
import { useForm, type DefaultValues, type FieldValues, type Path, type UseFormReturn } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import type { ZodType } from "zod";
import type { ActionState } from "@/lib/validation/common";
import { useLeaveGuard } from "./leave-guard";

/**
 * Formulário com validação no cliente (React Hook Form + Zod) e no servidor (a Server Action
 * revalida com o MESMO schema). Erros por campo vindos do servidor são aplicados no formulário.
 */
export function useServerForm<T extends FieldValues, R>({
  schema,
  defaultValues,
  action,
  onSuccess,
  guard = true,
}: {
  schema: ZodType<T, T>;
  defaultValues: DefaultValues<T>;
  action: (values: T) => Promise<ActionState<R>>;
  onSuccess?: (data: R | undefined, form: UseFormReturn<T>) => void;
  /** Perguntar antes de sair com dados não salvos (desligado no login e afins). */
  guard?: boolean;
}) {
  const form = useForm<T>({ resolver: zodResolver(schema as never), defaultValues, mode: "onSubmit" });
  const [pending, startTransition] = React.useTransition();
  const [message, setMessage] = React.useState<string | null>(null);

  // o que já foi salvo não conta como pendente, mesmo que o formulário continue "alterado"
  const { isDirty } = form.formState;
  const saved = React.useRef("");
  useLeaveGuard(() => guard && isDirty && JSON.stringify(form.getValues()) !== saved.current);

  const formElement = React.useRef<HTMLElement | null>(null);
  // o erro pode estar fora da tela (botão lá embaixo): rola até ele
  const showError = () => {
    setTimeout(() => formElement.current?.querySelector('[aria-invalid="true"], [role="alert"]')?.scrollIntoView({ block: "center", behavior: "smooth" }), 50);
  };

  const submit = (event?: React.BaseSyntheticEvent) => {
    formElement.current = (event?.currentTarget as HTMLElement | undefined) ?? null;
    return form.handleSubmit(
      (values) => {
        setMessage(null);
        const snapshot = JSON.stringify(form.getValues());
        startTransition(async () => {
          let res: ActionState<R>;
          try {
            res = await action(values as T);
          } catch {
            setMessage("Falha de comunicação com o servidor. Verifique sua conexão e tente novamente.");
            showError();
            return;
          }
          if (!res.ok) {
            setMessage(res.message ?? "Não foi possível concluir a operação.");
            for (const [field, errors] of Object.entries(res.fieldErrors ?? {})) {
              if (errors?.[0]) form.setError(field as Path<T>, { message: errors[0] });
            }
            showError();
            return;
          }
          saved.current = snapshot;
          onSuccess?.(res.data, form);
        });
      },
      () => {
        setMessage(null);
        showError();
      },
    )(event);
  };

  return { form, submit, pending, message, setMessage };
}

export function fieldError<T extends FieldValues>(form: UseFormReturn<T>, name: Path<T>): string | undefined {
  const err = form.formState.errors[name];
  return typeof err?.message === "string" ? err.message : undefined;
}
