import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Field, Input } from "@/components/ui/form";

/** Cartão com âncora: os atalhos do topo apontam para o id. */
export function Section({ id, title, description, children }: { id: string; title: string; description?: string; children: React.ReactNode }) {
  return (
    <Card id={id} className="scroll-mt-24">
      <CardHeader title={title} description={description} />
      <CardBody className="space-y-4 text-sm">{children}</CardBody>
    </Card>
  );
}

/** Campo de texto obrigatório. `scope` evita ids repetidos quando há vários formulários. */
export function TextField({ scope, name, label, value = "", type = "text" }: { scope: string; name: string; label: string; value?: string; type?: string }) {
  const id = `${scope}-${name}`;
  return (
    <Field label={label} htmlFor={id}>
      <Input id={id} type={type} name={name} defaultValue={value} required />
    </Field>
  );
}

export function Check({ name, required, defaultChecked, children }: { name: string; required?: boolean; defaultChecked?: boolean; children: React.ReactNode }) {
  return (
    <label className="flex items-start gap-2 text-sm">
      <input type="checkbox" name={name} required={required} defaultChecked={defaultChecked} className="mt-0.5 h-4 w-4 shrink-0" />
      <span>{children}</span>
    </label>
  );
}
