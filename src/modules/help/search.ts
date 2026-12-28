import { searchKey } from "@/lib/text/search-key";

// palavras de ligação de uma pergunta ("como cadastrar o cliente") não filtram os guias
const STOPWORDS = new Set(["como", "o", "a", "os", "as", "de", "da", "do", "das", "dos", "um", "uma", "no", "na", "para", "eu"]);

type Searchable = { title: string; description: string; area: string; steps: string[]; note?: string };

/** Guias que contêm todas as palavras buscadas, sem diferenciar acentos. */
export function filterGuides<T extends Searchable>(guides: T[], query: string): T[] {
  const words = searchKey(query).split(/\s+/).filter(Boolean);
  const useful = words.filter((w) => !STOPWORDS.has(w));
  const terms = useful.length ? useful : words;
  return guides.filter((g) => {
    const text = searchKey([g.title, g.description, g.area, ...g.steps, g.note ?? ""].join(" "));
    return terms.every((t) => text.includes(t));
  });
}
