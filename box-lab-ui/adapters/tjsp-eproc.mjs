export function createTjspEprocAdapter(session, tribunal = 'TJSP') {
  return {
    id: `${tribunal.toLowerCase()}-eproc-browser-v1`,
    kind: 'local-browser-session',
    target: {
      tribunal,
      system: 'EPROC',
      environment: 'LIVE_READ_ONLY',
    },
    operations: ['process.lookup'],

    async execute(request, context) {
      return session.lookup(request.input.processNumber, context);
    },
  };
}
