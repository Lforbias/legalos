import type { UseFormRegisterReturn } from "react-hook-form";
import { formatMoneyInput } from "@/lib/validation/money";

/** Ao sair do campo, mostra o valor com separador de milhar (31.200,00). */
export function moneyField<T extends string>(field: UseFormRegisterReturn<T>): UseFormRegisterReturn<T> {
  return {
    ...field,
    onBlur: async (e: { target: { value: string }; type?: unknown }) => {
      e.target.value = formatMoneyInput(e.target.value);
      await field.onChange(e);
      return field.onBlur(e);
    },
  };
}
