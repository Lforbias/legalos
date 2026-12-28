/** Forma de comparação de um texto digitado: minúsculas e sem acentos. */
export const searchKey = (value: string) => value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
