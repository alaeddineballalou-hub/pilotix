import { keepPreviousData, useMutation, useQuery, useQueryClient, UseQueryOptions } from '@tanstack/react-query';
import { AllIn, AllName, AllOut, In, Out, ProcName, rpc, rpcAll } from './backend';
import { Seller, useScope } from './seller';
import { toast } from '../ui/toast';

/** Reads data with an action, cached and refreshed (and refreshed on live updates). */
export function useRpc<N extends ProcName>(name: N, input: In<N>, opts: Partial<UseQueryOptions<Out<N>, Error>> = {}) {
  return useRpcFor(useScope(), name, input, opts);
}

/** The same, for one seller of a confirmation agency (null: the agency itself, or a store's own app). */
export function useRpcFor<N extends ProcName>(seller: Seller | null, name: N, input: In<N>, opts: Partial<UseQueryOptions<Out<N>, Error>> = {}) {
  return useQuery<Out<N>, Error>({
    // each seller's answers are kept apart
    // input as unknown: zod 4 input types are too deep for TypeScript to put in a list (type only, same key)
    queryKey: seller === null ? [name, input as unknown] : [name, input as unknown, { seller }],
    queryFn: () => rpc(name, input, seller),
    placeholderData: keepPreviousData,
    ...opts,
  });
}

/** The same over every boutique (seller 'all'), typed with what the server puts together (AllOut); same cache key. */
export function useRpcAll<N extends AllName>(name: N, input: AllIn<N>, opts: Partial<UseQueryOptions<AllOut<N>, Error>> = {}) {
  return useQuery<AllOut<N>, Error>({
    queryKey: [name, input, { seller: 'all' }],
    queryFn: () => rpcAll(name, input),
    placeholderData: keepPreviousData,
    ...opts,
  });
}

/**
 * Runs a changing action, then refreshes everything on screen.
 * Shows `success` as a toast when given; errors are shown as a toast too.
 */
export function useAction<N extends ProcName>(name: N, opts: { success?: string | ((r: Out<N>) => string); silent?: boolean; onDone?: (r: Out<N>) => void } = {}) {
  const qc = useQueryClient();
  const seller = useScope();
  return useMutation<Out<N>, Error, In<N>>({
    mutationFn: (input) => rpc(name, input, seller),
    onSuccess: (r) => {
      qc.invalidateQueries();
      if (opts.success) toast(typeof opts.success === 'function' ? opts.success(r) : opts.success, 'ok');
      opts.onDone?.(r);
    },
    onError: (e) => {
      if (!opts.silent) toast(e.message, 'bad');
    },
  });
}
