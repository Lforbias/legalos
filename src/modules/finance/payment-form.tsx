"use client";

import { useRouter } from "next/navigation";
import { fieldError, useServerForm } from "@/components/forms/use-server-form";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, Input, Select } from "@/components/ui/form";
import { registerPaymentAction } from "./actions";
import { PAYMENT_METHODS, paymentSchema, type PaymentInput } from "./schemas";
import * as React from "react";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { fromCents, toCents } from "@/lib/finance/money";
import { formatMoneyBR, parseMoneyBR } from "@/lib/validation/money";

type PaymentFormProps = { entryId: string; accounts: { id: string; name: string }[]; defaultAccountId: string; remaining: string; today: string };

/** O aviso da baixa fica fora do cartão: numa quitação o formulário some e a confirmação tem de continuar na tela. */
export function PaymentSection({ open, receivable, ...form }: PaymentFormProps & { open: boolean; receivable: boolean }) {
  const [done, setDone] = React.useState<string | null>(null);
  return (
    <>
      {done ? <div className="mt-4"><Alert tone="success">{done}</Alert></div> : null}
      {open ? (
        <Card className="mt-4 scroll-mt-20" id="registrar-baixa">
          <CardHeader title={receivable ? "Registrar recebimento" : "Registrar pagamento"} description="A baixa pode ser parcial. O valor não pode passar do saldo em aberto." />
          <CardBody>
            <PaymentForm {...form} onPaid={setDone} />
          </CardBody>
        </Card>
      ) : null}
    </>
  );
}

function PaymentForm({ entryId, accounts, defaultAccountId, remaining, today, onPaid }: PaymentFormProps & { onPaid: (message: string | null) => void }) {
  const router = useRouter();
  const { form, submit, pending, message } = useServerForm<PaymentInput, unknown>({
    schema: paymentSchema,
    defaultValues: { amount: remaining.replace(".", ","), paidOn: today, accountId: defaultAccountId || accounts[0]?.id || "", method: "PIX", note: "" },
    action: async (v) => {
      onPaid(null);
      return registerPaymentAction(entryId, v);
    },
    onSuccess: (_d, f) => {
      const values = f.getValues();
      const paid = toCents(parseMoneyBR(values.amount) ?? "") ?? 0n;
      const left = (toCents(remaining) ?? 0n) - paid;
      onPaid(`Baixa de ${formatMoneyBR(fromCents(paid))} registrada. Saldo: ${formatMoneyBR(fromCents(left))}.`);
      // valor em branco: um segundo clique não lança o mesmo pagamento de novo
      f.reset({ ...values, amount: "", note: "" });
      router.refresh();
    },
  });
  const err = (n: keyof PaymentInput) => fieldError(form, n);
  if (accounts.length === 0) return <Alert tone="warning">Cadastre uma conta em Financeiro → Cadastros para registrar baixas.</Alert>;
  return (
    <form onSubmit={submit} noValidate className="grid gap-3 md:grid-cols-2">
      {message ? <div className="md:col-span-2"><Alert tone="error">{message}</Alert></div> : null}
      <Field label="Valor da baixa (R$)" htmlFor="pay-amount" required error={err("amount")}>
        <Input id="pay-amount" inputMode="decimal" aria-invalid={Boolean(err("amount"))} {...form.register("amount")} />
      </Field>
      <Field label="Data do pagamento" htmlFor="pay-date" required error={err("paidOn")}>
        <Input id="pay-date" type="date" max={today} {...form.register("paidOn")} />
      </Field>
      <Field label="Conta" htmlFor="pay-account" required error={err("accountId")}>
        <Select id="pay-account" {...form.register("accountId")}>
          {accounts.map((a) => (
            <option key={a.id} value={a.id}>{a.name}</option>
          ))}
        </Select>
      </Field>
      <Field label="Forma" htmlFor="pay-method" error={err("method")}>
        <Select id="pay-method" {...form.register("method")}>
          {PAYMENT_METHODS.map((m) => (
            <option key={m} value={m}>{m}</option>
          ))}
        </Select>
      </Field>
      <div className="md:col-span-2">
        <Field label="Observação (opcional)" htmlFor="pay-note" error={err("note")}>
          <Input id="pay-note" {...form.register("note")} />
        </Field>
      </div>
      <div className="md:col-span-2">
        <Button type="submit" loading={pending}>Registrar baixa</Button>
      </div>
    </form>
  );
}
