export const mockTjspPjeAdapter = {
  id: 'mock-tjsp-pje-v1',
  kind: 'mock',
  target: {
    tribunal: 'TJSP',
    system: 'PJE',
    environment: 'SIMULACAO',
  },
  operations: ['process.lookup'],

  async execute(_request, context) {
    await new Promise((resolve) => setTimeout(resolve, 450));

    return {
      status: 'simulated',
      message: 'Fluxo simulado. Nenhum tribunal foi acessado.',
      data: {
        simulation: true,
        requestId: context.requestId,
        note: 'Este resultado confirma somente o funcionamento do contrato do adaptador.',
      },
    };
  },
};
