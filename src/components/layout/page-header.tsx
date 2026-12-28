import { AccentTitle } from "@/components/ui/accent-title";

export function PageHeader({ title, description, actions, badge, headingLevel = 1 }: { /** Etiqueta ao lado do título (ex.: situação do registro). */ badge?: React.ReactNode; title: string; description?: React.ReactNode; actions?: React.ReactNode; headingLevel?: 1 | 2 }) {
  const Heading = headingLevel === 2 ? "h2" : "h1";
  return (
    <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
      <div className="min-w-0 max-w-full flex-1 basis-80">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <Heading className="min-w-0 max-w-full break-words text-[28px] font-medium leading-[1.1] tracking-[-0.04em] sm:text-[36px]"><AccentTitle>{title}</AccentTitle></Heading>
          {badge}
        </div>
        {description ? <p className="mt-1.5 max-w-3xl text-sm leading-6 text-muted">{description}</p> : null}
      </div>
      {actions ? <div className="flex w-full min-w-0 max-w-full flex-wrap items-center gap-2 sm:ml-auto sm:w-auto sm:max-w-[60%] sm:justify-end">{actions}</div> : null}
    </div>
  );
}
