import { newsletterStats } from "@/server/services/platform-wave12.service";
import { Card as NewsCard } from "@/components/ui/card";
import { TrustToggle } from "@/modules/platform/wave11-controls";
import { trustEnabled } from "@/server/services/platform-wave11.service";
import { IdeaCalendar } from "@/modules/platform/wave8-controls";
import { listIdeas } from "@/server/services/platform-wave8.service";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import Link from "next/link";
import { agingPosts, STALE_POST_DAYS, topicsFromQuestions } from "@/server/services/platform-wave6.service";
import { fadingMembers, postResults } from "@/server/services/platform-wave7.service";
import { postVotes } from "@/server/services/platform-ops.service";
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
  const { pc } = await requirePlatform();
  const news = await newsletterStats(pc);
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
  const votes = await postVotes(pc);
  const [aging, topics] = await Promise.all([agingPosts(pc), topicsFromQuestions(pc)]);
  const ideas = await listIdeas(pc);
  const [fading, results] = await Promise.all([fadingMembers(pc), postResults(pc)]);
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
            { title: "Lançamento", links: [["liberacao", "Liberação"], ["uteis", "Posts úteis"], ["busca", "Consulta pública"], ["conversao", "Origem e conversão"]] },
          ]}
        />
        <PostList posts={posts} />
        <DraftForm edit={edit} />
        <Sources sources={sources} snapshots={snapshots} />
        <NewsCard className="p-4 text-sm">
          <h2 className="font-semibold">Resultado da newsletter</h2>
          <p className="text-muted">{news.active} recebendo · {news.out} fora da lista</p>
          {news.steps.length === 0 ? <p className="text-muted">Nenhum envio ainda.</p> : <ul className="divide-y divide-border">{news.steps.map((s) => <li key={s.step} className="flex justify-between gap-2 py-1"><span>{s.step.startsWith("weekly:") ? "Resumo semanal " + s.step.slice(7) : `E-mail do dia ${s.step}`}</span><span>{s.sent} entregues · {s.failed} falhas</span></li>)}</ul>}
        </NewsCard>
        <TrustToggle on={await trustEnabled()} />
        <ModerationQueue queue={queue} />
        <Reports reports={reports} />
        <Members members={members} />
        <LaunchSettings s={s} />
        <Card id="uteis" className="scroll-mt-4">
          <CardHeader title="“Foi útil?” nos posts" description="Votos anônimos no fim de cada texto; os com mais “não” aparecem primeiro." />
          <CardBody className="space-y-1 text-sm">{votes.length ? votes.map((v) => <div key={v.slug} className="flex justify-between gap-3"><span className="min-w-0 break-all">{v.slug}</span><span className="tabular-nums">{v.yes} sim · {v.no} não</span></div>) : <p className="text-muted">Nenhum voto ainda.</p>}</CardBody>
        </Card>
        <Card id="revisar">
          <CardHeader title={`Posts para revisar (${aging.length})`} description={`Publicados sem nova revisão há mais de ${STALE_POST_DAYS} dias.`} />
          <CardBody className="space-y-1 text-sm">{aging.length ? aging.map((p) => <div key={p.id} className="flex flex-wrap justify-between gap-3"><Link className="underline" href={`/admin/conteudo?editar=${p.id}`}>{p.title}</Link><span className="text-muted">{p.reviewed.toLocaleDateString("pt-BR")}</span></div>) : <p className="text-muted">Nenhum post envelhecido.</p>}</CardBody>
        </Card>
        <Card id="pautas">
          <CardHeader title="Pautas a partir das dúvidas" description="Assuntos mais perguntados na comunidade nos últimos 90 dias." />
          <CardBody className="space-y-1 text-sm">{topics.length ? topics.map((t) => <div key={t.category} className="flex justify-between gap-3"><span>{t.category}</span><span className="tabular-nums">{t.total} {t.total === 1 ? "dúvida" : "dúvidas"} · {t.unanswered} sem resposta</span></div>) : <p className="text-muted">Nenhuma dúvida publicada no período.</p>}</CardBody>
        </Card>
        <Card id="calendario">
          <CardHeader title="Calendário de pautas" description="O que está planejado para escrever e quando. Nada é publicado sozinho." />
          <CardBody><IdeaCalendar items={ideas.map((i) => ({ id: i.id, on: i.plannedOn, text: i.title }))} /></CardBody>
        </Card>
        <Card id="resultados">
          <CardHeader title="Resultado de cada post" description="Comentários publicados e votos de utilidade." />
          <CardBody className="space-y-1 text-sm">{results.length ? results.map((p) => <div key={p.id} className="flex flex-wrap justify-between gap-3"><span className="min-w-0">{p.title}</span><span className="tabular-nums text-muted">{p.comments} {p.comments === 1 ? "comentário" : "comentários"} · {p.yes} sim · {p.no} não</span></div>) : <p className="text-muted">Nenhum post publicado.</p>}</CardBody>
        </Card>
        <Card id="sumindo">
          <CardHeader title="Quem está sumindo" description="Participava da comunidade e não escreve há mais de 30 dias." />
          <CardBody className="space-y-1 text-sm">{fading.length ? fading.map((m) => <div key={m.id} className="flex flex-wrap justify-between gap-3"><span>{m.name}</span><span className="text-muted">{m.total} {m.total === 1 ? "participação" : "participações"} · última em {m.last.toLocaleDateString("pt-BR")}</span></div>) : <p className="text-muted">Ninguém sumido.</p>}</CardBody>
        </Card>
        <div id="busca" className="scroll-mt-4">
          <CartaoBusca />
        </div>
        <Conversion counts={counts} />
      </div>
    </div>
  );
}
