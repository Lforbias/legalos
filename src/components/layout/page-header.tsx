import { AccentTitle } from "@/components/ui/accent-title";

export function PageHeader({ title, description, actions, headingLevel = 1 }: { title: string; description?: string; actions?: React.ReactNode; headingLevel?: 1 | 2 }) {
  const Heading = headingLevel === 2 ? "h2" : "h1";
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
      <div className="min-w-0 max-w-full">
        <Heading className="break-words text-[28px] font-medium leading-[1.1] tracking-[-0.04em] sm:text-[36px]"><AccentTitle>{title}</AccentTitle></Heading>
        {description ? <p className="mt-1.5 max-w-3xl text-sm leading-6 text-muted">{description}</p> : null}
      </div>
      {actions ? <div className="flex w-full min-w-0 max-w-full flex-wrap items-center gap-2 sm:w-auto">{actions}</div> : null}
    </div>
  );
}
