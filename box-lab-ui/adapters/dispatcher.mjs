const allowedStatuses = new Set(['succeeded', 'simulated', 'awaiting_human', 'failed']);
const transientCodes = new Set(['ECONNRESET', 'ECONNREFUSED', 'EAI_AGAIN', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH', 'UND_ERR_CONNECT_TIMEOUT']);

function isTransientFailure(error) {
  const code = typeof error?.code === 'string' ? error.code : '';
  const message = String(error?.message ?? error);
  return transientCodes.has(code) || /timed? ?out|temporarily unavailable|socket hang up|network (error|timeout)|connection (reset|closed|timed out)/i.test(message);
}

export async function dispatchRequest(record, registry, onProgress) {
  const { target, operation, input, options } = record.payload;
  const adapter = registry.resolve(target, operation);

  if (!adapter) {
    return {
      status: 'waiting_adapter',
      reason: 'ADAPTER_NOT_CONFIGURED',
      message: 'O pedido está validado e aguardando a conexão do motor judicial.',
    };
  }

  try {
    const result = await adapter.execute(
      { target, operation, input, options },
      { requestId: record.receipt.requestId, onProgress },
    );

    if (!result || !allowedStatuses.has(result.status)) {
      return {
        status: 'failed',
        reason: 'ADAPTER_INVALID_RESULT',
        message: 'O adaptador retornou um resultado fora do contrato.',
      };
    }

    // A tribunal adapter must prove that the returned case is the requested
    // case before the result can be persisted or transferred to LegalOS.
    if (target?.tribunal === 'TJSP' && target?.system === 'EPROC' && operation === 'process.lookup' && result.status === 'succeeded') {
      const requestedNumber = String(input?.processNumber ?? '').replace(/\D/g, '');
      const returnedNumber = String(result.data?.processNumber ?? '').replace(/\D/g, '');
      if (requestedNumber.length !== 20 || returnedNumber !== requestedNumber) {
        return {
          status: 'failed',
          reason: 'PROCESS_NUMBER_MISMATCH',
          message: 'O número CNJ retornado pelo eproc não corresponde ao processo solicitado; nenhum dado foi transferido.',
          adapterId: adapter.id,
          adapterKind: adapter.kind,
        };
      }
    }

    return {
      ...result,
      adapterId: adapter.id,
      adapterKind: adapter.kind,
    };
  } catch (error) {
    return {
      status: 'failed',
      reason: 'ADAPTER_EXECUTION_FAILED',
      message: 'O adaptador não conseguiu concluir a operação.',
      retryable: isTransientFailure(error),
      adapterId: adapter.id,
      adapterKind: adapter.kind,
    };
  }
}
