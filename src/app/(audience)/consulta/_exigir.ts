import { notFound } from "next/navigation";
import { buscaAtiva } from "@/server/busca/service";

/** Toda página da consulta chama isto, menos a de remoção, que continua valendo com a área desligada. */
export async function exigirBusca() {
  if (!(await buscaAtiva())) notFound();
}
