export function createAdapterRegistry() {
  const adapters = new Map();

  return {
    register(adapter) {
      if (!adapter?.id || !adapter?.kind || !adapter?.target || !Array.isArray(adapter.operations) || typeof adapter.execute !== 'function') {
        throw new TypeError('Adaptador inválido: informe id, kind, target, operations e execute().');
      }

      const targetKey = `${adapter.target.tribunal}:${adapter.target.system}:${adapter.target.environment}`;
      for (const operation of adapter.operations) {
        const key = `${targetKey}:${operation}`;
        if (adapters.has(key)) throw new Error(`Já existe adaptador registrado para ${key}.`);
        adapters.set(key, adapter);
      }
    },

    resolve(target, operation) {
      const targetKey = `${target.tribunal}:${target.system}:${target.environment}`;
      return adapters.get(`${targetKey}:${operation}`) ?? null;
    },

    get modes() {
      return [...new Set([...adapters.values()].map((adapter) => adapter.kind))];
    },
  };
}
