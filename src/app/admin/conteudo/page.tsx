import { PageHeader } from "@/components/layout/page-header";
import { Alert } from "@/components/ui/alert";
import { requirePlatform } from "@/server/platform";
import { sql, settings, type Post } from "@/server/audience/store";
import { CartaoBusca } from "./busca";
import { SectionNav } from "../developer/_components/ui";
import { ModerationQueue, Members, Reports, type Member, type QueueItem, type Report } from "./_components/comunidade";
import { Conversion, LaunchSettings } from "./_components/lancamento";
import { DraftForm, PostList, Sources, type Snapshot, type Source } from "./_components/publicacoes";
export const dynamic = "force-dynamic";
export default async function Editorial({
  searchParams,
}: {
  searchParams: Promise<{ erro?: string; ok?: string; editar?: string }>;
}) {
  await requirePlatform();
  const params = await searchParams,
    s = await settings();
  const [posts, queue, reports, counts, members] = await Promise.all([
    sql<Post>(
      "SELECT * FROM audience_posts ORDER BY created_at DESC LIMIT 100",
    ),
    sql<QueueItem>(
      `SELECT id,body,title,'audience_questions' kind,status FROM audience_questions WHERE status='pending' UNION ALL SELECT id,body,'Resposta','audience_replies',status FROM audience_replies WHERE status='pending' UNION ALL SELECT id,body,'Comentário','audience_comments',status FROM audience_comments WHERE status='pending' LIMIT 100`,
    ),
    sql<Report>(
      "SELECT * FROM audience_reports WHERE resolved_at IS NULL ORDER BY created_at LIMIT 100",
    ),
    sql<{ origin: string; kind: string; n: number }>(
      "SELECT origin,kind,count(*)::int n FROM audience_events GROUP BY origin,kind",
    ),
    sql<Member>("SELECT * FROM audience_members ORDER BY created_at DESC LIMIT 50"),
  ]);
  const sources = await sql<Source>("SELECT * FROM audience_sources ORDER BY name");
  const snapshots = await sql<Snapshot>(
    `SELECT p.*,s.name FROM audience_source_snapshots p JOIN audience_sources s ON s.id=p.source_id WHERE p.draft_id IS NULL ORDER BY p.fetched_at DESC LIMIT 20`,
  );
  const edit = posts.find((p) => p.id === params.editar);
  return (
    <div>
      <PageHeader title="Blog, ferramentas e comunidade" description="Publicação e moderação exigem revisão humana. A conta pública não concede acesso aos escritórios." />
      <div className="space-y-6">
        {params.erro ? <Alert tone="error">{params.erro}</Alert> : null}
        {params.ok ? <Alert tone="success">Alteração salva.</Alert> : null}
        <SectionNav
          label="Seções de conteúdo"
          groups={[
            { title: "Publicações", links: [["publicacoes", "Publicações"], ["rascunho", edit ? "Editar post" : "Novo rascunho"], ["fontes", "Fontes oficiais"]] },
            { title: "Comunidade", links: [["moderacao", "Fila de moderação"], ["denuncias", "Denúncias"], ["convites", "Convites e membros"]] },
            { title: "Lançamento", links: [["liberacao", "Liberação"], ["busca", "Consulta pública"], ["conversao", "Origem e conversão"]] },
          ]}
        />
        <PostList posts={posts} />
        <DraftForm edit={edit} />
        <Sources sources={sources} snapshots={snapshots} />
        <ModerationQueue queue={queue} />
        <Reports reports={reports} />
        <Members members={members} />
        <LaunchSettings s={s} />
        <div id="busca" className="scroll-mt-4">
          <CartaoBusca />
        </div>
        <Conversion counts={counts} />
      </div>
    </div>
  );
}
